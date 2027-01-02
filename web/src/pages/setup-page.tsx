import { useMutation } from "@tanstack/react-query"
import { ShieldCheckIcon } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { FirmamentMark } from "../components/firmament-mark"
import { request, type AuthSdk } from "../lib/api"
import { showError } from "../lib/format"
import type { Copy } from "../lib/i18n"
import type { Me } from "../lib/types"

export function SetupPage({ auth, t, onDone }: { auth: AuthSdk; t: Copy; onDone: () => void }) {
  const mutation = useMutation({
    mutationFn: () => request<Me>("/api/v1/setup", auth, { method: "POST" }),
    onSuccess: () => {
      toast.success(t.setupDone)
      onDone()
    },
    onError: (error) => showError(error, t),
  })
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4 rounded-lg border bg-card p-6">
      <div className="flex items-center gap-2.5">
        <FirmamentMark className="size-7 text-foreground" />
        <h1 className="m-0 text-lg font-semibold tracking-tight">{t.setupTitle}</h1>
      </div>
      <p className="text-sm leading-relaxed text-muted-foreground">{t.setupDescription}</p>
      <div>
        <Button disabled={mutation.isPending} onClick={() => mutation.mutate()}>
          <ShieldCheckIcon data-icon="inline-start" />
          {t.setupButton}
        </Button>
      </div>
    </div>
  )
}
