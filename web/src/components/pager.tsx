import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react"

import { Button } from "@/components/ui/button"

// Structural shape of the pagination slice: any table registered with
// `rowPaginationFeature` satisfies it, so the pager stays free of generics.
export type PagedTable = {
  state: { pagination: { pageIndex: number; pageSize: number } }
  getPageCount(): number
  getCanPreviousPage(): boolean
  getCanNextPage(): boolean
  previousPage(): void
  nextPage(): void
}

export function Pager({ table, total, unit }: { table: PagedTable; total: number; unit: string }) {
  const { pageIndex, pageSize } = table.state.pagination
  const page = pageIndex + 1
  const count = Math.max(table.getPageCount(), 1)
  const start = total === 0 ? 0 : pageIndex * pageSize + 1
  const end = Math.min(total, (pageIndex + 1) * pageSize)

  return (
    <div className="flex items-center justify-between gap-3 border-t px-4 py-2 text-xs text-muted-foreground tabular-nums">
      <span>
        {total === 0 ? `0 ${unit}` : `${start}–${end} / ${total.toLocaleString()} ${unit}`}
      </span>
      <div className="flex items-center gap-1">
        <span className="px-1.5">{page} / {count}</span>
        <Button
          type="button"
          size="icon-xs"
          variant="outline"
          aria-label="previous"
          disabled={!table.getCanPreviousPage()}
          onClick={() => table.previousPage()}
        >
          <ChevronLeftIcon />
        </Button>
        <Button
          type="button"
          size="icon-xs"
          variant="outline"
          aria-label="next"
          disabled={!table.getCanNextPage()}
          onClick={() => table.nextPage()}
        >
          <ChevronRightIcon />
        </Button>
      </div>
    </div>
  )
}
