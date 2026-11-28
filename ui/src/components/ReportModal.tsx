import * as React from "react"
import { ReportResponse } from "@/types/api"
import { fetchReport } from "@/lib/api"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { FileText, Loader2, CheckCircle2, XCircle, AlertCircle } from "lucide-react"

export function ReportModal() {
  const [open, setOpen] = React.useState(false)
  const [loading, setLoading] = React.useState(false)
  const [report, setReport] = React.useState<ReportResponse | null>(null)
  const [error, setError] = React.useState<string | null>(null)

  const handleOpen = async () => {
    setOpen(true)
    if (!report) {
      setLoading(true)
      setError(null)
      try {
        const data = await fetchReport()
        setReport(data)
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : "Failed to load audit report")
      } finally {
        setLoading(false)
      }
    }
  }

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        className="h-8 gap-1.5 text-xs"
        onClick={handleOpen}
      >
        <FileText className="h-3.5 w-3.5" />
        Full Trace Audit
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-2xl max-h-[85vh] flex flex-col p-6">
          <DialogHeader className="pb-2">
            <DialogTitle className="text-lg font-bold flex items-center gap-2">
              <FileText className="h-5 w-5" />
              Full Multi-Harness Trace Audit & Verification
            </DialogTitle>
            <DialogDescription className="text-xs">
              Direct telemetry inspection of local Claude Code, OpenCode V2, and Codex trace files.
            </DialogDescription>
          </DialogHeader>

          <div className="flex-1 overflow-y-auto space-y-4 pr-1 text-xs">
            {loading && (
              <div className="flex flex-col items-center justify-center py-12 gap-2 text-muted-foreground">
                <Loader2 className="h-6 w-6 animate-spin" />
                <span>Reading local trace directories and log archives...</span>
              </div>
            )}

            {error && (
              <div className="p-3 rounded-lg border border-destructive/30 bg-destructive/10 text-destructive flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            {report && (
              <>
                {/* Verification checks */}
                <div className="space-y-2">
                  <h4 className="font-semibold text-foreground flex items-center justify-between">
                    <span>Static Override Verification</span>
                    <Badge variant={report.verification.allPassed ? "success" : "warning"}>
                      {report.verification.allPassed ? "ALL PASSED" : "PARTIAL"}
                    </Badge>
                  </h4>
                  <div className="space-y-1.5">
                    {report.verification.checks.map((c) => (
                      <div
                        key={c.id}
                        className="p-2 rounded border bg-card/60 flex items-start gap-2"
                      >
                        {c.passed ? (
                          <CheckCircle2 className="h-4 w-4 text-emerald-500 shrink-0 mt-0.5" />
                        ) : (
                          <XCircle className="h-4 w-4 text-destructive shrink-0 mt-0.5" />
                        )}
                        <div className="space-y-0.5 min-w-0">
                          <div className="font-mono font-medium text-[11px] text-foreground">
                            {c.id}
                          </div>
                          <div className="text-[11px] text-muted-foreground">{c.detail}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Audit summaries */}
                <div className="space-y-2">
                  <h4 className="font-semibold text-foreground">Historical Harness Token Volumes</h4>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <div className="p-2.5 rounded border bg-card/60 space-y-1">
                      <div className="font-medium text-foreground">Claude Code</div>
                      <div className="text-[11px] text-muted-foreground">
                        {report.audit.claudeCode.fileCount} session files
                      </div>
                      <div className="font-mono text-sm font-semibold">
                        {report.audit.claudeCode.outputTokens.toLocaleString()} out
                      </div>
                    </div>
                    <div className="p-2.5 rounded border bg-card/60 space-y-1">
                      <div className="font-medium text-foreground">OpenCode V2</div>
                      <div className="text-[11px] text-muted-foreground">
                        {report.audit.openCode.compactionCount} compactions
                      </div>
                      <div className="font-mono text-sm font-semibold">
                        {report.audit.openCode.outputTokens.toLocaleString()} out
                      </div>
                    </div>
                    <div className="p-2.5 rounded border bg-card/60 space-y-1">
                      <div className="font-medium text-foreground">Codex</div>
                      <div className="text-[11px] text-muted-foreground">
                        {report.audit.codex.turnCount} turns
                      </div>
                      <div className="font-mono text-sm font-semibold">
                        {report.audit.codex.outputTokens.toLocaleString()} out
                      </div>
                    </div>
                  </div>
                </div>

                {/* Superfluous findings */}
                {report.audit.allFindings.length > 0 && (
                  <div className="space-y-2">
                    <h4 className="font-semibold text-foreground">
                      Trace Analysis Findings ({report.audit.allFindings.length})
                    </h4>
                    <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                      {report.audit.allFindings.map((f, i) => (
                        <div key={i} className="p-2 rounded border bg-muted/40 font-mono text-[11px]">
                          <span className="font-semibold text-foreground">[{f.harness}]</span>{" "}
                          <span className="text-muted-foreground">({f.category}):</span> {f.detail}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
