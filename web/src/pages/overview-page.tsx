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
  ArrowRightIcon,
  DatabaseIcon,
  FlameIcon,
  HardDriveDownloadIcon,
  PlusIcon,
  SearchIcon,
} from "lucide-react"
import { Link, useNavigate } from "react-router-dom"
import { toast } from "sonner"

import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { CreateDatasetDialog } from "../components/create-dataset-dialog"
import { CopyButton, ErrorBanner, MetricStrip, PageToolbar, SortHeader, TableSkeleton } from "../components/page-ui"
import { Pager } from "../components/pager"
import { request, type AuthSdk } from "../lib/api"
import { formatBytes, showError } from "../lib/format"
import { cadenceLabel, granularityLabel, type Copy } from "../lib/i18n"
import type { CoolingRequest, DatasetView } from "../lib/types"

const features = tableFeatures({
  rowSortingFeature,
  rowPaginationFeature,
  sortedRowModel: createSortedRowModel(),
  paginatedRowModel: createPaginatedRowModel(),
})

const helper = createColumnHelper<typeof features, DatasetView>()

export function OverviewPage({ auth, t, isRoot }: { auth: AuthSdk; t: Copy; isRoot: boolean }) {
  const navigate = useNavigate()
  const datasets = useQuery({ queryKey: ["datasets"], queryFn: () => request<DatasetView[]>("/api/v1/datasets", auth) })
  const [search, setSearch] = useState("")
  const [coolableOnly, setCoolableOnly] = useState(false)
  const [creating, setCreating] = useState(false)

  const list = useMemo(() => datasets.data ?? [], [datasets.data])

  const totals = useMemo(
    () =>
      list.reduce(
        (acc, dataset) => ({
          hot: acc.hot + dataset.table.rows,
          coolable: acc.coolable + dataset.table.coolable_rows,
          coldFiles: acc.coldFiles + dataset.table.cold_files,
          coldBytes: acc.coldBytes + dataset.table.cold_bytes,
        }),
        { hot: 0, coolable: 0, coldFiles: 0, coldBytes: 0 },
      ),
    [list],
  )

  const filtered = useMemo(() => {
    const keyword = search.trim().toLowerCase()
    return list.filter((dataset) => {
      if (coolableOnly && dataset.table.coolable_rows <= 0) return false
      if (!keyword) return true
      return (
        dataset.name.toLowerCase().includes(keyword) ||
        dataset.id.toLowerCase().includes(keyword) ||
        dataset.description.toLowerCase().includes(keyword)
      )
    })
  }, [list, search, coolableOnly])

  const columns = useMemo(
    () =>
      helper.columns([
        helper.accessor("name", {
          header: ({ column }) => (
            <SortHeader label={t.datasets} sorted={column.getIsSorted()} onToggle={column.getToggleSortingHandler()} />
          ),
          cell: (info) => {
            const dataset = info.row.original
            return (
              <div className="flex min-w-0 items-center gap-2">
                <div className="min-w-0">
                  <div className="truncate font-medium text-foreground">{dataset.name}</div>
                  <div className="flex items-center gap-1 text-xs text-muted-foreground">
                    <span className="truncate font-mono">{dataset.id}</span>
                    <CopyButton value={dataset.id} t={t} label={t.copyDatasetId} className="size-5 opacity-60 hover:opacity-100" />
                  </div>
                </div>
              </div>
            )
          },
        }),
        helper.accessor("cadence", {
          header: () => <span className="text-muted-foreground">{t.coolingTitle}</span>,
          cell: (info) => {
            const dataset = info.row.original
            return (
              <span className="text-xs text-muted-foreground">
                {cadenceLabel(dataset.cadence, t)} · {granularityLabel(dataset.table.granularity, t)}
              </span>
            )
          },
        }),
        helper.accessor((row) => row.table.rows, {
          id: "hotRows",
          header: ({ column }) => (
            <SortHeader label={t.hotRows} align="right" sorted={column.getIsSorted()} onToggle={column.getToggleSortingHandler()} />
          ),
          cell: (info) => <div className="text-right font-mono text-xs tabular-nums">{info.getValue().toLocaleString()}</div>,
        }),
        helper.accessor((row) => row.table.coolable_rows, {
          id: "coolableRows",
          header: ({ column }) => (
            <SortHeader label={t.coolableRows} align="right" sorted={column.getIsSorted()} onToggle={column.getToggleSortingHandler()} />
          ),
          cell: (info) => {
            const value = info.getValue()
            return (
              <div className="text-right font-mono text-xs tabular-nums">
                {value > 0 ? <Badge variant="secondary" className="font-mono text-[11px]">{value.toLocaleString()}</Badge> : <span className="text-muted-foreground">0</span>}
              </div>
            )
          },
        }),
        helper.accessor((row) => row.table.cold_files, {
          id: "coldFiles",
          header: ({ column }) => (
            <SortHeader label={t.coldFiles} align="right" sorted={column.getIsSorted()} onToggle={column.getToggleSortingHandler()} />
          ),
          cell: (info) => <div className="text-right font-mono text-xs tabular-nums">{info.getValue().toLocaleString()}</div>,
        }),
        helper.accessor((row) => row.table.cold_bytes, {
          id: "coldBytes",
          header: ({ column }) => (
            <SortHeader label={t.coldBytes} align="right" sorted={column.getIsSorted()} onToggle={column.getToggleSortingHandler()} />
          ),
          cell: (info) => <div className="text-right font-mono text-xs text-muted-foreground tabular-nums">{formatBytes(info.getValue())}</div>,
        }),
        helper.display({
          id: "actions",
          header: () => null,
          cell: ({ row }) => (
            <div className="flex items-center justify-end gap-1" onClick={(event) => event.stopPropagation()}>
              {isRoot && <InlineFlushButton auth={auth} dataset={row.original} t={t} />}
              <Link
                to={`/datasets/${row.original.id}`}
                className={buttonVariants({ variant: "ghost", size: "icon-xs" })}
                aria-label={t.openDataset}
              >
                <ArrowRightIcon />
              </Link>
            </div>
          ),
        }),
      ]),
    [auth, isRoot, t],
  )

  const table = useTable({
    features,
    columns,
    data: filtered,
    initialState: {
      pagination: { pageIndex: 0, pageSize: 15 },
      sorting: [{ id: "coolableRows", desc: true }],
    },
  })

  return (
    <div className="flex flex-col gap-4">
      <MetricStrip
        items={[
          {
            label: t.statDatasets,
            value: datasets.isPending ? <Skeleton className="h-6 w-12" /> : list.length.toLocaleString(),
          },
          {
            label: t.statHotRows,
            value: datasets.isPending ? <Skeleton className="h-6 w-20" /> : totals.hot.toLocaleString(),
            sub: !datasets.isPending && totals.coolable > 0 ? `${totals.coolable.toLocaleString()} ${t.statCoolableSummary}` : undefined,
          },
          {
            label: t.statColdFiles,
            value: datasets.isPending ? <Skeleton className="h-6 w-16" /> : totals.coldFiles.toLocaleString(),
          },
          {
            label: t.statColdBytes,
            value: datasets.isPending ? <Skeleton className="h-6 w-20" /> : formatBytes(totals.coldBytes),
          },
        ]}
      />

      <PageToolbar
        title={
          <div className="relative w-full min-w-52 sm:w-72">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={t.datasetsSearchPlaceholder}
              className="h-8 pl-8 text-xs"
            />
          </div>
        }
        meta={
          <Button
            type="button"
            size="sm"
            variant={coolableOnly ? "default" : "outline"}
            onClick={() => setCoolableOnly((prev) => !prev)}
          >
            <FlameIcon data-icon="inline-start" />
            {t.filterCoolableOnly}
            {totals.coolable > 0 && <span className="ml-0.5 font-mono text-[11px] opacity-80">({list.filter((d) => d.table.coolable_rows > 0).length})</span>}
          </Button>
        }
        actions={
          <>
            <Link to="/sync" className={buttonVariants({ variant: "outline", size: "sm" })}>
              <HardDriveDownloadIcon data-icon="inline-start" />
              {t.sync}
            </Link>
            {isRoot && (
              <Button size="sm" onClick={() => setCreating(true)}>
                <PlusIcon data-icon="inline-start" />
                {t.newDataset}
              </Button>
            )}
          </>
        }
      />

      {datasets.isPending ? (
        <TableSkeleton rows={6} columns={6} />
      ) : datasets.isError ? (
        <ErrorBanner error={datasets.error} t={t} onRetry={() => void datasets.refetch()} />
      ) : list.length === 0 ? (
        <Empty className="border bg-card py-10">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <DatabaseIcon />
            </EmptyMedia>
            <EmptyTitle>{t.noDatasets}</EmptyTitle>
            <EmptyDescription>{t.noDatasetsHint}</EmptyDescription>
          </EmptyHeader>
          <EmptyContent className="max-w-lg">
            <ol className="grid w-full gap-2 text-left text-xs text-muted-foreground sm:grid-cols-3">
              <li className="rounded-md border bg-muted/30 p-2.5"><span className="mb-1 block font-mono text-[11px] font-semibold text-foreground">01</span>{t.quickStart1}</li>
              <li className="rounded-md border bg-muted/30 p-2.5"><span className="mb-1 block font-mono text-[11px] font-semibold text-foreground">02</span>{t.quickStart2}</li>
              <li className="rounded-md border bg-muted/30 p-2.5"><span className="mb-1 block font-mono text-[11px] font-semibold text-foreground">03</span>{t.quickStart3}</li>
            </ol>
            {isRoot && (
              <Button size="sm" className="mt-1" onClick={() => setCreating(true)}>
                <PlusIcon data-icon="inline-start" />
                {t.newDataset}
              </Button>
            )}
          </EmptyContent>
        </Empty>
      ) : filtered.length === 0 ? (
        <Empty className="border bg-card py-8">
          <EmptyHeader>
            <EmptyTitle>{t.noMatchingResults}</EmptyTitle>
          </EmptyHeader>
          <EmptyContent>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setSearch("")
                setCoolableOnly(false)
              }}
            >
              {t.clearFilters}
            </Button>
          </EmptyContent>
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
                <TableRow
                  key={row.id}
                  className="cursor-pointer"
                  onClick={() => void navigate(`/datasets/${row.original.id}`)}
                >
                  {row.getAllCells().map((cell) => (
                    <TableCell key={cell.id} className="px-3 py-2.5">
                      <table.FlexRender cell={cell} />
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <Pager table={table} total={filtered.length} unit={t.datasetsUnit} />
        </div>
      )}

      <CreateDatasetDialog
        open={creating}
        onOpenChange={setCreating}
        auth={auth}
        t={t}
        onCreated={(dataset) => void navigate(`/datasets/${dataset.id}`)}
      />
    </div>
  )
}

function InlineFlushButton({ auth, dataset, t }: { auth: AuthSdk; dataset: DatasetView; t: Copy }) {
  const queryClient = useQueryClient()
  const flush = useMutation({
    mutationFn: () => request<CoolingRequest>(`/api/v1/datasets/${dataset.id}/flushes`, auth, { method: "POST" }),
    onSuccess: (result) => {
      toast.success(`${t.coolingRequested} · ${result.coolable_rows.toLocaleString()} ${t.rows}`)
      void queryClient.invalidateQueries()
    },
    onError: (error) => showError(error, t),
  })
  return (
    <Button
      type="button"
      size="xs"
      variant={dataset.table.coolable_rows > 0 ? "outline" : "ghost"}
      disabled={flush.isPending}
      onClick={() => flush.mutate()}
    >
      <FlameIcon data-icon="inline-start" />
      {flush.isPending ? t.flushing : t.flush}
    </Button>
  )
}
