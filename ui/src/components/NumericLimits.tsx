import * as React from "react"
import { Flags } from "@/types/api"
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Button } from "@/components/ui/button"
import { Check, RotateCcw, AlertCircle, Loader2 } from "lucide-react"

interface NumericLimitsProps {
  flags: Flags
  disabled?: boolean
  onSave: (partial: Partial<Flags>) => Promise<void>
}

const RANGES: Record<string, { min: number; max: number; label: string; desc: string }> = {
  maxOutputTokens: {
    min: 256,
    max: 262144,
    label: "Max Output Tokens",
    desc: "Per-call output ceiling (enforced by OpenCode and proxy adapters) [Range: 256 - 262,144]",
  },
  maxA2aChars: {
    min: 100,
    max: 100000,
    label: "Max A2A Characters",
    desc: "Threshold before message payload spills to disk [Range: 100 - 100,000]",
  },
  maxA2aLines: {
    min: 1,
    max: 1000,
    label: "Max A2A Lines",
    desc: "Line count threshold before spilling to disk [Range: 1 - 1,000]",
  },
  maxSubagentTurns: {
    min: 1,
    max: 1000,
    label: "Max Subagent Turns",
    desc: "Subagent turn ceiling (Claude Code adapter only) [Range: 1 - 1,000]",
  },
}

export function NumericLimits({ flags, onSave, disabled }: NumericLimitsProps) {
  const [values, setValues] = React.useState({
    maxOutputTokens: flags.maxOutputTokens ?? 16384,
    maxA2aChars: flags.maxA2aChars ?? 900,
    maxA2aLines: flags.maxA2aLines ?? 12,
    maxSubagentTurns: flags.maxSubagentTurns ?? 12,
    enforcedSubagentModel: flags.enforcedSubagentModel ?? "haiku",
  })

  const [savingKey, setSavingKey] = React.useState<string | null>(null)
  const [errorKey, setErrorKey] = React.useState<string | null>(null)
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null)
  const [savedKey, setSavedKey] = React.useState<string | null>(null)

  // Keep in sync if flags prop changes externally
  React.useEffect(() => {
    setValues({
      maxOutputTokens: flags.maxOutputTokens ?? 16384,
      maxA2aChars: flags.maxA2aChars ?? 900,
      maxA2aLines: flags.maxA2aLines ?? 12,
      maxSubagentTurns: flags.maxSubagentTurns ?? 12,
      enforcedSubagentModel: flags.enforcedSubagentModel ?? "haiku",
    })
  }, [flags])

  const handleSaveField = async (key: keyof typeof values, val: number | string) => {
    const originalVal = flags[key]
    setSavingKey(key)
    setErrorKey(null)
    setErrorMessage(null)
    setSavedKey(null)

    // Validation
    if (key !== "enforcedSubagentModel") {
      const num = Number(val)
      const range = RANGES[key]
      if (!Number.isInteger(num) || num < range.min || num > range.max) {
        setErrorKey(key)
        setErrorMessage(`Must be an integer between ${range.min} and ${range.max}`)
        setSavingKey(null)
        // Rollback local input state
        setValues((prev) => ({ ...prev, [key]: Number(originalVal) }))
        return
      }
    }

    try {
      await onSave({ [key]: val })
      setSavedKey(key)
      setTimeout(() => setSavedKey((k) => (k === key ? null : k)), 2000)
    } catch (err: unknown) {
      setErrorKey(key)
      setErrorMessage(err instanceof Error ? err.message : "Failed to save")
      // Rollback to original prop
      setValues((prev) => ({ ...prev, [key]: originalVal as never }))
    } finally {
      setSavingKey(null)
    }
  }

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base font-semibold">Numeric Limits & Thresholds</CardTitle>
        <CardDescription className="text-xs">
          Enforced where supported by active harness adapters.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {(["maxOutputTokens", "maxA2aChars", "maxA2aLines", "maxSubagentTurns"] as const).map((key) => {
            const range = RANGES[key]
            const isSaving = savingKey === key
            const isSaved = savedKey === key
            const isError = errorKey === key
            const hasChanged = Number(values[key]) !== Number(flags[key])

            return (
              <div key={key} className="space-y-1.5 p-3 rounded-lg border bg-card/50">
                <div className="flex items-center justify-between">
                  <Label htmlFor={key} className="text-xs font-medium">
                    {range.label}
                  </Label>
                  <div className="flex items-center gap-1">
                    {isSaving && <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />}
                    {isSaved && <span className="text-[11px] text-emerald-600 flex items-center gap-0.5"><Check className="h-3 w-3" /> Saved</span>}
                    {isError && (
                      <span className="text-[11px] text-destructive flex items-center gap-0.5" title={errorMessage || ""}>
                        <AlertCircle className="h-3 w-3" /> Error
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex gap-2">
                  <Input
                    id={key}
                    type="number"
                    min={range.min}
                    max={range.max}
                    value={values[key]}
                    disabled={disabled || isSaving}
                    onChange={(e) => {
                      const val = Number(e.target.value)
                      setValues((prev) => ({ ...prev, [key]: isNaN(val) ? 0 : val }))
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        handleSaveField(key, values[key])
                      }
                    }}
                    className="h-8 text-xs font-mono"
                  />
                  {hasChanged && (
                    <Button
                      size="sm"
                      variant="secondary"
                      className="h-8 text-xs px-2.5"
                      disabled={disabled || isSaving}
                      onClick={() => handleSaveField(key, values[key])}
                    >
                      Apply
                    </Button>
                  )}
                  {hasChanged && (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-8 px-2"
                      title="Reset"
                      onClick={() => {
                        setValues((prev) => ({ ...prev, [key]: Number(flags[key]) }))
                        setErrorKey(null)
                        setErrorMessage(null)
                      }}
                    >
                      <RotateCcw className="h-3 w-3" />
                    </Button>
                  )}
                </div>

                <p className="text-[11px] text-muted-foreground leading-tight">
                  {range.desc}
                </p>
                {isError && errorMessage && (
                  <p className="text-[11px] text-destructive mt-1 font-medium">{errorMessage}</p>
                )}
              </div>
            )
          })}
        </div>

        {/* Model selection */}
        <div className="p-3 rounded-lg border bg-card/50 space-y-2">
          <div className="flex items-center justify-between">
            <div>
              <Label className="text-xs font-medium">Enforced Subagent Model</Label>
              <p className="text-[11px] text-muted-foreground">
                Claude Code Agent / Task input model rewriting
              </p>
            </div>
            {savingKey === "enforcedSubagentModel" && <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />}
            {savedKey === "enforcedSubagentModel" && <span className="text-[11px] text-emerald-600 flex items-center gap-0.5"><Check className="h-3 w-3" /> Saved</span>}
          </div>
          <Select
            disabled={disabled}
            value={values.enforcedSubagentModel}
            onValueChange={(val: "haiku" | "sonnet" | "opus") => {
              setValues((prev) => ({ ...prev, enforcedSubagentModel: val }))
              handleSaveField("enforcedSubagentModel", val)
            }}
          >
            <SelectTrigger className="h-8 text-xs font-mono max-w-xs">
              <SelectValue placeholder="Select model" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="haiku">haiku</SelectItem>
              <SelectItem value="sonnet">sonnet</SelectItem>
              <SelectItem value="opus">opus</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </CardContent>
    </Card>
  )
}
