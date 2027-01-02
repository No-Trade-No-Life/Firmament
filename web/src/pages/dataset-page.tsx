import { useMemo, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  createColumnHelper,
  createPaginatedRowModel,
  createSortedRowModel,
  rowPaginationFeature,
  rowSortingFeature,
  tableFeatures,
  useTable,
} from "@tanstack/react-table"
import {
  ArrowLeftIcon,
  DownloadIcon,
  FileArchiveIcon,
  FlameIcon,
  HardDriveDownloadIcon,
  HistoryIcon,
  RefreshCwIcon,
  SearchIcon,
  Table2Icon,
} from "lucide-react"
import { Link, useParams } from "react-router-dom"
import { toast } from "sonner"

import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { CopyButton, ErrorBanner, MetricStrip, SortHeader, TableSkeleton } from "../components/page-ui"
import { Pager } from "../components/pager"
import { SchemaSummary } from "../components/schema-editor"
import { downloadFile, request, type AuthSdk } from "../lib/api"
import { formatBytes, formatDuration, formatIsoShort, formatRange, formatTime, showError } from "../lib/format"
import { cadenceLabel, columnTypeLabel, granularityLabel, type Copy } from "../lib/i18n"
import type { ColdFile, CoolingRequest, DatasetView, Flush, Manifest, RowsResponse } from "../lib/types"

const coldFeatures = tableFeatures({
  rowSortingFeature,
  rowPaginationFeature,
  sortedRowModel: createSortedRowModel(),
  paginatedRowModel: createPaginatedRowModel(),
})

const coldColumns = createColumnHelper<typeof coldFeatures, ColdFile>()

export function DatasetPage({ auth, locale, t, isRoot }: { auth: AuthSdk; locale: string; t: Copy; isRoot: boolean }) {
  const { id = "" } = useParams()
  const queryClient = useQueryClient()
  const [activeTab, setActiveTab] = useState("cold")

  const dataset = useQuery({
    queryKey: ["dataset", id],
    queryFn: () => request<DatasetView>(`/api/v1/datasets/${id}`, auth),
    enabled: id !== "",
  })
  const flushes = useQuery({
    queryKey: ["flushes", id],
    queryFn: () => request<Flush[]>(`/api/v1/datasets/${id}/flushes`, auth),
    enabled: id !== "",
    refetchInterval: (query) => (query.state.data?.some((entry) => entry.status === "running") ? 3000 : false),
  })
  const manifest = useQuery({
    queryKey: ["manifest", id, "all"],
    queryFn: () => request<Manifest>(`/api/v1/datasets/${id}/manifest?since=0`, auth),
    enabled: id !== "",
  })

  const flush = useMutation({
    mutationFn: () => request<CoolingRequest>(`/api/v1/datasets/${id}/flushes`, auth, { method: "POST" }),
    onSuccess: (result) => {
      toast.success(`${t.coolingRequested} · ${result.coolable_rows.toLocaleString()} ${t.rows}`)
      void queryClient.invalidateQueries({ queryKey: ["dataset", id] })
      void queryClient.invalidateQueries({ queryKey: ["flushes", id] })
      void queryClient.invalidateQueries({ queryKey: ["manifest", id] })
    },
    onError: (error) => showError(error, t),
  })

  if (dataset.isPending) {
    return (
      <div className="flex flex-col gap-4">
        <Skeleton className="h-10 w-80" />
        <Skeleton className="h-20 w-full" />
        <TableSkeleton rows={6} columns={6} />
      </div>
    )
  }
  if (dataset.error || !dataset.data) {
    return <ErrorBanner error={dataset.error} t={t} onRetry={() => void dataset.refetch()} />
  }

  const value = dataset.data
  const files = manifest.data?.files ?? []
  const flushList = flushes.data ?? []
  const hasRunningFlush = flushList.some((entry) => entry.status === "running")

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            <Link to="/datasets" className="inline-flex items-center gap-1 transition-colors hover:text-foreground">
              <ArrowLeftIcon className="size-3" />
              {t.datasets}
            </Link>
            <span>/</span>
            <span className="font-mono text-foreground">{value.id}</span>
            <CopyButton value={value.id} t={t} label={t.copyDatasetId} className="size-5" />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="m-0 text-xl font-semibold tracking-tight">{value.name}</h1>
            <Badge variant="outline" className="text-[11px] font-normal">
              {cadenceLabel(value.cadence, t)} · {granularityLabel(value.table.granularity, t)} · UTC
            </Badge>
            {hasRunningFlush && <Badge variant="secondary" className="text-[11px]">{t.statusRunning}</Badge>}
          </div>
          {value.description && <p className="max-w-3xl text-xs text-muted-foreground">{value.description}</p>}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <Link
            to={`/sync?create=${encodeURIComponent(value.id)}`}
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            <HardDriveDownloadIcon data-icon="inline-start" />
            {t.createSyncerForDataset}
          </Link>
          {isRoot && (
            <Button size="sm" disabled={flush.isPending} onClick={() => flush.mutate()}>
              <FlameIcon data-icon="inline-start" />
              {flush.isPending ? t.flushing : t.flush}
              {value.table.coolable_rows > 0 && !flush.isPending && (
                <span className="ml-0.5 font-mono text-[11px] opacity-80">({value.table.coolable_rows.toLocaleString()})</span>
              )}
            </Button>
          )}
        </div>
      </div>

      <MetricStrip
        items={[
          { label: t.hotRows, value: value.table.rows.toLocaleString() },
          {
            label: t.coolableRows,
            value: value.table.coolable_rows.toLocaleString(),
            emphasis: value.table.coolable_rows > 0,
          },
          { label: t.coldFiles, value: value.table.cold_files.toLocaleString() },
          { label: t.coldBytes, value: formatBytes(value.table.cold_bytes) },
          { label: t.latestRevision, value: `r${value.last_revision}` },
        ]}
      />

      <div className="grid gap-2 rounded-lg border bg-muted/25 px-3.5 py-2 text-xs sm:grid-cols-2">
        <div className="flex min-w-0 items-center justify-between gap-2 sm:justify-start">
          <span className="shrink-0 text-muted-foreground">{t.hotRange}</span>
          <span className="truncate font-mono tabular-nums">{formatRange(value.table.oldest_time, value.table.newest_time)}</span>
        </div>
        <div className="flex min-w-0 items-center justify-between gap-2 sm:justify-start">
          <span className="shrink-0 text-muted-foreground">{t.coldRange}</span>
          <span className="truncate font-mono tabular-nums">{formatRange(value.table.cold_from, value.table.cold_until)}</span>
        </div>
      </div>

      <Tabs value={activeTab} onValueChange={setActiveTab} className="gap-3">
        <TabsList variant="line" className="w-full justify-start overflow-x-auto border-b pb-1">
          <TabsTrigger value="cold" className="flex-none px-3">
            {t.tabColdFiles}
            <Badge variant="secondary" className="ml-1 h-4 px-1.5 font-mono text-[10px]">{files.length}</Badge>
          </TabsTrigger>
          <TabsTrigger value="hot" className="flex-none px-3">
            {t.tabHotPreview}
            <Badge variant="secondary" className="ml-1 h-4 px-1.5 font-mono text-[10px]">{value.table.rows.toLocaleString()}</Badge>
          </TabsTrigger>
          <TabsTrigger value="flushes" className="flex-none px-3">
            {t.tabFlushes}
            <Badge variant="secondary" className="ml-1 h-4 px-1.5 font-mono text-[10px]">{flushList.length}</Badge>
          </TabsTrigger>
          <TabsTrigger value="schema" className="flex-none px-3">
            {t.tabSchemaIngest}
            <Badge variant="secondary" className="ml-1 h-4 px-1.5 font-mono text-[10px]">{value.table.columns.length}</Badge>
          </TabsTrigger>
        </TabsList>

        <TabsContent value="cold">
          {manifest.isPending ? (
            <TableSkeleton rows={6} columns={6} />
          ) : manifest.isError ? (
            <ErrorBanner error={manifest.error} t={t} onRetry={() => void manifest.refetch()} />
          ) : (
            <ColdFilesPanel files={files} datasetId={value.id} auth={auth} t={t} />
          )}
        </TabsContent>

        <TabsContent value="hot">
          <HotPreviewPanel auth={auth} dataset={value} enabled={activeTab === "hot"} t={t} />
        </TabsContent>

        <TabsContent value="flushes">
          {flushes.isPending ? (
            <TableSkeleton rows={5} columns={7} />
          ) : flushes.isError ? (
            <ErrorBanner error={flushes.error} t={t} onRetry={() => void flushes.refetch()} />
          ) : (
            <FlushesPanel flushes={flushList} locale={locale} t={t} />
          )}
        </TabsContent>

        <TabsContent value="schema">
          <SchemaAndIngestPanel dataset={value} t={t} />
        </TabsContent>
      </Tabs>
    </div>
  )
}

function ColdFilesPanel({
  files,
  datasetId,
  auth,
  t,
}: {
  files: ColdFile[]
  datasetId: string
  auth: AuthSdk
  t: Copy
}) {
  const [search, setSearch] = useState("")

  const filtered = useMemo(() => {
    const keyword = search.trim().toLowerCase()
    if (!keyword) return files
    return files.filter(
      (file) => file.bucket.toLowerCase().includes(keyword) || file.path.toLowerCase().includes(keyword),
    )
  }, [files, search])

  const columns = useMemo(
    () =>
      coldColumns.columns([
        coldColumns.accessor("bucket", {
          header: ({ column }) => (
            <SortHeader label={t.partition} sorted={column.getIsSorted()} onToggle={column.getToggleSortingHandler()} />
          ),
          cell: (info) => (
            <div className="min-w-0">
              <div className="font-mono text-xs font-medium">{info.getValue()}</div>
              <div className="truncate font-mono text-[11px] text-muted-foreground">{info.row.original.path}</div>
            </div>
          ),
        }),
        coldColumns.accessor("revision", {
          header: ({ column }) => (
            <SortHeader label={t.revision} align="right" sorted={column.getIsSorted()} onToggle={column.getToggleSortingHandler()} />
          ),
          cell: (info) => <div className="text-right font-mono text-xs tabular-nums">r{info.getValue()}</div>,
        }),
        coldColumns.display({
          id: "timeRange",
          header: () => <span className="text-muted-foreground">{t.timeCoverage}</span>,
          cell: ({ row }) => (
            <span className="font-mono text-xs text-muted-foreground tabular-nums">
              {formatIsoShort(row.original.min_time)} → {formatIsoShort(row.original.max_time)}
            </span>
          ),
        }),
        coldColumns.accessor("rows", {
          header: ({ column }) => (
            <SortHeader label={t.rows} align="right" sorted={column.getIsSorted()} onToggle={column.getToggleSortingHandler()} />
          ),
          cell: (info) => <div className="text-right font-mono text-xs tabular-nums">{info.getValue().toLocaleString()}</div>,
        }),
        coldColumns.accessor("bytes", {
          header: ({ column }) => (
            <SortHeader label={t.bytes} align="right" sorted={column.getIsSorted()} onToggle={column.getToggleSortingHandler()} />
          ),
          cell: (info) => <div className="text-right font-mono text-xs text-muted-foreground tabular-nums">{formatBytes(info.getValue())}</div>,
        }),
        coldColumns.display({
          id: "actions",
          header: () => null,
          cell: ({ row }) => {
            const file = row.original
            return (
              <div className="flex items-center justify-end gap-1">
                <CopyButton value={file.sha256} t={t} label={t.copySha256} />
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  aria-label={t.download}
                  title={t.download}
                  onClick={() => {
                    void downloadFile(
                      `/api/v1/datasets/${datasetId}/files/${encodeURI(file.path)}`,
                      auth,
                      file.path.split("/").pop() ?? file.path,
                    ).catch((error) => showError(error, t))
                  }}
                >
                  <DownloadIcon />
                </Button>
              </div>
            )
          },
        }),
      ]),
    [auth, datasetId, t],
  )

  const table = useTable({
    features: coldFeatures,
    columns,
    data: filtered,
    initialState: {
      pagination: { pageIndex: 0, pageSize: 20 },
      sorting: [{ id: "bucket", desc: true }],
    },
  })

  if (files.length === 0) {
    return (
      <Empty className="border bg-card py-10">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <FileArchiveIcon />
          </EmptyMedia>
          <EmptyTitle>{t.noColdFiles}</EmptyTitle>
          <EmptyDescription>{t.noColdFilesHint}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    )
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="relative w-full sm:w-72">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t.coldFilesSearchPlaceholder}
            className="h-8 pl-8 text-xs"
          />
        </div>
        <span className="text-xs text-muted-foreground tabular-nums">
          {filtered.length.toLocaleString()} / {files.length.toLocaleString()} {t.filesUnit}
        </span>
      </div>

      {filtered.length === 0 ? (
        <Empty className="border bg-card py-8">
          <EmptyHeader>
            <EmptyTitle>{t.noMatchingResults}</EmptyTitle>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="overflow-hidden rounded-lg border bg-card">
          <Table>
            <TableHeader className="bg-muted/40">
              {table.getHeaderGroups().map((group) => (
                <TableRow key={group.id} className="hover:bg-transparent">
                  {group.headers.map((header) => (
                    <TableHead key={header.id} className="h-9 px-3 text-xs">
                      {header.isPlaceholder ? null : <table.FlexRender header={header} />}
                    </TableHead>
                  ))}
                </TableRow>
              ))}
            </TableHeader>
            <TableBody>
              {table.getRowModel().rows.map((row) => (
                <TableRow key={row.id}>
                  {row.getAllCells().map((cell) => (
                    <TableCell key={cell.id} className="px-3 py-2">
                      <table.FlexRender cell={cell} />
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <Pager table={table} total={filtered.length} unit={t.filesUnit} />
        </div>
      )}
    </div>
  )
}

function HotPreviewPanel({
  auth,
  dataset,
  enabled,
  t,
}: {
  auth: AuthSdk
  dataset: DatasetView
  enabled: boolean
  t: Copy
}) {
  const [limit, setLimit] = useState("50")
  const rowsQuery = useQuery({
    queryKey: ["dataset-rows", dataset.id, limit],
    queryFn: () => request<RowsResponse>(`/api/v1/datasets/${dataset.id}/rows?limit=${limit}`, auth),
    enabled,
  })

  if (rowsQuery.isPending) return <TableSkeleton rows={6} columns={Math.min(dataset.table.columns.length, 6)} />
  if (rowsQuery.isError) return <ErrorBanner error={rowsQuery.error} t={t} onRetry={() => void rowsQuery.refetch()} />

  const rows = rowsQuery.data?.rows ?? []
  if (rows.length === 0) {
    return (
      <Empty className="border bg-card py-10">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <Table2Icon />
          </EmptyMedia>
          <EmptyTitle>{t.hotPreviewEmpty}</EmptyTitle>
          <EmptyDescription>{t.hotPreviewEmptyHint}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    )
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground tabular-nums">
          {t.hotPreviewShowing} {rows.length.toLocaleString()} {t.hotPreviewRowsUnit}
        </span>
        <div className="flex items-center gap-2">
          <Select value={limit} onValueChange={(value) => { if (value) setLimit(value) }}>
            <SelectTrigger size="sm" className="w-auto min-w-28 text-xs">
              <SelectValue>{(value) => `${t.hotPreviewCount}: ${value}`}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="20">20</SelectItem>
              <SelectItem value="50">50</SelectItem>
              <SelectItem value="100">100</SelectItem>
            </SelectContent>
          </Select>
          <Button type="button" size="sm" variant="outline" onClick={() => void rowsQuery.refetch()}>
            <RefreshCwIcon data-icon="inline-start" />
            {t.refresh}
          </Button>
        </div>
      </div>

      <div className="overflow-hidden rounded-lg border bg-card">
        <Table>
          <TableHeader className="bg-muted/40">
            <TableRow className="hover:bg-transparent">
              {dataset.table.columns.map((column) => (
                <TableHead key={column.name} className="h-9 px-3 text-xs">
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono font-medium">{column.name}</span>
                    <span className="font-normal text-muted-foreground">{columnTypeLabel(column.type, t)}</span>
                  </div>
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row, index) => (
              <TableRow key={index}>
                {dataset.table.columns.map((column) => {
                  const cellValue = row[column.name]
                  const isNumeric = column.type === "integer" || column.type === "real"
                  return (
                    <TableCell
                      key={column.name}
                      className={`max-w-72 truncate px-3 py-2 font-mono text-xs ${isNumeric ? "tabular-nums" : ""}`}
                    >
                      {cellValue === null || cellValue === undefined ? (
                        <span className="text-muted-foreground/60">null</span>
                      ) : typeof cellValue === "boolean" ? (
                        cellValue ? "true" : "false"
                      ) : (
                        String(cellValue)
                      )}
                    </TableCell>
                  )
                })}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  )
}

function FlushesPanel({ flushes, locale, t }: { flushes: Flush[]; locale: string; t: Copy }) {
  if (flushes.length === 0) {
    return (
      <Empty className="border bg-card py-10">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <HistoryIcon />
          </EmptyMedia>
          <EmptyTitle>{t.noFlushes}</EmptyTitle>
          <EmptyDescription>{t.noFlushesHint}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    )
  }

  return (
    <div className="overflow-hidden rounded-lg border bg-card">
      <Table>
        <TableHeader className="bg-muted/40">
          <TableRow className="hover:bg-transparent">
            <TableHead className="h-9 px-3 text-xs">{t.pass}</TableHead>
            <TableHead className="h-9 px-3 text-xs">{t.status}</TableHead>
            <TableHead className="h-9 px-3 text-xs">{t.trigger}</TableHead>
            <TableHead className="h-9 px-3 text-right text-xs">{t.partitions}</TableHead>
            <TableHead className="h-9 px-3 text-right text-xs">{t.rows}</TableHead>
            <TableHead className="h-9 px-3 text-right text-xs">{t.bytes}</TableHead>
            <TableHead className="h-9 px-3 text-xs">{t.startedAt}</TableHead>
            <TableHead className="h-9 px-3 text-right text-xs">{t.duration}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {flushes.map((entry) => (
            <TableRow key={entry.id}>
              <TableCell className="px-3 py-2 font-mono text-xs tabular-nums">#{entry.pass}</TableCell>
              <TableCell className="px-3 py-2">
                <div className="flex flex-col items-start gap-1">
                  <Badge
                    variant={
                      entry.status === "failed"
                        ? "destructive"
                        : entry.status === "completed"
                          ? "secondary"
                          : "outline"
                    }
                  >
                    {entry.status === "completed"
                      ? t.statusCompleted
                      : entry.status === "failed"
                        ? t.statusFailed
                        : t.statusRunning}
                  </Badge>
                  {entry.message && (
                    <span className={`max-w-md whitespace-normal text-xs ${entry.status === "failed" ? "text-destructive" : "text-muted-foreground"}`}>
                      {entry.message}
                    </span>
                  )}
                </div>
              </TableCell>
              <TableCell className="px-3 py-2 text-xs text-muted-foreground">{entry.trigger}</TableCell>
              <TableCell className="px-3 py-2 text-right font-mono text-xs tabular-nums">{entry.partitions}</TableCell>
              <TableCell className="px-3 py-2 text-right font-mono text-xs tabular-nums">{entry.rows.toLocaleString()}</TableCell>
              <TableCell className="px-3 py-2 text-right font-mono text-xs text-muted-foreground tabular-nums">{formatBytes(entry.bytes)}</TableCell>
              <TableCell className="px-3 py-2 text-xs text-muted-foreground tabular-nums">{formatTime(entry.created_at, locale)}</TableCell>
              <TableCell className="px-3 py-2 text-right font-mono text-xs text-muted-foreground tabular-nums">
                {formatDuration(entry.created_at, entry.finished_at)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}

function SchemaAndIngestPanel({ dataset, t }: { dataset: DatasetView; t: Copy }) {
  const [exampleTab, setExampleTab] = useState("json")
  const jsonSnippet = useMemo(() => ingestExample(dataset, t), [dataset, t])
  const parquetSnippet = useMemo(
    () =>
      `curl -X POST "https://firma.ntnl.io/api/v1/import/${dataset.id}" \\\n  -H "Authorization: Bearer $FIRMA_WRITE_TOKEN" \\\n  -H "Content-Type: application/octet-stream" \\\n  --data-binary @data.parquet`,
    [dataset.id],
  )
  const hotReadSnippet = useMemo(
    () =>
      `curl "https://firma.ntnl.io/api/v1/datasets/${dataset.id}/rows?limit=1000" \\\n  -H "Authorization: Bearer $AUTH_MINI_ACCESS_TOKEN"`,
    [dataset.id],
  )

  return (
    <div className="grid gap-4 lg:grid-cols-12">
      <div className="flex flex-col gap-2 lg:col-span-5">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-medium text-foreground">{t.schemaTitle}</span>
          <span className="text-muted-foreground">
            {t.primaryKey}: <span className="font-mono text-foreground">{dataset.table.primary_key.join(", ")}</span>
          </span>
        </div>
        <SchemaSummary table={dataset.table} t={t} />
      </div>

      <div className="flex flex-col gap-2 lg:col-span-7">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-foreground">{t.ingestExample}</span>
          <span className="text-xs text-muted-foreground">{t.granularity}: {granularityLabel(dataset.table.granularity, t)}</span>
        </div>
        <div className="rounded-lg border bg-card p-3.5">
          <Tabs value={exampleTab} onValueChange={setExampleTab} className="gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <TabsList>
                <TabsTrigger value="json" className="px-2.5 text-xs">{t.exampleTabJson}</TabsTrigger>
                <TabsTrigger value="parquet" className="px-2.5 text-xs">{t.exampleTabParquet}</TabsTrigger>
                <TabsTrigger value="hot" className="px-2.5 text-xs">{t.exampleTabHotRead}</TabsTrigger>
              </TabsList>
              <CopyButton
                value={exampleTab === "json" ? jsonSnippet : exampleTab === "parquet" ? parquetSnippet : hotReadSnippet}
                t={t}
                size="xs"
                variant="outline"
              />
            </div>

            <TabsContent value="json" className="flex flex-col gap-2">
              <p className="text-xs text-muted-foreground">{t.ingestExampleHint}</p>
              <pre className="overflow-x-auto rounded-md bg-muted/60 p-3 font-mono text-xs leading-relaxed">{jsonSnippet}</pre>
            </TabsContent>

            <TabsContent value="parquet" className="flex flex-col gap-2">
              <p className="text-xs text-muted-foreground">{t.parquetImportHint}</p>
              <pre className="overflow-x-auto rounded-md bg-muted/60 p-3 font-mono text-xs leading-relaxed">{parquetSnippet}</pre>
            </TabsContent>

            <TabsContent value="hot" className="flex flex-col gap-2">
              <p className="text-xs text-muted-foreground">{t.hotReadHint}</p>
              <pre className="overflow-x-auto rounded-md bg-muted/60 p-3 font-mono text-xs leading-relaxed">{hotReadSnippet}</pre>
            </TabsContent>
          </Tabs>
        </div>
      </div>
    </div>
  )
}

function ingestExample(dataset: DatasetView, t: Copy) {
  const table = dataset.table
  const sample: Record<string, unknown> = {}
  for (const column of table.columns) {
    sample[column.name] =
      column.type === "timestamp"
        ? "2026-10-01T00:00:00Z"
        : column.type === "integer"
          ? 1
          : column.type === "real"
            ? 1.5
            : column.type === "boolean"
              ? true
              : "value"
  }
  const body = JSON.stringify({ upsert: [sample] }, null, 2)
  return `curl -X POST "https://firma.ntnl.io/api/v1/ingest/${dataset.id}" \\\n  -H "Authorization: Bearer $FIRMA_WRITE_TOKEN" \\\n  -H "Content-Type: application/json" \\\n  -d '${body}'\n\n# ${t.ingestExampleRewrite}\n# {"delete": [{"${table.primary_key.join('": "…", "')}": "…"}]}`
}
