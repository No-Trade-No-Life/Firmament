import { useState, type ReactNode } from "react"
import { AlertCircleIcon, ArrowDownIcon, ArrowUpDownIcon, ArrowUpIcon, CheckIcon, CopyIcon, RefreshCwIcon } from "lucide-react"
import { cn } from "cn"

import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { errorMessage } from "../lib/api"
import { copyToClipboard } from "../lib/format"
import type { Copy } from "../lib/i18n"

export type MetricItem = {
  label: string
  value: ReactNode
  sub?: ReactNode
  emphasis?: boolean
}

export function MetricStrip({ items, className }: { items: MetricItem[]; className?: string }) {
  return (
    <div
      className={cn(
        "grid gap-px overflow-hidden rounded-lg border bg-border",
        items.length <= 2 && "sm:grid-cols-2",
        items.length === 3 && "sm:grid-cols-3",
        items.length === 4 && "grid-cols-2 sm:grid-cols-4",
        items.length === 5 && "grid-cols-2 lg:grid-cols-5",
        items.length >= 6 && "grid-cols-2 md:grid-cols-3 xl:grid-cols-6",
        className,
      )}
    >
      {items.map((item, index) => (
        <div
          key={item.label}
          className={cn(
            "flex min-w-0 flex-col gap-0.5 bg-card px-4 py-3",
            items.length === 5 && index === 4 && "col-span-2 lg:col-span-1",
          )}
        >
          <span className="truncate text-xs text-muted-foreground">{item.label}</span>
          <div className={cn("truncate text-lg font-semibold tracking-tight tabular-nums", item.emphasis && "text-foreground")}>
            {item.value}
          </div>
          {item.sub && <div className="truncate text-xs text-muted-foreground tabular-nums">{item.sub}</div>}
        </div>
      ))}
    </div>
  )
}

export function PageToolbar({
  title,
  meta,
  actions,
  className,
}: {
  title?: ReactNode
  meta?: ReactNode
  actions?: ReactNode
  className?: string
}) {
  return (
    <div className={cn("flex flex-wrap items-center justify-between gap-3", className)}>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
        {title}
        {meta}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </div>
  )
}

export function CopyButton({
  value,
  t,
  label,
  size = "icon-xs",
  variant = "ghost",
  className,
}: {
  value: string
  t: Copy
  label?: string
  size?: "xs" | "sm" | "icon-xs" | "icon-sm"
  variant?: "ghost" | "outline"
  className?: string
}) {
  const [done, setDone] = useState(false)
  const isIcon = size === "icon-xs" || size === "icon-sm"
  const handleCopy = async (event: React.MouseEvent) => {
    event.stopPropagation()
    event.preventDefault()
    if (await copyToClipboard(value, t)) {
      setDone(true)
      window.setTimeout(() => setDone(false), 1500)
    }
  }
  return (
    <Button
      type="button"
      size={size}
      variant={variant}
      aria-label={label ?? t.copy}
      title={label ?? t.copy}
      className={className}
      onClick={(event) => void handleCopy(event)}
    >
      {done ? <CheckIcon data-icon={isIcon ? undefined : "inline-start"} /> : <CopyIcon data-icon={isIcon ? undefined : "inline-start"} />}
      {!isIcon && (done ? t.copied : (label ?? t.copy))}
    </Button>
  )
}

export function ErrorBanner({ error, t, onRetry }: { error: unknown; t: Copy; onRetry?: () => void }) {
  return (
    <Alert variant="destructive">
      <AlertCircleIcon />
      <AlertTitle>{t.error}</AlertTitle>
      <AlertDescription>{errorMessage(error, t)}</AlertDescription>
      {onRetry && (
        <AlertAction>
          <Button type="button" size="xs" variant="outline" onClick={onRetry}>
            <RefreshCwIcon data-icon="inline-start" />
            {t.retry}
          </Button>
        </AlertAction>
      )}
    </Alert>
  )
}

export function TableSkeleton({ rows = 5, columns = 5 }: { rows?: number; columns?: number }) {
  return (
    <div className="overflow-hidden rounded-lg border bg-card">
      <div className="grid gap-3 border-b bg-muted/40 px-4 py-2.5" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
        {Array.from({ length: columns }, (_, index) => (
          <Skeleton key={index} className="h-3.5 w-20" />
        ))}
      </div>
      <div className="divide-y divide-border">
        {Array.from({ length: rows }, (_, rowIndex) => (
          <div key={rowIndex} className="grid gap-3 px-4 py-3" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
            {Array.from({ length: columns }, (_, colIndex) => (
              <Skeleton key={colIndex} className={cn("h-4", colIndex === 0 ? "w-3/4" : "w-1/2")} />
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}

export function SortHeader({
  label,
  sorted,
  onToggle,
  align = "left",
}: {
  label: string
  sorted: false | "asc" | "desc"
  onToggle?: (event: unknown) => void
  align?: "left" | "right"
}) {
  return (
    <div className={cn("flex w-full", align === "right" ? "justify-end" : "justify-start")}>
      <button
        type="button"
        onClick={(event) => onToggle?.(event)}
        className={cn(
          "inline-flex items-center gap-1 font-medium text-muted-foreground transition-colors hover:text-foreground",
          align === "right" && "flex-row-reverse",
          sorted && "text-foreground",
        )}
      >
        <span>{label}</span>
        {sorted === "asc" ? (
          <ArrowUpIcon className="size-3.5" />
        ) : sorted === "desc" ? (
          <ArrowDownIcon className="size-3.5" />
        ) : (
          <ArrowUpDownIcon className="size-3 opacity-40" />
        )}
      </button>
    </div>
  )
}
