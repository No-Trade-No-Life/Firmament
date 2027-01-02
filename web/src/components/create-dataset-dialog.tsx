import { useState } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { request, type AuthSdk } from "../lib/api"
import { showError } from "../lib/format"
import { cadenceLabel, granularityLabel, type Copy } from "../lib/i18n"
import { buildTableSpec, datasetIdProblem, schemaProblem, starterColumns, type ColumnDraft } from "../lib/schema"
import type { CoolingCadence, DatasetView, Granularity } from "../lib/types"
import { SchemaEditor } from "./schema-editor"

export function CreateDatasetDialog({
  open,
  onOpenChange,
  auth,
  t,
  onCreated,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  auth: AuthSdk
  t: Copy
  onCreated?: (dataset: DatasetView) => void
}) {
  const queryClient = useQueryClient()
  const [id, setId] = useState("")
  const [name, setName] = useState("")
  const [description, setDescription] = useState("")
  const [cadence, setCadence] = useState<CoolingCadence>("daily")
  const [granularity, setGranularity] = useState<Granularity>("day")
  const [columns, setColumns] = useState<ColumnDraft[]>(starterColumns)

  const idError = datasetIdProblem(id, t)
  const schemaError = schemaProblem(columns, t)
  const canSubmit = id.trim() !== "" && name.trim() !== "" && idError === null && schemaError === null

  const create = useMutation({
    mutationFn: () =>
      request<DatasetView>("/api/v1/datasets", auth, {
        method: "POST",
        body: JSON.stringify({
          id: id.trim().toLowerCase(),
          name: name.trim(),
          description: description.trim(),
          cadence,
          table: buildTableSpec(columns, granularity),
        }),
      }),
    onSuccess: (dataset) => {
      onOpenChange(false)
      setId("")
      setName("")
      setDescription("")
      setCadence("daily")
      setGranularity("day")
      setColumns(starterColumns())
      toast.success(t.datasetCreated)
      void queryClient.invalidateQueries({ queryKey: ["datasets"] })
      onCreated?.(dataset)
    },
    onError: (error) => showError(error, t),
  })

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{t.newDataset}</DialogTitle>
          <DialogDescription>{t.datasetsDescription}</DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault()
            if (canSubmit) create.mutate()
          }}
        >
          <FieldGroup className="gap-3.5">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="dataset-id">{t.datasetId}</FieldLabel>
                <Input
                  id="dataset-id"
                  className="font-mono text-xs"
                  spellCheck={false}
                  value={id}
                  onChange={(event) => setId(event.target.value.toLowerCase())}
                  placeholder={t.datasetIdPlaceholder}
                  required
                />
                {idError ? <FieldError>{idError}</FieldError> : <FieldDescription className="text-xs">{t.datasetIdHint}</FieldDescription>}
              </Field>
              <Field>
                <FieldLabel htmlFor="dataset-name">{t.datasetNameField}</FieldLabel>
                <Input
                  id="dataset-name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder={t.datasetNamePlaceholder}
                  required
                />
              </Field>
            </div>

            <div className="grid gap-3 sm:grid-cols-4">
              <Field className="sm:col-span-2">
                <FieldLabel htmlFor="dataset-description">{t.datasetDescriptionField}</FieldLabel>
                <Input
                  id="dataset-description"
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                  placeholder={t.datasetDescriptionPlaceholder}
                />
              </Field>
              <Field>
                <FieldLabel>{t.cadence}</FieldLabel>
                <Select value={cadence} onValueChange={(value) => setCadence(value as CoolingCadence)}>
                  <SelectTrigger className="w-full">
                    <SelectValue>{(value) => cadenceLabel(value as CoolingCadence, t)}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="daily">{t.cadenceDaily}</SelectItem>
                    <SelectItem value="weekly">{t.cadenceWeekly}</SelectItem>
                    <SelectItem value="monthly">{t.cadenceMonthly}</SelectItem>
                  </SelectContent>
                </Select>
              </Field>
              <Field>
                <FieldLabel>{t.granularity}</FieldLabel>
                <Select value={granularity} onValueChange={(value) => setGranularity(value as Granularity)}>
                  <SelectTrigger className="w-full">
                    <SelectValue>{(value) => granularityLabel(value as Granularity, t)}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="hour">{t.granularityHour}</SelectItem>
                    <SelectItem value="day">{t.granularityDay}</SelectItem>
                    <SelectItem value="month">{t.granularityMonth}</SelectItem>
                  </SelectContent>
                </Select>
              </Field>
            </div>

            <Field>
              <FieldLabel>{t.schemaTitle}</FieldLabel>
              <SchemaEditor columns={columns} onChange={setColumns} t={t} />
            </Field>
          </FieldGroup>

          <div className="flex items-center justify-end gap-2 border-t pt-3">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{t.cancel}</Button>
            <Button type="submit" disabled={create.isPending || !canSubmit}>
              {create.isPending ? t.creating : t.create}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
