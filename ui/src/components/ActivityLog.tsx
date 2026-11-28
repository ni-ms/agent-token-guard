import * as React from "react"
import { GuardEvent } from "@/types/api"
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { RotateCw, Search, ShieldCheck, Terminal, Cpu } from "lucide-react"

interface ActivityLogProps {
  events: GuardEvent[]
  loading: boolean
  onRefresh: () => void
}

export function ActivityLog({ events, loading, onRefresh }: ActivityLogProps) {
  const [filter, setFilter] = React.useState("")
  const [sourceFilter, setSourceFilter] = React.useState<string>("all")

  const filteredEvents = React.useMemo(() => {
    return events.filter((e) => {
      if (sourceFilter !== "all" && e.source !== sourceFilter) return false
      if (!filter) return true
      const query = filter.toLowerCase()
      const str = `${e.event || ""} ${e.tool || ""} ${e.reason || ""} ${e.kind || ""} ${e.source || ""}`.toLowerCase()
      return str.includes(query)
    })
  }, [events, filter, sourceFilter])

  return (
    <Card>
      <CardHeader className="p-4 pb-2">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <CardTitle className="text-base font-semibold flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-primary" />
              Guard Activity & Audit Log
            </CardTitle>
            <CardDescription className="text-xs">
              Live intercepted calls and hook evaluations ({events.length} recorded events)
            </CardDescription>
          </div>
          <Button
            size="sm"
            variant="outline"
            className="h-8 gap-1.5 text-xs self-start sm:self-auto"
            onClick={onRefresh}
            disabled={loading}
          >
            <RotateCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
        </div>

        {/* Filter bar */}
        <div className="flex flex-wrap items-center gap-2 pt-2">
          <div className="relative flex-1 min-w-[180px]">
            <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
            <Input
              placeholder="Filter by event, tool, or details..."
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              className="h-8 pl-8 text-xs"
            />
          </div>
          <div className="flex items-center gap-1">
            {["all", "opencode", "claude"].map((src) => (
              <Button
                key={src}
                size="sm"
                variant={sourceFilter === src ? "default" : "secondary"}
                className="h-8 text-xs px-2.5 capitalize"
                onClick={() => setSourceFilter(src)}
              >
                {src}
              </Button>
            ))}
          </div>
        </div>
      </CardHeader>

      <CardContent className="p-4 pt-2">
        {filteredEvents.length === 0 ? (
          <div className="text-center py-8 text-xs text-muted-foreground border border-dashed rounded-lg">
            No events match the current filter.
          </div>
        ) : (
          <div className="divide-y divide-border/50 max-h-[480px] overflow-y-auto pr-1">
            {filteredEvents.map((e, idx) => {
              const isAllowed = (e.event || "").includes("allowed") || (e.event || "").includes("dispatched") || (e.event || "").includes("loaded")
              const isBlocked = (e.event || "").includes("blocked") || (e.event || "").includes("rejected") || (e.event || "").includes("short_circuit")

              return (
                <div key={idx} className="py-2.5 text-xs flex flex-col gap-1">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 font-mono">
                      <span className="text-[11px] text-muted-foreground">
                        {e.timestamp ? new Date(e.timestamp).toLocaleTimeString() : "--:--:--"}
                      </span>
                      <Badge
                        variant={e.source === "opencode" ? "info" : "secondary"}
                        className="text-[10px] uppercase font-mono px-1 py-0 h-4"
                      >
                        {e.source === "opencode" ? (
                          <span className="flex items-center gap-1">
                            <Cpu className="h-2.5 w-2.5" /> opencode
                          </span>
                        ) : (
                          <span className="flex items-center gap-1">
                            <Terminal className="h-2.5 w-2.5" /> {e.source || "harness"}
                          </span>
                        )}
                      </Badge>
                      <span className="font-semibold text-foreground">{e.event || "event"}</span>
                    </div>

                    <div>
                      {isBlocked ? (
                        <Badge variant="destructive" className="text-[10px] px-1.5 py-0">
                          BLOCKED
                        </Badge>
                      ) : isAllowed ? (
                        <Badge variant="success" className="text-[10px] px-1.5 py-0">
                          PERMITTED
                        </Badge>
                      ) : (
                        <Badge variant="secondary" className="text-[10px] px-1.5 py-0">
                          INFO
                        </Badge>
                      )}
                    </div>
                  </div>

                  <div className="font-mono text-[11px] text-muted-foreground flex flex-wrap gap-x-3 gap-y-1">
                    {e.tool && <span>tool: <code className="text-foreground">{e.tool}</code></span>}
                    {e.kind && <span>kind: <code className="text-foreground">{e.kind}</code></span>}
                    {e.reason && <span>reason: <code className="text-foreground">{e.reason}</code></span>}
                    {e.pid && <span>pid: {e.pid}</span>}
                    {e.pluginId && <span>plugin: {e.pluginId}</span>}
                    {e.model && <span>model: <code className="text-foreground">{e.model}</code></span>}
                    {e.agent && <span>agent: {e.agent}</span>}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </CardContent>
    </Card>
  )
}
