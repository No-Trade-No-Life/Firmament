import { Fragment, useMemo, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  AlertTriangleIcon,
  FolderOpenIcon,
  HardDriveDownloadIcon,
  PlusIcon,
  RefreshCcwIcon,
  SearchIcon,
  Trash2Icon,
} from "lucide-react"
import { Link, useSearchParams } from "react-router-dom"
import { toast } from "sonner"

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { ErrorBanner, PageToolbar, TableSkeleton } from "../components/page-ui"
import { errorMessage, request, requestBytes, type AuthSdk } from "../lib/api"
import { formatTime, formatTimeAgo, showError } from "../lib/format"
import type { Copy } from "../lib/i18n"
import type { DatasetView, Manifest, Syncer } from "../lib/types"
import {
  ensurePermission,
  loadDirectoryHandle,
  pickDirectory,
  runSync,
  saveDirectoryHandle,
  supportsDirectorySync,
  type DirectoryHandleLike,
  type SyncProgress,
} from "../lib/sync"

export function SyncPage({ auth, locale, t }: { auth: AuthSdk; locale: string; t: Copy }) {
  const queryClient = useQueryClient()
  const [searchParams, setSearchParams] = useSearchParams()
  const syncers = useQuery({ queryKey: ["syncers"], queryFn: () => request<Syncer[]>("/api/v1/syncers", auth) })
  const datasets = useQuery({ queryKey: ["datasets"], queryFn: () => request<DatasetView[]>("/api/v1/datasets", auth) })

  const initialCreate = searchParams.get("create") ?? ""
  const [creating, setCreating] = useState(initialCreate !== "")
  const [name, setName] = useState(initialCreate ? `${initialCreate}-local` : "")
  const [datasetId, setDatasetId] = useState(initialCreate)
  const [search, setSearch] = useState("")
  const [progress, setProgress] = useState<Record<string, SyncProgress>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [removing, setRemoving] = useState<Syncer | null>(null)

  const supported = supportsDirectorySync()
  const list = useMemo(() => syncers.data ?? [], [syncers.data])
  const datasetList = useMemo(() => datasets.data ?? [], [datasets.data])
  const datasetMap = useMemo(() => new Map(datasetList.map((dataset) => [dataset.id, dataset])), [datasetList])

  const clearCreateParam = () => {
    if (!searchParams.has("create")) return
    const next = new URLSearchParams(searchParams)
    next.delete("create")
    setSearchParams(next, { replace: true })
  }

  const filtered = useMemo(() => {
    const keyword = search.trim().toLowerCase()
    if (!keyword) return list
    return list.filter((syncer) => {
      const dataset = datasetMap.get(syncer.dataset_id)
      return (
        syncer.name.toLowerCase().includes(keyword) ||
        syncer.dataset_id.toLowerCase().includes(keyword) ||
        (dataset?.name.toLowerCase().includes(keyword) ?? false)
      )
    })
  }, [list, search, datasetMap])

  const create = useMutation({
    mutationFn: () =>
      request<Syncer>("/api/v1/syncers", auth, {
        method: "POST",
        body: JSON.stringify({ name: name.trim(), dataset_id: datasetId }),
      }),
    onSuccess: () => {
      setCreating(false)
      setName("")
      setDatasetId("")
      clearCreateParam()
      void queryClient.invalidateQueries({ queryKey: ["syncers"] })
    },
    onError: (error) => showError(error, t),
  })

  const remove = useMutation({
    mutationFn: (syncer: Syncer) => request<void>(`/api/v1/syncers/${syncer.id}`, auth, { method: "DELETE" }),
    onSuccess: () => {
      setRemoving(null)
      void queryClient.invalidateQueries({ queryKey: ["syncers"] })
    },
    onError: (error) => showError(error, t),
  })

  async function run(syncer: Syncer, pick: boolean) {
    setBusy(syncer.id)
    setProgress((previous) => ({ ...previous, [syncer.id]: { phase: "scanning", total: 0, completed: 0, current: "" } }))
    try {
      let handle: DirectoryHandleLike | null = pick ? null : await loadDirectoryHandle(syncer.id)
      if (handle && !(await ensurePermission(handle))) handle = null
      if (!handle) {
        handle = await pickDirectory()
        if (!(await ensurePermission(handle))) throw new Error(t.syncPermissionDenied)
        await saveDirectoryHandle(syncer.id, handle)
      }
      const query = new URLSearchParams({ since: String(syncer.last_revision) })
      const manifest = await request<Manifest>(`/api/v1/datasets/${syncer.dataset_id}/manifest?${query.toString()}`, auth)
      const summary = await runSync({
        directory: handle,
        datasetId: syncer.dataset_id,
        latestRevision: manifest.latest_revision,
        files: manifest.files.map((file) => ({ path: file.path, size: file.bytes, sha256: file.sha256 })),
        download: (path) => requestBytes(`/api/v1/datasets/${syncer.dataset_id}/files/${encodeURI(path)}`, auth),
        onProgress: (value) => setProgress((previous) => ({ ...previous, [syncer.id]: value })),
      })
      await request(`/api/v1/syncers/${syncer.id}/completed`, auth, {
        method: "POST",
        body: JSON.stringify({ revision: summary.latestRevision }),
      })
      toast.success(`${t.syncCompleted}: ↓${summary.downloaded} · ✕${summary.removed} · =${summary.skipped}`)
      void queryClient.invalidateQueries({ queryKey: ["syncers"] })
    } catch (error) {
      const message = errorMessage(error, t)
      setProgress((previous) => ({
        ...previous,
        [syncer.id]: { phase: "failed", total: 0, completed: 0, current: "", error: message },
      }))
      showError(error, t)
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="flex flex-col gap-4">
      {!supported && (
        <Alert>
          <AlertTriangleIcon />
          <AlertTitle>{t.syncTitle}</AlertTitle>
          <AlertDescription>{t.syncUnsupported}</AlertDescription>
        </Alert>
      )}

      <PageToolbar
        title={
          <div className="relative w-full min-w-52 sm:w-72">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={t.syncSearchPlaceholder}
              className="h-8 pl-8 text-xs"
            />
          </div>
        }
        meta={<span className="text-xs text-muted-foreground">{t.syncDescription}</span>}
        actions={
          <Button size="sm" onClick={() => setCreating(true)}>
            <PlusIcon data-icon="inline-start" />
            {t.newSyncer}
          </Button>
        }
      />

      {syncers.isPending ? (
        <TableSkeleton rows={5} columns={5} />
      ) : syncers.isError ? (
        <ErrorBanner error={syncers.error} t={t} onRetry={() => void syncers.refetch()} />
      ) : list.length === 0 ? (
        <Empty className="border bg-card py-12">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <HardDriveDownloadIcon />
            </EmptyMedia>
            <EmptyTitle>{t.noSyncers}</EmptyTitle>
            <EmptyDescription>{t.noSyncersHint}</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button size="sm" onClick={() => setCreating(true)}>
              <PlusIcon data-icon="inline-start" />
              {t.newSyncer}
            </Button>
          </EmptyContent>
        </Empty>
      ) : filtered.length === 0 ? (
        <Empty className="border bg-card py-8">
          <EmptyHeader>
            <EmptyTitle>{t.noMatchingResults}</EmptyTitle>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="overflow-hidden rounded-lg border bg-card">
          <Table>
            <TableHeader className="bg-muted/40">
              <TableRow className="hover:bg-transparent">
                <TableHead className="h-9 px-3 text-xs">{t.syncerName}</TableHead>
                <TableHead className="h-9 px-3 text-xs">{t.syncerDataset}</TableHead>
                <TableHead className="h-9 px-3 text-xs">{t.mirroredRevision}</TableHead>
                <TableHead className="h-9 px-3 text-xs">{t.lastSynced}</TableHead>
                <TableHead className="h-9 px-3 text-right text-xs" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((syncer) => {
                const state = progress[syncer.id]
                const dataset = datasetMap.get(syncer.dataset_id)
                const latestRev = dataset?.last_revision ?? null
                const behind = latestRev !== null ? Math.max(0, latestRev - syncer.last_revision) : 0
                const isRunning = busy === syncer.id
                const showProgress = state && (isRunning || state.phase === "failed")
                const ratio = state && state.total > 0 ? Math.min(100, Math.round((state.completed / state.total) * 100)) : 0

                return (
                  <Fragment key={syncer.id}>
                    <TableRow>
                      <TableCell className="px-3 py-2.5 font-medium">{syncer.name}</TableCell>
                      <TableCell className="px-3 py-2.5">
                        <Link to={`/datasets/${syncer.dataset_id}`} className="group inline-flex flex-col">
                          <span className="text-sm font-medium group-hover:underline">{dataset?.name ?? syncer.dataset_id}</span>
                          <span className="font-mono text-xs text-muted-foreground">{syncer.dataset_id}</span>
                        </Link>
                      </TableCell>
                      <TableCell className="px-3 py-2.5">
                        <div className="flex flex-wrap items-center gap-1.5 font-mono text-xs tabular-nums">
                          <span>r{syncer.last_revision}{latestRev !== null ? ` / r${latestRev}` : ""}</span>
                          {!syncer.last_synced_at ? (
                            <Badge variant="outline" className="font-sans text-[11px] font-normal">{t.syncStatusIdle}</Badge>
                          ) : behind > 0 ? (
                            <Badge variant="default" className="font-sans text-[11px] font-normal">
                              {t.syncStatusBehind} {behind} {t.syncStatusRevisionsUnit}
                            </Badge>
                          ) : (
                            <Badge variant="secondary" className="font-sans text-[11px] font-normal">{t.syncStatusUpToDate}</Badge>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className="px-3 py-2.5 text-xs text-muted-foreground tabular-nums">
                        {syncer.last_synced_at ? (
                          <div title={formatTime(syncer.last_synced_at, locale)}>
                            <div className="text-foreground">{formatTimeAgo(syncer.last_synced_at, locale)}</div>
                            <div className="text-[11px] text-muted-foreground">{formatTime(syncer.last_synced_at, locale)}</div>
                          </div>
                        ) : (
                          <span>{t.neverSynced}</span>
                        )}
                      </TableCell>
                      <TableCell className="px-3 py-2.5 text-right">
                        <div className="flex items-center justify-end gap-1">
                          <Button
                            size="xs"
                            variant={behind > 0 || !syncer.last_synced_at ? "default" : "outline"}
                            disabled={!supported || isRunning}
                            onClick={() => void run(syncer, false)}
                          >
                            <RefreshCcwIcon data-icon="inline-start" className={isRunning ? "animate-spin" : undefined} />
                            {syncer.last_synced_at ? t.syncNow : t.syncPick}
                          </Button>
                          {syncer.last_synced_at && (
                            <Button
                              size="icon-xs"
                              variant="ghost"
                              disabled={!supported || isRunning}
                              aria-label={t.syncChangeDir}
                              title={t.syncChangeDir}
                              onClick={() => void run(syncer, true)}
                            >
                              <FolderOpenIcon />
                            </Button>
                          )}
                          <Button
                            size="icon-xs"
                            variant="ghost"
                            disabled={isRunning}
                            aria-label={t.remove}
                            title={t.remove}
                            onClick={() => setRemoving(syncer)}
                          >
                            <Trash2Icon />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                    {showProgress && state && (
                      <TableRow className="bg-muted/25 hover:bg-muted/25">
                        <TableCell colSpan={5} className="px-3 py-2">
                          {state.phase === "failed" ? (
                            <p role="alert" className="whitespace-normal text-xs text-destructive">
                              {t.progressFailed}: {state.error}
                            </p>
                          ) : (
                            <div className="flex flex-col gap-1.5">
                              <div className="flex items-center justify-between gap-2 text-xs tabular-nums">
                                <span className="truncate font-medium">
                                  {phaseLabel(state, t)}
                                  {state.current && <span className="ml-2 font-mono font-normal text-muted-foreground">{state.current}</span>}
                                </span>
                                {state.total > 0 && <span className="shrink-0 font-mono text-muted-foreground">{ratio}%</span>}
                              </div>
                              <div
                                role="progressbar"
                                aria-valuemin={0}
                                aria-valuemax={100}
                                aria-valuenow={ratio}
                                className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
                              >
                                <div
                                  className="h-full rounded-full bg-primary transition-all duration-200"
                                  style={{ width: `${state.total > 0 ? ratio : 15}%` }}
                                />
                              </div>
                            </div>
                          )}
                        </TableCell>
                      </TableRow>
                    )}
                  </Fragment>
                )
              })}
            </TableBody>
          </Table>
        </div>
      )}

      <p className="text-xs text-muted-foreground">{t.syncIncrementalHint}</p>

      <Dialog open={creating} onOpenChange={(open) => { setCreating(open); if (!open) clearCreateParam() }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t.newSyncer}</DialogTitle>
            <DialogDescription>{t.syncIncrementalHint}</DialogDescription>
          </DialogHeader>
          <form
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault()
              if (name.trim() && datasetId) create.mutate()
            }}
          >
            <FieldGroup className="gap-3.5">
              <Field>
                <FieldLabel>{t.syncerDataset}</FieldLabel>
                <Select value={datasetId} onValueChange={(value) => setDatasetId(value ?? "")}>
                  <SelectTrigger className="w-full">
                    <SelectValue placeholder={t.chooseDataset}>
                      {(value) => {
                        const selected = datasetMap.get(String(value ?? ""))
                        return selected ? `${selected.name} (${selected.id})` : t.chooseDataset
                      }}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {datasetList.map((dataset) => (
                      <SelectItem key={dataset.id} value={dataset.id}>
                        <span className="font-medium">{dataset.name}</span>
                        <span className="ml-1.5 font-mono text-xs text-muted-foreground">{dataset.id}</span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field>
                <FieldLabel htmlFor="syncer-name">{t.syncerName}</FieldLabel>
                <Input
                  id="syncer-name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder={t.syncerNamePlaceholder}
                  required
                />
                <FieldDescription className="text-xs">{t.syncDescription}</FieldDescription>
              </Field>
            </FieldGroup>
            <div className="flex justify-end gap-2 border-t pt-3">
              <Button type="button" variant="ghost" onClick={() => setCreating(false)}>{t.cancel}</Button>
              <Button type="submit" disabled={create.isPending || !datasetId || !name.trim()}>
                {create.isPending ? t.creating : t.create}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog open={removing !== null} onOpenChange={(open) => { if (!open) setRemoving(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t.removeTitle}</AlertDialogTitle>
            <AlertDialogDescription>{t.removeDescription}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t.cancel}</AlertDialogCancel>
            <AlertDialogAction onClick={() => { if (removing) remove.mutate(removing) }}>{t.remove}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

function phaseLabel(state: SyncProgress, t: Copy) {
  if (state.phase === "scanning") return state.total > 0 ? `${t.progressScanning} (${state.completed}/${state.total})` : t.progressScanning
  if (state.phase === "downloading") return `${t.progressDownloading} (${state.completed}/${state.total})`
  if (state.phase === "cleaning") return t.progressCleaning
  if (state.phase === "failed") return t.progressFailed
  return t.progressCompleted
}
