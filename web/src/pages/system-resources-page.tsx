import { useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { CpuIcon, DatabaseIcon, HardDriveIcon, MemoryStickIcon } from "lucide-react"
import { toast } from "sonner"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { ErrorBanner } from "../components/page-ui"
import { request, type AuthSdk } from "../lib/api"
import { formatBytes, formatTime, showError } from "../lib/format"
import type { Copy } from "../lib/i18n"
import type { ColdSettings, SystemResources } from "../lib/types"

function Meter({ value, total }: { value: number; total: number }) {
  const ratio = total <= 0 ? 0 : Math.min(100, Math.max(0, (value / total) * 100))
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
      <div className="h-full rounded-full bg-primary transition-all duration-300" style={{ width: `${ratio}%` }} />
    </div>
  )
}

function MetricRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-2 text-xs">
      <span className="text-muted-foreground">{label}</span>
      <span className="font-mono tabular-nums">{value}</span>
    </div>
  )
}

export function SystemResourcesPage({ auth, locale, t }: { auth: AuthSdk; locale: string; t: Copy }) {
  const resources = useQuery({
    queryKey: ["system-resources"],
    queryFn: () => request<SystemResources>("/api/v1/system/resources", auth),
    refetchInterval: 5000,
  })
  const coldSettings = useQuery({
    queryKey: ["cold-settings"],
    queryFn: () => request<ColdSettings>("/api/v1/cold", auth),
  })

  return (
    <div className="flex flex-col gap-5">
      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground">{t.resourcesDescription}</p>
          {resources.data && (
            <span className="font-mono text-xs text-muted-foreground tabular-nums">
              {t.updated} {formatTime(resources.data.sampled_at, locale)}
            </span>
          )}
        </div>

        {resources.isPending ? (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {Array.from({ length: 4 }, (_, index) => (
              <Skeleton key={index} className="h-36 rounded-lg" />
            ))}
          </div>
        ) : resources.isError || !resources.data ? (
          <ErrorBanner error={resources.error} t={t} onRetry={() => void resources.refetch()} />
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <div className="flex flex-col gap-2.5 rounded-lg border bg-card p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                  <CpuIcon className="size-3.5" />
                  {t.cpu}
                </span>
                <span className="font-mono text-base font-semibold tabular-nums">
                  {resources.data.cpu.usage_percent.toFixed(1)}%
                </span>
              </div>
              <Meter value={resources.data.cpu.usage_percent} total={100} />
              <div className="mt-auto flex flex-col gap-1 pt-1">
                <MetricRow label={t.cpuCores} value={String(resources.data.cpu.logical_cpus)} />
                <MetricRow label={t.load1m} value={resources.data.cpu.load_1m.toFixed(2)} />
              </div>
            </div>

            <div className="flex flex-col gap-2.5 rounded-lg border bg-card p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                  <MemoryStickIcon className="size-3.5" />
                  {t.memory}
                </span>
                <span className="font-mono text-base font-semibold tabular-nums">
                  {resources.data.memory.total_bytes > 0
                    ? `${Math.round((resources.data.memory.used_bytes / resources.data.memory.total_bytes) * 100)}%`
                    : "—"}
                </span>
              </div>
              <Meter value={resources.data.memory.used_bytes} total={resources.data.memory.total_bytes} />
              <div className="mt-auto flex flex-col gap-1 pt-1">
                <MetricRow label={t.memoryUsed} value={`${formatBytes(resources.data.memory.used_bytes)} / ${formatBytes(resources.data.memory.total_bytes)}`} />
                <MetricRow label={t.memoryAvailable} value={formatBytes(resources.data.memory.available_bytes)} />
              </div>
            </div>

            {resources.data.disk && (
              <div className="flex flex-col gap-2.5 rounded-lg border bg-card p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                    <HardDriveIcon className="size-3.5" />
                    {t.disk}
                  </span>
                  <span className="font-mono text-base font-semibold tabular-nums">
                    {resources.data.disk.total_bytes > 0
                      ? `${Math.round((resources.data.disk.used_bytes / resources.data.disk.total_bytes) * 100)}%`
                      : "—"}
                  </span>
                </div>
                <Meter value={resources.data.disk.used_bytes} total={resources.data.disk.total_bytes} />
                <div className="mt-auto flex flex-col gap-1 pt-1">
                  <MetricRow label={t.mountPoint} value={resources.data.disk.mount_point} />
                  <MetricRow label={t.diskUsed} value={`${formatBytes(resources.data.disk.used_bytes)} / ${formatBytes(resources.data.disk.total_bytes)}`} />
                  <MetricRow label={t.diskAvailable} value={formatBytes(resources.data.disk.available_bytes)} />
                </div>
              </div>
            )}

            <div className="flex flex-col gap-2.5 rounded-lg border bg-card p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                  <DatabaseIcon className="size-3.5" />
                  {t.sqlite}
                </span>
                <span className="font-mono text-base font-semibold tabular-nums">
                  {formatBytes(resources.data.sqlite.total_bytes)}
                </span>
              </div>
              <Meter value={resources.data.sqlite.main_bytes} total={Math.max(resources.data.sqlite.total_bytes, 1)} />
              <div className="mt-auto flex flex-col gap-1 pt-1">
                <MetricRow label={t.sqliteMain} value={formatBytes(resources.data.sqlite.main_bytes)} />
                <MetricRow label={t.sqliteWal} value={formatBytes(resources.data.sqlite.wal_bytes)} />
                <MetricRow label={t.sqliteShm} value={formatBytes(resources.data.sqlite.shm_bytes)} />
              </div>
            </div>
          </div>
        )}
      </section>

      <section className="flex flex-col gap-3">
        {coldSettings.isPending ? (
          <Skeleton className="h-56 rounded-lg" />
        ) : coldSettings.isError ? (
          <ErrorBanner error={coldSettings.error} t={t} onRetry={() => void coldSettings.refetch()} />
        ) : coldSettings.data ? (
          <ColdStorageForm
            key={`${coldSettings.data.bucket}:${coldSettings.data.region}:${coldSettings.data.endpoint ?? ""}:${coldSettings.data.access_key_id ?? ""}:${coldSettings.data.has_secret}`}
            initial={coldSettings.data}
            auth={auth}
            t={t}
          />
        ) : null}
      </section>
    </div>
  )
}

function ColdStorageForm({ initial, auth, t }: { initial: ColdSettings; auth: AuthSdk; t: Copy }) {
  const queryClient = useQueryClient()
  const [bucket, setBucket] = useState(initial.bucket)
  const [region, setRegion] = useState(initial.region)
  const [endpoint, setEndpoint] = useState(initial.endpoint ?? "")
  const [accessKeyId, setAccessKeyId] = useState(initial.access_key_id ?? "")
  const [secretAccessKey, setSecretAccessKey] = useState("")

  const dirty =
    bucket !== initial.bucket ||
    region !== initial.region ||
    endpoint !== (initial.endpoint ?? "") ||
    accessKeyId !== (initial.access_key_id ?? "") ||
    secretAccessKey !== ""

  const reset = () => {
    setBucket(initial.bucket)
    setRegion(initial.region)
    setEndpoint(initial.endpoint ?? "")
    setAccessKeyId(initial.access_key_id ?? "")
    setSecretAccessKey("")
  }

  const save = useMutation({
    mutationFn: () =>
      request<ColdSettings>("/api/v1/cold", auth, {
        method: "PUT",
        body: JSON.stringify({
          bucket: bucket.trim(),
          region: region.trim(),
          endpoint: endpoint.trim(),
          access_key_id: accessKeyId.trim(),
          secret_access_key: secretAccessKey,
        }),
      }),
    onSuccess: () => {
      setSecretAccessKey("")
      toast.success(t.coldSaved)
      void queryClient.invalidateQueries({ queryKey: ["cold-settings"] })
    },
    onError: (error) => showError(error, t),
  })

  return (
    <form
      className="flex flex-col gap-4 rounded-lg border bg-card p-5"
      onSubmit={(event) => {
        event.preventDefault()
        if (bucket.trim() && region.trim()) save.mutate()
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="m-0 text-sm font-semibold">{t.coldStorage}</h2>
            {dirty && <Badge variant="secondary" className="text-[11px]">{t.unsavedChanges}</Badge>}
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">{t.coldStorageDescription}</p>
        </div>
        <div className="flex items-center gap-2">
          {dirty && (
            <Button type="button" size="sm" variant="ghost" onClick={reset}>
              {t.reset}
            </Button>
          )}
          <Button type="submit" size="sm" disabled={save.isPending || !bucket.trim() || !region.trim() || !dirty}>
            {save.isPending ? t.saving : t.save}
          </Button>
        </div>
      </div>

      <FieldGroup className="gap-3.5">
        <div className="grid gap-3.5 sm:grid-cols-3">
          <Field>
            <FieldLabel htmlFor="cold-bucket">{t.coldBucket}</FieldLabel>
            <Input id="cold-bucket" className="font-mono text-xs" value={bucket} onChange={(event) => setBucket(event.target.value)} />
          </Field>
          <Field>
            <FieldLabel htmlFor="cold-region">{t.coldRegion}</FieldLabel>
            <Input id="cold-region" className="font-mono text-xs" value={region} onChange={(event) => setRegion(event.target.value)} />
          </Field>
          <Field>
            <FieldLabel htmlFor="cold-endpoint">{t.coldEndpoint}</FieldLabel>
            <Input
              id="cold-endpoint"
              className="font-mono text-xs"
              value={endpoint}
              placeholder="https://<account>.r2.cloudflarestorage.com"
              onChange={(event) => setEndpoint(event.target.value)}
            />
          </Field>
        </div>
        <div className="grid gap-3.5 sm:grid-cols-2">
          <Field>
            <FieldLabel htmlFor="cold-access-key">{t.coldAccessKey}</FieldLabel>
            <Input id="cold-access-key" className="font-mono text-xs" value={accessKeyId} onChange={(event) => setAccessKeyId(event.target.value)} />
          </Field>
          <Field>
            <FieldLabel htmlFor="cold-secret-key">{t.coldSecretKey}</FieldLabel>
            <Input
              id="cold-secret-key"
              type="password"
              className="font-mono text-xs"
              value={secretAccessKey}
              placeholder={initial.has_secret ? t.coldSecretStored : ""}
              onChange={(event) => setSecretAccessKey(event.target.value)}
            />
          </Field>
        </div>
      </FieldGroup>
    </form>
  )
}
