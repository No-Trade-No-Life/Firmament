import { toast } from "sonner"

import { errorMessage } from "./api"
import type { Copy } from "./i18n"

export function formatTime(timestamp?: number | null, locale?: string) {
  return timestamp
    ? `${new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "medium", timeZone: "UTC" }).format(new Date(timestamp * 1000))} UTC`
    : "—"
}

export function formatIsoShort(instant?: string | null) {
  if (!instant) return "—"
  const date = new Date(instant)
  if (Number.isNaN(date.getTime())) return instant
  return date.toISOString().slice(0, 16).replace("T", " ")
}

export function formatTimeAgo(timestamp?: number | null, locale?: string) {
  if (!timestamp) return "—"
  const relativeSeconds = timestamp - Date.now() / 1000
  const [unit, seconds] = ([
    ["year", 31_557_600],
    ["month", 2_629_800],
    ["week", 604_800],
    ["day", 86_400],
    ["hour", 3600],
    ["minute", 60],
    ["second", 1],
  ] as const).find(([, duration]) => Math.abs(relativeSeconds) >= duration) ?? ["second", 1]
  return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(Math.round(relativeSeconds / seconds), unit)
}

export function formatDuration(startedAt: number, finishedAt?: number | null) {
  if (!finishedAt) return "—"
  const seconds = Math.max(0, finishedAt - startedAt)
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  const remainder = seconds % 60
  if (minutes < 60) return remainder > 0 ? `${minutes}m ${remainder}s` : `${minutes}m`
  const hours = Math.floor(minutes / 60)
  const remMinutes = minutes % 60
  return remMinutes > 0 ? `${hours}h ${remMinutes}m` : `${hours}h`
}

export function formatBytes(bytes: number) {
  const units = ["B", "KB", "MB", "GB", "TB"]
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value >= 10 || unit === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`
}

export function showError(error: unknown, t: Copy) {
  toast.error(errorMessage(error, t))
}

export function formatRange(from?: string | null, to?: string | null) {
  if (!from && !to) return "—"
  return `${formatIsoShort(from)} → ${formatIsoShort(to)} UTC`
}

export async function copyToClipboard(text: string, t: Copy) {
  try {
    await navigator.clipboard.writeText(text)
    toast.success(t.copied)
    return true
  } catch (error) {
    showError(error, t)
    return false
  }
}
