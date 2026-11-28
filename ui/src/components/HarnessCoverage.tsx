import * as React from "react"
import { Integration } from "@/types/api"
import { CardHeader, CardTitle, CardDescription, CardContent } from "@/components/ui/card"
import { StatusBadge } from "./StatusBadge"
import { AlertTriangle, CheckCircle2, Info, ChevronRight, Layers, ShieldAlert, Cpu } from "lucide-react"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog"

interface HarnessCoverageProps {
  integrations: Integration[]
  flagsPath?: string
  dashboardUrl?: string
}

export function HarnessCoverage({ integrations }: HarnessCoverageProps) {
  const [selectedIntegration, setSelectedIntegration] = React.useState<Integration | null>(null)

  return (
    <div className="space-y-4">
      {/* Plain, clean note */}
      <div className="flex items-center justify-between text-xs text-muted-foreground bg-muted/50 px-3 py-2 rounded-md border border-border/50">
        <span className="flex items-center gap-1.5">
          <Info className="h-3.5 w-3.5 text-muted-foreground" />
          Coverage depends on each chat’s harness. Select any harness card below for exact capabilities and limitations.
        </span>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {integrations.map((item) => (
          <button
            type="button"
            aria-label={`View ${item.name} coverage`}
            key={item.id}
            className="text-left rounded-xl border bg-card text-card-foreground shadow focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring flex flex-col justify-between hover:border-zinc-400 dark:hover:border-zinc-700 transition-colors cursor-pointer group"
            onClick={() => setSelectedIntegration(item)}
          >
            <CardHeader className="p-4 pb-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <div className="p-1.5 rounded-md bg-secondary text-foreground group-hover:bg-primary group-hover:text-primary-foreground transition-colors">
                    {item.id === "traycer" && <Layers className="h-4 w-4" />}
                    {item.id === "opencode" && <Cpu className="h-4 w-4" />}
                    {item.id === "claude" && <ShieldAlert className="h-4 w-4" />}
                    {item.id === "codex" && <Info className="h-4 w-4" />}
                    {item.id === "proxy" && <ShieldAlert className="h-4 w-4" />}
                  </div>
                  <CardTitle className="text-base font-semibold">{item.name}</CardTitle>
                </div>
                <StatusBadge status={item.status} />
              </div>
              <CardDescription className="text-xs mt-1.5 line-clamp-2">
                {item.detail}
              </CardDescription>
            </CardHeader>

            <CardContent className="p-4 pt-2 text-xs space-y-2">
              <div className="text-[11px] font-medium text-muted-foreground uppercase tracking-wider">
                Capabilities ({item.capabilities.length})
              </div>
              <div className="flex flex-wrap gap-1">
                {item.capabilities.slice(0, 3).map((cap, idx) => (
                  <span
                    key={idx}
                    className="inline-block bg-muted px-1.5 py-0.5 rounded text-[11px] font-mono text-muted-foreground"
                  >
                    {cap}
                  </span>
                ))}
                {item.capabilities.length > 3 && (
                  <span className="text-[10px] text-muted-foreground self-center">
                    +{item.capabilities.length - 3} more
                  </span>
                )}
              </div>

              {item.evidence && item.evidence.length > 0 && (
                <div className="pt-1 border-t border-border/50 text-[11px] text-muted-foreground flex items-center justify-between">
                  <span className="truncate">Evidence: {item.evidence[0]}</span>
                  <ChevronRight className="h-3 w-3 text-muted-foreground shrink-0 ml-1" />
                </div>
              )}
            </CardContent>
          </button>
        ))}
      </div>

      {/* Details Dialog */}
      <Dialog open={!!selectedIntegration} onOpenChange={(open) => !open && setSelectedIntegration(null)}>
        {selectedIntegration && (
          <DialogContent className="max-w-xl">
            <DialogHeader>
              <div className="flex items-center justify-between gap-3 pr-6">
                <DialogTitle className="text-lg font-bold flex items-center gap-2">
                  {selectedIntegration.name}
                  <StatusBadge status={selectedIntegration.status} />
                </DialogTitle>
              </div>
              <DialogDescription className="text-sm pt-1">
                {selectedIntegration.detail}
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-4 pt-2 text-sm">
              <div>
                <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">
                  Capabilities & Coverage
                </h4>
                <ul className="space-y-1.5">
                  {selectedIntegration.capabilities.map((c, i) => (
                    <li key={i} className="flex items-start gap-2 text-xs">
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500 shrink-0 mt-0.5" />
                      <span>{c}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <div>
                <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">
                  Limitations & Boundaries
                </h4>
                <ul className="space-y-1.5">
                  {selectedIntegration.limitations.map((lim, i) => (
                    <li key={i} className="flex items-start gap-2 text-xs text-muted-foreground">
                      <AlertTriangle className="h-3.5 w-3.5 text-amber-500 shrink-0 mt-0.5" />
                      <span>{lim}</span>
                    </li>
                  ))}
                </ul>
              </div>

              {selectedIntegration.evidence && selectedIntegration.evidence.length > 0 && (
                <div>
                  <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">
                    Audit Log Evidence
                  </h4>
                  <div className="bg-muted p-2.5 rounded-md font-mono text-[11px] space-y-1 overflow-x-auto max-h-36">
                    {selectedIntegration.evidence.map((ev, i) => (
                      <div key={i} className="text-foreground/90 leading-tight">
                        • {ev}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </DialogContent>
        )}
      </Dialog>
    </div>
  )
}
