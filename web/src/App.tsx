import { useEffect, useState } from "react"
import { useIsFetching, useQuery, useQueryClient } from "@tanstack/react-query"
import { useAuthMini } from "auth-mini-react-components"
import { LinkitProvider, useLinkit } from "linkit-react-components"
import { Navigate, Route, Routes, useLocation } from "react-router-dom"
import {
  BotIcon,
  CheckIcon,
  DatabaseIcon,
  HardDriveDownloadIcon,
  HardDriveIcon,
  KeyRoundIcon,
  LanguagesIcon,
  LayoutDashboardIcon,
  RefreshCwIcon,
} from "lucide-react"
import { AppLayout, type AppNavGroup } from "@zccz14/ux"
import { cn } from "cn"

import { FirmamentMark } from "./components/firmament-mark"
import { ErrorBanner } from "./components/page-ui"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Skeleton } from "@/components/ui/skeleton"
import { Toaster } from "@/components/ui/sonner"
import { TooltipProvider } from "@/components/ui/tooltip"
import { request, type AuthSdk } from "./lib/api"
import { copy, initialLocale, negotiateLocale, persistLocale, storedLocale, type Copy, type Locale } from "./lib/i18n"
import type { LinkitStatus, Me } from "./lib/types"
import { DatasetPage } from "./pages/dataset-page"
import { DatasetsPage } from "./pages/datasets-page"
import { IngestPage } from "./pages/ingest-page"
import { LinkitPage } from "./pages/linkit-page"
import { OverviewPage } from "./pages/overview-page"
import { SetupPage } from "./pages/setup-page"
import { SyncPage } from "./pages/sync-page"
import { SystemResourcesPage } from "./pages/system-resources-page"

export default function App() {
  const { isReady, isAuthenticated, sdk } = useAuthMini()
  const [locale, setLocale] = useState<Locale>(initialLocale)
  useEffect(() => {
    document.documentElement.lang = locale === "zh" ? "zh-CN" : "en"
  }, [locale])
  const t = copy[locale]
  if (!isReady || !isAuthenticated || !sdk) {
    return (
      <div className="grid min-h-svh place-items-center bg-background p-6">
        <div className="flex flex-col items-center gap-3 text-center">
          <FirmamentMark className="size-8 text-foreground" />
          <p className="text-sm text-muted-foreground">{t.signin}</p>
        </div>
      </div>
    )
  }
  return (
    <LinkitProvider linkitBaseUrl="https://linkit.ntnl.io" lang={locale}>
      <LinkitLanguageSync setLocale={setLocale} />
      <LinkitAutoEnsure auth={sdk} />
      <FirmamentShell auth={sdk} locale={locale} setLocale={setLocale} t={t} />
    </LinkitProvider>
  )
}

function LinkitLanguageSync({ setLocale }: { setLocale: (locale: Locale) => void }) {
  const { languages } = useLinkit()
  useEffect(() => {
    if (storedLocale()) return
    const next = negotiateLocale(languages)
    if (next) setLocale(next)
  }, [languages, setLocale])
  return null
}

function LanguageButton({ locale, setLocale }: { locale: Locale; setLocale: (locale: Locale) => void }) {
  const choose = (next: Locale) => {
    persistLocale(next)
    setLocale(next)
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className={buttonVariants({ variant: "ghost", size: "icon-sm" })} aria-label="Language">
        <LanguagesIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-28">
        <DropdownMenuItem onClick={() => choose("zh")} aria-current={locale === "zh"}>
          <span className="flex-1">中文</span>
          {locale === "zh" && <CheckIcon className="size-3.5" />}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => choose("en")} aria-current={locale === "en"}>
          <span className="flex-1">English</span>
          {locale === "en" && <CheckIcon className="size-3.5" />}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function LinkitAutoEnsure({ auth }: { auth: AuthSdk }) {
  const client = useQueryClient()
  const ensure = useQuery({
    queryKey: ["linkit-ensure", auth.session.getState().sessionId],
    queryFn: () => request<LinkitStatus>("/api/v1/linkit", auth, { method: "POST" }),
    retry: false,
    staleTime: Infinity,
  })
  useEffect(() => {
    if (!ensure.isSuccess) return
    void client.invalidateQueries({ queryKey: ["linkit"] })
  }, [client, ensure.isSuccess])
  return null
}

function FirmamentShell({ auth, locale, setLocale, t }: { auth: AuthSdk; locale: Locale; setLocale: (locale: Locale) => void; t: Copy }) {
  const { resolvedTheme } = useLinkit()
  const queryClient = useQueryClient()
  const fetching = useIsFetching()
  const location = useLocation()
  const me = useQuery({ queryKey: ["me"], queryFn: () => request<Me>("/api/v1/me", auth) })
  const refresh = () => void queryClient.invalidateQueries()

  if (me.isPending) {
    return (
      <div className="grid min-h-svh place-items-center bg-background p-6">
        <div className="flex w-56 flex-col items-center gap-3">
          <FirmamentMark className="size-7 text-foreground" />
          <Skeleton className="h-3 w-36" />
        </div>
      </div>
    )
  }
  if (me.error || !me.data) {
    return (
      <div className="grid min-h-svh place-items-center bg-background p-6">
        <div className="w-full max-w-md">
          <ErrorBanner error={me.error} t={t} onRetry={() => void me.refetch()} />
        </div>
      </div>
    )
  }
  if (me.data.setup_required && location.pathname !== "/setup") return <Navigate to="/setup" replace />
  if (!me.data.setup_required && location.pathname === "/setup") return <Navigate to="/" replace />

  const nav: AppNavGroup[] = [
    {
      label: t.navWorkspace,
      items: [
        { to: "/", label: t.overview, icon: <LayoutDashboardIcon /> },
        { to: "/datasets", label: t.datasets, icon: <DatabaseIcon /> },
        { to: "/sync", label: t.sync, icon: <HardDriveDownloadIcon /> },
        { to: "/linkit", label: t.linkit, icon: <BotIcon /> },
        ...(me.data.is_root ? [{ to: "/ingest", label: t.ingest, icon: <KeyRoundIcon /> }] : []),
      ],
    },
    ...(me.data.is_root
      ? [{ label: t.navSystem, items: [{ to: "/system", label: t.systemResources, icon: <HardDriveIcon /> }] }]
      : []),
  ]

  return (
    <TooltipProvider>
      <Toaster position="top-center" theme={resolvedTheme} />
      <AppLayout
        logo={<FirmamentMark className="size-7 shrink-0" />}
        title={t.appName}
        nav={nav}
        pageTitle={pageTitle(location.pathname, t)}
        headerSlot={
          <div className="flex items-center gap-1">
            {me.data.is_root && <Badge variant="outline" className="font-mono text-[11px]">{t.root}</Badge>}
            <LanguageButton locale={locale} setLocale={setLocale} />
            <Button variant="ghost" size="icon-sm" onClick={refresh} aria-label={t.refresh} title={t.refresh}>
              <RefreshCwIcon className={cn(fetching > 0 && "animate-spin")} />
            </Button>
          </div>
        }
      >
        <Routes>
          <Route path="/" element={<OverviewPage auth={auth} t={t} isRoot={me.data.is_root} />} />
          <Route path="/datasets" element={<DatasetsPage auth={auth} t={t} isRoot={me.data.is_root} />} />
          <Route path="/datasets/:id" element={<DatasetPage auth={auth} locale={locale} t={t} isRoot={me.data.is_root} />} />
          <Route path="/sync" element={<SyncPage auth={auth} locale={locale} t={t} />} />
          <Route path="/linkit" element={<LinkitPage auth={auth} locale={locale} t={t} />} />
          <Route path="/ingest" element={me.data.is_root ? <IngestPage auth={auth} locale={locale} t={t} /> : <Navigate to="/" replace />} />
          <Route path="/system" element={me.data.is_root ? <SystemResourcesPage auth={auth} locale={locale} t={t} /> : <Navigate to="/" replace />} />
          <Route path="/setup" element={<SetupPage auth={auth} t={t} onDone={refresh} />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </AppLayout>
    </TooltipProvider>
  )
}

function pageTitle(pathname: string, t: Copy) {
  if (pathname.startsWith("/datasets")) return t.datasets
  if (pathname.startsWith("/sync")) return t.sync
  if (pathname === "/linkit") return t.linkit
  if (pathname === "/ingest") return t.ingest
  if (pathname === "/system") return t.systemResources
  if (pathname === "/setup") return t.setupTitle
  return t.overview
}
