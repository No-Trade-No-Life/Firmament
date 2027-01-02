import { CheckIcon, ClockIcon, KeyRoundIcon, MinusIcon, PlusIcon, Trash2Icon } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { FieldDescription, FieldError } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { columnTypeLabel, type Copy } from "../lib/i18n"
import {
  blankColumn,
  COLUMN_TYPES,
  eventLogColumns,
  marketBarColumns,
  schemaProblem,
  starterColumns,
  type ColumnDraft,
} from "../lib/schema"
import type { ColumnType, TableView } from "../lib/types"

function Mark({ on = false }: { on?: boolean }) {
  return on
    ? <CheckIcon className="mx-auto size-3.5 text-foreground" />
    : <MinusIcon className="mx-auto size-3.5 text-muted-foreground/40" />
}

export function SchemaEditor({ columns, onChange, t }: { columns: ColumnDraft[]; onChange: (columns: ColumnDraft[]) => void; t: Copy }) {
  const replace = (index: number, patch: Partial<ColumnDraft>) =>
    onChange(columns.map((column, at) => (at === index ? { ...column, ...patch } : column)))

  const toggleTime = (index: number, on: boolean) =>
    onChange(columns.map((column, at) => ({
      ...column,
      timeColumn: at === index ? on : false,
      primaryKey: at === index && on ? true : column.primaryKey,
      nullable: at === index && on ? false : column.nullable,
    })))

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-muted-foreground">{t.schemaPresets}:</span>
          <Button type="button" size="xs" variant="outline" onClick={() => onChange(starterColumns())}>{t.presetMinimal}</Button>
          <Button type="button" size="xs" variant="outline" onClick={() => onChange(marketBarColumns())}>{t.presetMarketBars}</Button>
          <Button type="button" size="xs" variant="outline" onClick={() => onChange(eventLogColumns())}>{t.presetEvents}</Button>
        </div>
        <Button type="button" size="xs" variant="outline" onClick={() => onChange([...columns, blankColumn()])}>
          <PlusIcon data-icon="inline-start" />
          {t.addColumn}
        </Button>
      </div>

      <div className="max-h-72 overflow-y-auto rounded-lg border">
        <Table className="table-fixed">
          <TableHeader className="sticky top-0 z-10 bg-muted/95 backdrop-blur-xs">
            <TableRow className="hover:bg-transparent">
              <TableHead className="h-8 px-2 text-xs">{t.columnName}</TableHead>
              <TableHead className="h-8 w-32 px-2 text-xs">{t.columnType}</TableHead>
              <TableHead className="h-8 w-20 px-2 text-center text-xs">{t.primaryKey}</TableHead>
              <TableHead className="h-8 w-20 px-2 text-center text-xs">{t.timeColumn}</TableHead>
              <TableHead className="h-8 w-18 px-2 text-center text-xs">{t.nullable}</TableHead>
              <TableHead className="h-8 w-9 px-1" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {columns.map((column, index) => (
              <TableRow key={index}>
                <TableCell className="p-1.5">
                  <Input
                    className="h-7 w-full font-mono text-xs"
                    spellCheck={false}
                    placeholder="column_name"
                    aria-label={t.columnName}
                    value={column.name}
                    onChange={(event) => replace(index, { name: event.target.value })}
                  />
                </TableCell>
                <TableCell className="p-1.5">
                  <Select
                    value={column.type}
                    onValueChange={(value) => replace(index, { type: value as ColumnType, ...(value === "timestamp" ? {} : { timeColumn: false }) })}
                  >
                    <SelectTrigger size="sm" className="w-full text-xs" aria-label={t.columnType}>
                      <SelectValue>{(value) => columnTypeLabel(value as ColumnType, t)}</SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {COLUMN_TYPES.map((type) => (
                        <SelectItem key={type} value={type}>{columnTypeLabel(type, t)}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </TableCell>
                <TableCell className="p-1.5 text-center">
                  {column.timeColumn
                    ? <Mark on />
                    : <Switch size="sm" aria-label={t.primaryKey} checked={column.primaryKey} onCheckedChange={(checked) => replace(index, { primaryKey: checked })} />}
                </TableCell>
                <TableCell className="p-1.5 text-center">
                  <Switch
                    size="sm"
                    aria-label={t.timeColumn}
                    checked={column.timeColumn}
                    disabled={column.type !== "timestamp"}
                    onCheckedChange={(checked) => toggleTime(index, checked)}
                  />
                </TableCell>
                <TableCell className="p-1.5 text-center">
                  {column.timeColumn
                    ? <Mark />
                    : <Switch size="sm" aria-label={t.nullable} checked={column.nullable} onCheckedChange={(checked) => replace(index, { nullable: checked })} />}
                </TableCell>
                <TableCell className="p-1 text-center">
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    aria-label={t.removeColumn}
                    onClick={() => onChange(columns.filter((_, at) => at !== index))}
                  >
                    <Trash2Icon />
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <FieldDescription className="text-xs">{t.schemaEditorHint}</FieldDescription>
      <FieldError>{schemaProblem(columns, t)}</FieldError>
    </div>
  )
}

export function SchemaSummary({ table, t }: { table: TableView; t: Copy }) {
  return (
    <div className="overflow-hidden rounded-lg border bg-card">
      <Table>
        <TableHeader className="bg-muted/40">
          <TableRow className="hover:bg-transparent">
            <TableHead className="h-9 px-3 text-xs">{t.columnName}</TableHead>
            <TableHead className="h-9 w-36 px-3 text-xs">{t.columnType}</TableHead>
            <TableHead className="h-9 px-3 text-xs">{t.columnConstraints}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {table.columns.map((column) => {
            const isPk = table.primary_key.includes(column.name)
            const isTime = table.time_column === column.name
            return (
              <TableRow key={column.name}>
                <TableCell className="px-3 py-2 font-mono text-xs font-medium">{column.name}</TableCell>
                <TableCell className="px-3 py-2">
                  <Badge variant="secondary" className="font-mono text-[11px] font-normal">
                    {columnTypeLabel(column.type, t)}
                  </Badge>
                </TableCell>
                <TableCell className="px-3 py-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {isPk && (
                      <Badge variant="outline" className="gap-1 text-[11px]">
                        <KeyRoundIcon />
                        {t.primaryKey}
                      </Badge>
                    )}
                    {isTime && (
                      <Badge variant="default" className="gap-1 text-[11px]">
                        <ClockIcon />
                        {t.timeColumn}
                      </Badge>
                    )}
                    {column.nullable ? (
                      <span className="text-xs text-muted-foreground">{t.nullable}</span>
                    ) : (
                      !isPk && !isTime && <span className="text-xs text-muted-foreground">{t.notNull}</span>
                    )}
                  </div>
                </TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </div>
  )
}
