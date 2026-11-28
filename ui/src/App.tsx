import * as React from "react"
import { Flags, Integration, GuardEvent } from "@/types/api"
import { fetchFlags, updateFlags, fetchIntegrations, fetchEvents } from "@/lib/api"
import { HarnessCoverage } from "@/components/HarnessCoverage"
import { GuardSwitches } from "@/components/GuardSwitches"
import { NumericLimits } from "@/components/NumericLimits"
import { ActivityLog } from "@/components/ActivityLog"
import { ThemeToggle } from "@/components/ThemeToggle"
import { ReportModal } from "@/components/ReportModal"
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs"
import { Shield, RefreshCw, AlertTriangle, CheckCircle, Database } from "lucide-react"
import { Button } from "@/components/ui/button"

export function App() {
  const saveInFlight = React.useRef(false)
  const [saving, setSaving] = React.useState(false)
  const [flags, setFlags] = React.useState<Flags | null>(null)
  const [descriptions, setDescriptions] = React.useState<Record<string, string>>({})
  const [warning, setWarning] = React.useState<string | null>(null)
  const [integrations, setIntegrations] = React.useState<Integration[]>([])
  const [flagsPath, setFlagsPath] = React.useState<string>("")
  const [events, setEvents] = React.useState<GuardEvent[]>([])
  const [loading, setLoading] = React.useState(true)
  const [refreshing, setRefreshing] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [toastMessage, setToastMessage] = React.useState<string | null>(null)

  const showToast = (msg: string) => {
    setToastMessage(msg)
    setTimeout(() => setToastMessage((m) => (m === msg ? null : m)), 3500)
  }

  const loadData = async (isManualRefresh = false) => {
    if (isManualRefresh) setRefreshing(true)
    else setLoading(true)
    setError(null)

    try {
      const [flagsRes, intRes, eventsRes] = await Promise.all([
        fetchFlags(),
        fetchIntegrations(),
        fetchEvents(),
      ])

      setFlags(flagsRes.flags)
      setDescriptions(flagsRes.descriptions)
      setWarning(flagsRes.warning || null)
      setIntegrations(intRes.integrations)
      setFlagsPath(intRes.flagsPath)
      setEvents(eventsRes.events)
      if (isManualRefresh) showToast("Dashboard telemetry refreshed")
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to load dashboard data")
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }

  React.useEffect(() => {
    loadData()
  }, [])

  const handleToggleFlag = async (flagKey: keyof Flags, newValue: boolean) => {
    if (!flags) return
    if (saveInFlight.current) throw new Error("Another policy update is saving. Try again.")
    saveInFlight.current = true
    setSaving(true)
    const prevFlags = { ...flags }
    // Optimistic update
    setFlags({ ...flags, [flagKey]: newValue })

    try {
      const updated = await updateFlags({ [flagKey]: newValue })
      setFlags(updated.flags)
      showToast(`Updated ${flagKey} -> ${newValue ? "ENABLED" : "DISABLED"}`)
    } catch (err: unknown) {
      // Rollback
      setFlags(prevFlags)
      throw err
    } finally {
      saveInFlight.current = false
      setSaving(false)
    }
  }

  const handleSaveNumeric = async (partial: Partial<Flags>) => {
    if (!flags) return
    if (saveInFlight.current) throw new Error("Another policy update is saving. Try again.")
    saveInFlight.current = true
    setSaving(true)
    const prevFlags = { ...flags }
    setFlags({ ...flags, ...partial })

    try {
      const updated = await updateFlags(partial)
      setFlags(updated.flags)
      showToast("Updated limit thresholds")
    } catch (err: unknown) {
      setFlags(prevFlags)
      throw err
    } finally {
      saveInFlight.current = false
      setSaving(false)
    }
  }

  return (
    <div className="min-h-screen bg-background text-foreground flex flex-col">
      {/* Top Navigation */}
      <header className="border-b bg-card sticky top-0 z-40">
        <div className="max-w-6xl mx-auto px-4 h-14 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <div className="h-8 w-8 rounded-lg bg-primary text-primary-foreground flex items-center justify-center font-bold shadow-sm">
              <Shield className="h-4 w-4" />
            </div>
            <div>
              <div className="font-semibold text-sm leading-tight flex items-center gap-1.5">
                agent-token-guard
                <span className="text-[10px] font-mono font-normal text-muted-foreground bg-muted px-1.5 py-0.2 rounded">
                  v1.0
                </span>
              </div>
              <div className="text-[11px] text-muted-foreground hidden sm:block">
                Hot-Reloaded Multi-Harness LLM Call Blocker & Firewall
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <ReportModal />
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 text-muted-foreground hover:text-foreground"
              onClick={() => loadData(true)}
              disabled={refreshing || loading || saving}
              title="Refresh data"
            >
              <RefreshCw className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`} />
            </Button>
            <ThemeToggle />
          </div>
        </div>
      </header>

      {/* Main Container */}
      <main className="flex-1 max-w-6xl w-full mx-auto p-4 sm:p-6 space-y-4">
        {/* Toast / Notification Bar */}
        {toastMessage && (
          <div role="status" aria-live="polite" className="rounded-md bg-emerald-500/10 border border-emerald-500/30 text-emerald-800 dark:text-emerald-300 px-3 py-2 text-xs flex items-center gap-2 animate-in fade-in slide-in-from-top-1">
            <CheckCircle className="h-3.5 w-3.5 text-emerald-500" />
            <span>{toastMessage}</span>
          </div>
        )}

        {/* Invalid Stored File Warning */}
        {warning && (
          <div className="rounded-md bg-destructive/10 border border-destructive/30 text-destructive px-3.5 py-2.5 text-xs flex items-start gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold">Configuration Warning</p>
              <p className="text-muted-foreground mt-0.5">{warning}</p>
            </div>
          </div>
        )}

        {/* Global Error Banner */}
        {error && (
          <div role="alert" className="rounded-lg bg-destructive/10 border border-destructive/30 p-4 text-xs text-destructive flex items-center justify-between">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
            <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => loadData()}>
              Retry
            </Button>
          </div>
        )}

        {/* Flags Path Bar */}
        {flagsPath && (
          <div className="flex items-center justify-between text-[11px] text-muted-foreground font-mono bg-muted/30 px-3 py-1.5 rounded border border-border/40">
            <div className="flex items-center gap-1.5 truncate">
              <Database className="h-3 w-3 shrink-0" />
              <span>Store: {flagsPath}</span>
            </div>
            <span className="hidden sm:inline text-[10px] text-emerald-600 dark:text-emerald-400">
              ● Policies reload when adapter hooks run
            </span>
          </div>
        )}

        {/* Main Content Tabs */}
        {loading && !flags ? (
          <div className="flex flex-col items-center justify-center py-24 gap-3 text-muted-foreground">
            <RefreshCw className="h-6 w-6 animate-spin" />
            <span className="text-xs">Connecting to local agent-token-guard daemon...</span>
          </div>
        ) : (
          <Tabs defaultValue="overview" className="space-y-4">
            <TabsList className="grid grid-cols-3 max-w-md">
              <TabsTrigger value="overview" className="text-xs">
                Harness Coverage
              </TabsTrigger>
              <TabsTrigger value="switches" className="text-xs">
                Guard Policies
              </TabsTrigger>
              <TabsTrigger value="activity" className="text-xs">
                Audit Log ({events.length})
              </TabsTrigger>
            </TabsList>

            {/* TAB 1: OVERVIEW */}
            <TabsContent value="overview" className="space-y-4">
              <HarnessCoverage
                integrations={integrations}
                flagsPath={flagsPath}
              />
              {flags && (
                <NumericLimits
                  flags={flags}
                  onSave={handleSaveNumeric}
                  disabled={saving}
                />
              )}
            </TabsContent>

            {/* TAB 2: SWITCHES & LIMITS */}
            <TabsContent value="switches" className="space-y-4">
              {flags && (
                <>
                  <GuardSwitches
                    flags={flags}
                    descriptions={descriptions}
                    onToggle={handleToggleFlag}
                    disabled={saving}
                  />
                  <NumericLimits
                    flags={flags}
                    onSave={handleSaveNumeric}
                  disabled={saving}
                  />
                </>
              )}
            </TabsContent>

            {/* TAB 3: AUDIT LOG */}
            <TabsContent value="activity">
              <ActivityLog
                events={events}
                loading={refreshing}
                onRefresh={() => loadData(true)}
              />
            </TabsContent>
          </Tabs>
        )}
      </main>

      {/* Footer */}
      <footer className="border-t py-4 text-center text-xs text-muted-foreground mt-auto">
        <p>agent-token-guard • Local policy controls</p>
      </footer>
    </div>
  )
}
