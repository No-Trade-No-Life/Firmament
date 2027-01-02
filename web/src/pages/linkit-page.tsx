import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { BellIcon, CheckCircle2Icon, SendIcon, WrenchIcon } from "lucide-react"
import { toast } from "sonner"

import { Alert, AlertDescription } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { CopyButton, ErrorBanner } from "../components/page-ui"
import { request, type AuthSdk } from "../lib/api"
import { formatTime, showError } from "../lib/format"
import type { Copy } from "../lib/i18n"
import type { LinkitStatus } from "../lib/types"

export function LinkitPage({ auth, locale, t }: { auth: AuthSdk; locale: string; t: Copy }) {
  const client = useQueryClient()
  const status = useQuery({
    queryKey: ["linkit"],
    queryFn: () => request<LinkitStatus>("/api/v1/linkit", auth),
    refetchInterval: 10_000,
  })
  const ensure = useMutation({
    mutationFn: () => request<LinkitStatus>("/api/v1/linkit", auth, { method: "POST" }),
    onSuccess: (value) => client.setQueryData(["linkit"], value),
    onError: (error) => showError(error, t),
  })
  const test = useMutation({
    mutationFn: () => request<{ sent: boolean }>("/api/v1/linkit/test", auth, { method: "POST" }),
    onSuccess: () => toast.success(t.linkitTestSent),
    onError: (error) => showError(error, t),
    onSettled: () => void client.invalidateQueries({ queryKey: ["linkit"] }),
  })

  if (status.isPending) {
    return (
      <div className="grid gap-4 lg:grid-cols-12">
        <Skeleton className="h-56 lg:col-span-7" />
        <Skeleton className="h-56 lg:col-span-5" />
      </div>
    )
  }
  if (status.isError || !status.data) {
    return <ErrorBanner error={status.error} t={t} onRetry={() => void status.refetch()} />
  }

  const busy = ensure.isPending || test.isPending
  const data = status.data

  return (
    <div className="grid gap-4 lg:grid-cols-12">
      <div className="flex flex-col gap-4 rounded-lg border bg-card p-5 lg:col-span-7">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="m-0 text-sm font-semibold">{t.linkitStatusTitle}</h2>
              <Badge variant={data.configured ? "secondary" : "outline"} className="gap-1 text-[11px]">
                {data.configured && <CheckCircle2Icon className="size-3" />}
                {data.configured ? t.linkitConnected : t.linkitIncomplete}
              </Badge>
            </div>
            <p className="mt-0.5 text-xs text-muted-foreground">{t.linkitStatusDescription}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {!data.configured && (
              <Button size="sm" variant="outline" disabled={busy} onClick={() => ensure.mutate()}>
                <WrenchIcon data-icon="inline-start" />
                {t.linkitRepair}
              </Button>
            )}
            <Button size="sm" disabled={busy || !data.configured} onClick={() => test.mutate()}>
              <SendIcon data-icon="inline-start" />
              {t.linkitTest}
            </Button>
          </div>
        </div>

        <dl className="grid gap-3 rounded-md border bg-muted/25 p-3.5 text-xs sm:grid-cols-2">
          <div>
            <dt className="text-muted-foreground">{t.linkitRecipient}</dt>
            <dd className="mt-0.5 font-mono text-sm text-foreground">
              {data.recipient_username ? `@${data.recipient_username}` : "—"}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{t.linkitBot}</dt>
            <dd className="mt-0.5 flex items-center gap-1">
              <span className="truncate font-mono text-xs text-foreground">{data.bot_id ?? "—"}</span>
              {data.bot_id && <CopyButton value={data.bot_id} t={t} className="size-5 shrink-0" />}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{t.linkitLastAttempt}</dt>
            <dd className="mt-0.5 font-mono text-xs text-foreground tabular-nums">
              {data.last_attempt_at ? formatTime(data.last_attempt_at, locale) : "—"}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{t.linkitLastSuccess}</dt>
            <dd className="mt-0.5 font-mono text-xs text-foreground tabular-nums">
              {data.last_success_at ? formatTime(data.last_success_at, locale) : "—"}
            </dd>
          </div>
        </dl>

        {data.last_attempt_at === null && (
          <p className="text-xs text-muted-foreground">{t.linkitEmpty}</p>
        )}

        {data.last_error && (
          <Alert variant="destructive">
            <AlertDescription className="text-xs">
              {t.linkitLastError}: {data.last_error}
            </AlertDescription>
          </Alert>
        )}
      </div>

      <div className="flex flex-col justify-between gap-4 rounded-lg border bg-card p-5 lg:col-span-5">
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <BellIcon className="size-4 text-muted-foreground" />
            <span>{t.linkitBoundaryTitle}</span>
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">{t.linkitDescription}</p>
          <p className="text-xs leading-relaxed text-muted-foreground">{t.linkitAutoHint}</p>
        </div>
        <div className="rounded-md border bg-muted/30 p-3 text-xs leading-relaxed text-muted-foreground">
          {t.linkitBoundary}
        </div>
      </div>
    </div>
  )
}
