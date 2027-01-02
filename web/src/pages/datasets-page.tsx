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
  DatabaseIcon,
  FlameIcon,
  HardDriveDownloadIcon,
  LayoutGridIcon,
  PlusIcon,
  SearchIcon,
  TablePropertiesIcon,
} from "lucide-react"
import { Link, useNavigate } from "react-router-dom"
import { toast } from "sonner"

import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { CreateDatasetDialog } from "../components/create-dataset-dialog"
import { CopyButton, ErrorBanner, PageToolbar, SortHeader, TableSkeleton } from "../components/page-ui"
import { Pager } from "../components/pager"
import { request, type AuthSdk } from "../lib/api"
import { formatBytes, showError } from "../lib/format"
import { cadenceLabel, granularityLabel, type Copy } from "../lib/i18n"
import type { CoolingCadence, CoolingRequest, DatasetView } from "../lib/types"

const features = tableFeatures({
  rowSortingFeature,
  rowPaginationFeature,
  sortedRowModel: createSortedRowModel(),
  paginatedRowModel: createPaginatedRowModel(),
})

const helper = createColumnHelper<typeof features, DatasetView>()

export function DatasetsPage({ auth, t, isRoot }: { auth: AuthSdk; t: Copy; isRoot: boolean }) {
  const navigate = useNavigate()
  const datasets = useQuery({ queryKey: ["datasets"], queryFn: () => request<DatasetView[]>("/api/v1/datasets", auth) })
  const [creating, setCreating] = useState(false)
  const [search, setSearch] = useState("")
  const [cadenceFilter, setCadenceFilter] = useState<"all" | CoolingCadence>("all")
  const [coolableOnly, setCoolableOnly] = useState(false)
  const [viewMode, setViewMode] = useState<"table" | "cards">("table")

  const list = useMemo(() => datasets.data ?? [], [datasets.data])

  const filtered = useMemo(() => {
    const keyword = search.trim().toLowerCase()
    return list.filter((dataset) => {
      if (cadenceFilter !== "all" && dataset.cadence !== cadenceFilter) return false
      if (coolableOnly && dataset.table.coolable_rows <= 0) return false
      if (!keyword) return true
      return (
        dataset.name.toLowerCase().includes(keyword) ||
        dataset.id.toLowerCase().includes(keyword) ||
        dataset.description.toLowerCase().includes(keyword)
      )
    })
  }, [list, search, cadenceFilter, coolableOnly])

  const hasFilters = search.trim() !== "" || cadenceFilter !== "all" || coolableOnly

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
              <div className="min-w-0 max-w-md">
                <div className="flex items-center gap-1.5">
                  <span className="truncate font-medium text-foreground">{dataset.name}</span>
                  <span className="truncate font-mono text-xs text-muted-foreground">{dataset.id}</span>
                  <CopyButton value={dataset.id} t={t} label={t.copyDatasetId} className="size-5 opacity-60 hover:opacity-100" />
                </div>
                {dataset.description && (
                  <p className="truncate text-xs text-muted-foreground">{dataset.description}</p>
                )}
              </div>
            )
          },
        }),
        helper.accessor("cadence", {
          header: () => <span className="text-muted-foreground">{t.coolingTitle}</span>,
          cell: (info) => {
            const dataset = info.row.original
            return (
              <div className="flex items-center gap-1.5">
                <Badge variant="outline" className="text-[11px] font-normal">{cadenceLabel(dataset.cadence, t)}</Badge>
                <span className="text-xs text-muted-foreground">{granularityLabel(dataset.table.granularity, t)}</span>
              </div>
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
        helper.accessor("last_revision", {
          header: ({ column }) => (
            <SortHeader label={t.revision} align="right" sorted={column.getIsSorted()} onToggle={column.getToggleSortingHandler()} />
          ),
          cell: (info) => <div className="text-right font-mono text-xs text-muted-foreground tabular-nums">r{info.getValue()}</div>,
        }),
        helper.display({
          id: "actions",
          header: () => null,
          cell: ({ row }) => (
            <div className="flex items-center justify-end gap-1" onClick={(event) => event.stopPropagation()}>
              <Link
                to={`/sync?create=${encodeURIComponent(row.original.id)}`}
                className={buttonVariants({ variant: "ghost", size: "icon-xs" })}
                aria-label={t.createSyncerForDataset}
                title={t.createSyncerForDataset}
              >
                <HardDriveDownloadIcon />
              </Link>
              {isRoot && <FlushButton auth={auth} dataset={row.original} t={t} />}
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
      pagination: { pageIndex: 0, pageSize: 20 },
      sorting: [{ id: "name", desc: false }],
    },
  })

  return (
    <div className="flex flex-col gap-4">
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
          <div className="flex flex-wrap items-center gap-2">
            <Select value={cadenceFilter} onValueChange={(value) => setCadenceFilter(value as "all" | CoolingCadence)}>
              <SelectTrigger size="sm" className="w-auto min-w-32 text-xs">
                <SelectValue>
                  {(value) => (value === "all" ? `${t.coolingTitle}: ${t.all}` : cadenceLabel(value as CoolingCadence, t))}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t.all}</SelectItem>
                <SelectItem value="daily">{t.cadenceDaily}</SelectItem>
                <SelectItem value="weekly">{t.cadenceWeekly}</SelectItem>
                <SelectItem value="monthly">{t.cadenceMonthly}</SelectItem>
              </SelectContent>
            </Select>
            <Button
              type="button"
              size="sm"
              variant={coolableOnly ? "default" : "outline"}
              onClick={() => setCoolableOnly((prev) => !prev)}
            >
              <FlameIcon data-icon="inline-start" />
              {t.filterCoolableOnly}
            </Button>
          </div>
        }
        actions={
          <>
            <div className="inline-flex items-center rounded-md border bg-muted/40 p-0.5">
              <Button
                type="button"
                size="icon-xs"
                variant={viewMode === "table" ? "secondary" : "ghost"}
                aria-label={t.viewTable}
                title={t.viewTable}
                onClick={() => setViewMode("table")}
              >
                <TablePropertiesIcon />
              </Button>
              <Button
                type="button"
                size="icon-xs"
                variant={viewMode === "cards" ? "secondary" : "ghost"}
                aria-label={t.viewCards}
                title={t.viewCards}
                onClick={() => setViewMode("cards")}
              >
                <LayoutGridIcon />
              </Button>
            </div>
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
        <TableSkeleton rows={8} columns={7} />
      ) : datasets.isError ? (
        <ErrorBanner error={datasets.error} t={t} onRetry={() => void datasets.refetch()} />
      ) : list.length === 0 ? (
        <Empty className="border bg-card py-12">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <DatabaseIcon />
            </EmptyMedia>
            <EmptyTitle>{t.noDatasets}</EmptyTitle>
            <EmptyDescription>{t.noDatasetsHint}</EmptyDescription>
          </EmptyHeader>
          {isRoot && (
            <EmptyContent>
              <Button size="sm" onClick={() => setCreating(true)}>
                <PlusIcon data-icon="inline-start" />
                {t.newDataset}
              </Button>
            </EmptyContent>
          )}
        </Empty>
      ) : filtered.length === 0 ? (
        <Empty className="border bg-card py-10">
          <EmptyHeader>
            <EmptyTitle>{t.noMatchingResults}</EmptyTitle>
          </EmptyHeader>
          {hasFilters && (
            <EmptyContent>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setSearch("")
                  setCadenceFilter("all")
                  setCoolableOnly(false)
                }}
              >
                {t.clearFilters}
              </Button>
            </EmptyContent>
          )}
        </Empty>
      ) : viewMode === "table" ? (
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
      ) : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {filtered.map((dataset) => (
            <div
              key={dataset.id}
              role="button"
              tabIndex={0}
              onClick={() => void navigate(`/datasets/${dataset.id}`)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault()
                  void navigate(`/datasets/${dataset.id}`)
                }
              }}
              className="flex cursor-pointer flex-col gap-3 rounded-lg border bg-card p-3.5 transition-colors hover:border-foreground/30"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="truncate font-medium text-foreground">{dataset.name}</div>
                  <div className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground">
                    <span className="truncate font-mono">{dataset.id}</span>
                    <CopyButton value={dataset.id} t={t} label={t.copyDatasetId} className="size-5" />
                  </div>
                </div>
                <Badge variant="outline" className="shrink-0 font-mono text-[11px]">r{dataset.last_revision}</Badge>
              </div>
              {dataset.description && (
                <p className="line-clamp-2 text-xs text-muted-foreground">{dataset.description}</p>
              )}
              <div className="grid grid-cols-3 gap-2 rounded-md bg-muted/40 px-2.5 py-2 text-xs tabular-nums">
                <div>
                  <div className="text-[11px] text-muted-foreground">{t.hotRows}</div>
                  <div className="font-mono font-medium">{dataset.table.rows.toLocaleString()}</div>
                </div>
                <div>
                  <div className="text-[11px] text-muted-foreground">{t.coolableRows}</div>
                  <div className="font-mono font-medium">{dataset.table.coolable_rows.toLocaleString()}</div>
                </div>
                <div>
                  <div className="text-[11px] text-muted-foreground">{t.coldBytes}</div>
                  <div className="font-mono font-medium">{formatBytes(dataset.table.cold_bytes)}</div>
                </div>
              </div>
              <div className="mt-auto flex items-center justify-between gap-2 border-t pt-2.5 text-xs text-muted-foreground" onClick={(event) => event.stopPropagation()}>
                <span>{cadenceLabel(dataset.cadence, t)} · {granularityLabel(dataset.table.granularity, t)} · {dataset.table.cold_files} {t.filesUnit}</span>
                <div className="flex items-center gap-1">
                  {isRoot && <FlushButton auth={auth} dataset={dataset} t={t} />}
                </div>
              </div>
            </div>
          ))}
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

function FlushButton({ auth, dataset, t }: { auth: AuthSdk; dataset: DatasetView; t: Copy }) {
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
