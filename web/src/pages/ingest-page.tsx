import { useMemo, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { KeyRoundIcon, PlusIcon, SearchIcon, Trash2Icon } from "lucide-react"
import {
  createColumnHelper,
  createPaginatedRowModel,
  rowPaginationFeature,
  tableFeatures,
  useTable,
} from "@tanstack/react-table"
import { Link } from "react-router-dom"
import { toast } from "sonner"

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
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { CopyButton, ErrorBanner, MetricStrip, TableSkeleton } from "../components/page-ui"
import { Pager } from "../components/pager"
import { request, type AuthSdk } from "../lib/api"
import { formatTime, formatTimeAgo, showError } from "../lib/format"
import type { Copy } from "../lib/i18n"
import type { IngestEvent, WriteToken, WriteTokenCreated } from "../lib/types"

const auditFeatures = tableFeatures({
  rowPaginationFeature,
  paginatedRowModel: createPaginatedRowModel(),
})

const auditColumns = createColumnHelper<typeof auditFeatures, IngestEvent>()

function IngestEventsTable({ events, locale, t }: { events: IngestEvent[]; locale: string; t: Copy }) {
  const columns = useMemo(
    () =>
      auditColumns.columns([
        auditColumns.accessor("created_at", {
          header: () => t.ingestEventTime,
          cell: (info) => (
            <span className="text-xs text-muted-foreground tabular-nums" title={formatTime(info.getValue(), locale)}>
              {formatTime(info.getValue(), locale)}
            </span>
          ),
        }),
        auditColumns.accessor("token_name", {
          header: () => t.ingestEventPublisher,
          cell: (info) => <span className="font-medium">{info.getValue()}</span>,
        }),
        auditColumns.accessor("dataset_id", {
          header: () => t.ingestEventDataset,
          cell: (info) => (
            <Link to={`/datasets/${info.getValue()}`} className="font-mono text-xs underline-offset-4 hover:underline">
              {info.getValue()}
            </Link>
          ),
        }),
        auditColumns.accessor("upserted", {
          header: () => <div className="text-right">{t.ingestEventUpserts}</div>,
          cell: (info) => <div className="text-right font-mono text-xs tabular-nums">{info.getValue().toLocaleString()}</div>,
        }),
        auditColumns.accessor("deleted", {
          header: () => <div className="text-right">{t.ingestEventDeletes}</div>,
          cell: (info) => (
            <div className="text-right font-mono text-xs text-muted-foreground tabular-nums">
              {info.getValue().toLocaleString()}
            </div>
          ),
        }),
      ]),
    [t, locale],
  )

  const table = useTable({
    features: auditFeatures,
    columns,
    data: events,
    initialState: { pagination: { pageIndex: 0, pageSize: 15 } },
  })

  if (events.length === 0) {
    return (
      <Empty className="border bg-card py-8">
        <EmptyHeader>
          <EmptyTitle>{t.noIngestEvents}</EmptyTitle>
        </EmptyHeader>
      </Empty>
    )
  }

  return (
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
      <Pager table={table} total={events.length} unit={t.records} />
    </div>
  )
}

export function IngestPage({ auth, locale, t }: { auth: AuthSdk; locale: string; t: Copy }) {
  const queryClient = useQueryClient()
  const tokens = useQuery({ queryKey: ["write-tokens"], queryFn: () => request<WriteToken[]>("/api/v1/write-tokens", auth) })
  const events = useQuery({ queryKey: ["ingest-events"], queryFn: () => request<IngestEvent[]>("/api/v1/ingest-events", auth) })

  const [creating, setCreating] = useState(false)
  const [name, setName] = useState("")
  const [auditSearch, setAuditSearch] = useState("")
  const [created, setCreated] = useState<WriteTokenCreated | null>(null)
  const [revoking, setRevoking] = useState<WriteToken | null>(null)

  const tokenList = useMemo(() => tokens.data ?? [], [tokens.data])
  const eventList = useMemo(() => events.data ?? [], [events.data])

  const totals = useMemo(
    () =>
      eventList.reduce(
        (acc, event) => ({ upserted: acc.upserted + event.upserted, deleted: acc.deleted + event.deleted }),
        { upserted: 0, deleted: 0 },
      ),
    [eventList],
  )

  const filteredEvents = useMemo(() => {
    const keyword = auditSearch.trim().toLowerCase()
    if (!keyword) return eventList
    return eventList.filter(
      (event) =>
        event.token_name.toLowerCase().includes(keyword) || event.dataset_id.toLowerCase().includes(keyword),
    )
  }, [eventList, auditSearch])

  const create = useMutation({
    mutationFn: () =>
      request<WriteTokenCreated>("/api/v1/write-tokens", auth, {
        method: "POST",
        body: JSON.stringify({ name: name.trim() }),
      }),
    onSuccess: (token) => {
      setCreating(false)
      setName("")
      setCreated(token)
      toast.success(t.tokenCreated)
      void queryClient.invalidateQueries({ queryKey: ["write-tokens"] })
    },
    onError: (error) => showError(error, t),
  })

  const revoke = useMutation({
    mutationFn: (token: WriteToken) => request<void>(`/api/v1/write-tokens/${token.id}`, auth, { method: "DELETE" }),
    onSuccess: () => {
      setRevoking(null)
      toast.success(t.tokenRevoked)
      void queryClient.invalidateQueries({ queryKey: ["write-tokens"] })
    },
    onError: (error) => showError(error, t),
  })

  return (
    <div className="flex flex-col gap-5">
      <MetricStrip
        items={[
          { label: t.statActiveTokens, value: tokens.isPending ? <Skeleton className="h-6 w-10" /> : tokenList.length.toLocaleString() },
          { label: t.statRecentWrites, value: events.isPending ? <Skeleton className="h-6 w-12" /> : eventList.length.toLocaleString() },
          { label: t.statTotalUpserted, value: events.isPending ? <Skeleton className="h-6 w-20" /> : totals.upserted.toLocaleString() },
          { label: t.statTotalDeleted, value: events.isPending ? <Skeleton className="h-6 w-16" /> : totals.deleted.toLocaleString() },
        ]}
      />

      <section className="flex flex-col gap-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="m-0 text-sm font-semibold">{t.writeTokens}</h2>
            <p className="text-xs text-muted-foreground">{t.writeTokensDescription}</p>
          </div>
          <Button size="sm" onClick={() => setCreating(true)}>
            <PlusIcon data-icon="inline-start" />
            {t.newWriteToken}
          </Button>
        </div>

        {tokens.isPending ? (
          <TableSkeleton rows={3} columns={4} />
        ) : tokens.isError ? (
          <ErrorBanner error={tokens.error} t={t} onRetry={() => void tokens.refetch()} />
        ) : tokenList.length === 0 ? (
          <Empty className="border bg-card py-8">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <KeyRoundIcon />
              </EmptyMedia>
              <EmptyTitle>{t.noWriteTokens}</EmptyTitle>
              <EmptyDescription>{t.noWriteTokensHint}</EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button size="sm" onClick={() => setCreating(true)}>
                <PlusIcon data-icon="inline-start" />
                {t.newWriteToken}
              </Button>
            </EmptyContent>
          </Empty>
        ) : (
          <div className="overflow-hidden rounded-lg border bg-card">
            <Table>
              <TableHeader className="bg-muted/40">
                <TableRow className="hover:bg-transparent">
                  <TableHead className="h-9 px-3 text-xs">{t.writeTokenName}</TableHead>
                  <TableHead className="h-9 px-3 text-xs">{t.writeTokenCreated}</TableHead>
                  <TableHead className="h-9 px-3 text-xs">{t.writeTokenLastUsed}</TableHead>
                  <TableHead className="h-9 w-12 px-3 text-right" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {tokenList.map((token) => (
                  <TableRow key={token.id}>
                    <TableCell className="px-3 py-2 font-medium">{token.name}</TableCell>
                    <TableCell className="px-3 py-2 text-xs text-muted-foreground tabular-nums">
                      {formatTime(token.created_at, locale)}
                    </TableCell>
                    <TableCell className="px-3 py-2 text-xs text-muted-foreground tabular-nums">
                      {token.last_used_at ? (
                        <span title={formatTime(token.last_used_at, locale)}>{formatTimeAgo(token.last_used_at, locale)}</span>
                      ) : (
                        t.writeTokenNeverUsed
                      )}
                    </TableCell>
                    <TableCell className="px-3 py-2 text-right">
                      <Button size="icon-xs" variant="ghost" aria-label={t.revoke} title={t.revoke} onClick={() => setRevoking(token)}>
                        <Trash2Icon />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </section>

      <section className="flex flex-col gap-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="m-0 text-sm font-semibold">{t.ingestEvents}</h2>
            <p className="text-xs text-muted-foreground">{t.ingestEventsDescription}</p>
          </div>
          <div className="relative w-full sm:w-64">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={auditSearch}
              onChange={(event) => setAuditSearch(event.target.value)}
              placeholder={t.ingestSearchPlaceholder}
              className="h-8 pl-8 text-xs"
            />
          </div>
        </div>

        {events.isPending ? (
          <TableSkeleton rows={6} columns={5} />
        ) : events.isError ? (
          <ErrorBanner error={events.error} t={t} onRetry={() => void events.refetch()} />
        ) : (
          <IngestEventsTable events={filteredEvents} locale={locale} t={t} />
        )}
      </section>

      <Dialog open={creating} onOpenChange={setCreating}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t.newWriteToken}</DialogTitle>
            <DialogDescription>{t.writeTokensDescription}</DialogDescription>
          </DialogHeader>
          <form
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault()
              if (name.trim()) create.mutate()
            }}
          >
            <Field>
              <FieldLabel htmlFor="token-name">{t.writeTokenName}</FieldLabel>
              <Input
                id="token-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder={t.writeTokenNamePlaceholder}
                autoFocus
                required
              />
            </Field>
            <div className="flex justify-end gap-2 border-t pt-3">
              <Button type="button" variant="ghost" onClick={() => setCreating(false)}>{t.cancel}</Button>
              <Button type="submit" disabled={create.isPending || !name.trim()}>
                {create.isPending ? t.creating : t.create}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={created !== null} onOpenChange={(open) => { if (!open) setCreated(null) }}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t.writeTokenSecretTitle}</DialogTitle>
            <DialogDescription>{t.writeTokenSecretHint}</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-3">
            <div className="flex items-center gap-2">
              <code className="flex-1 overflow-x-auto rounded-md border bg-muted/60 px-3 py-2 font-mono text-xs select-all">
                {created?.secret ?? ""}
              </code>
              <CopyButton value={created?.secret ?? ""} t={t} size="sm" variant="outline" />
            </div>
            <div className="flex items-center justify-between gap-2 border-t pt-3">
              <CopyButton
                value={`export FIRMA_WRITE_TOKEN="${created?.secret ?? ""}"`}
                t={t}
                label={t.writeTokenCopyEnv}
                size="xs"
                variant="ghost"
              />
              <Button type="button" size="sm" onClick={() => setCreated(null)}>{t.close}</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <AlertDialog open={revoking !== null} onOpenChange={(open) => { if (!open) setRevoking(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t.revokeTitle}</AlertDialogTitle>
            <AlertDialogDescription>{t.revokeDescription}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t.cancel}</AlertDialogCancel>
            <AlertDialogAction onClick={() => { if (revoking) revoke.mutate(revoking) }}>{t.revoke}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
