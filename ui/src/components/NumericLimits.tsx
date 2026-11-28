import * as React from "react";
import type { Flags } from "@/types/api";
import {
	Card,
	CardHeader,
	CardTitle,
	CardDescription,
	CardContent,
} from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Loader2, Check, AlertCircle, RotateCcw } from "lucide-react";

interface NumericLimitsProps {
	flags: Flags;
	disabled?: boolean;
	onSave: (partial: Partial<Flags>) => Promise<void>;
}

interface LimitConfig {
	min: number;
	max: number;
	label: string;
	desc: string;
}

const RANGES: Record<string, LimitConfig> = {
	maxOutputTokens: {
		min: 256,
		max: 262144,
		label: "Max Output Tokens",
		desc: "Ceiling on generated completion tokens [Range: 256 - 262,144]",
	},
	maxA2aChars: {
		min: 100,
		max: 100000,
		label: "Max A2A Characters",
		desc: "Character threshold before spilling to disk [Range: 100 - 100,000]",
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
};

export function NumericLimits({ flags, onSave, disabled }: NumericLimitsProps) {
	const [values, setValues] = React.useState({
		maxOutputTokens: flags.maxOutputTokens ?? 16384,
		maxA2aChars: flags.maxA2aChars ?? 900,
		maxA2aLines: flags.maxA2aLines ?? 12,
		maxSubagentTurns: flags.maxSubagentTurns ?? 12,
		enforcedSubagentModel: flags.enforcedSubagentModel ?? "haiku",
	});

	const [savingKey, setSavingKey] = React.useState<string | null>(null);
	const [errorKey, setErrorKey] = React.useState<string | null>(null);
	const [errorMessage, setErrorMessage] = React.useState<string | null>(null);
	const [savedKey, setSavedKey] = React.useState<string | null>(null);

	// Keep in sync if flags prop changes externally
	React.useEffect(() => {
		setValues({
			maxOutputTokens: flags.maxOutputTokens ?? 16384,
			maxA2aChars: flags.maxA2aChars ?? 900,
			maxA2aLines: flags.maxA2aLines ?? 12,
			maxSubagentTurns: flags.maxSubagentTurns ?? 12,
			enforcedSubagentModel: flags.enforcedSubagentModel ?? "haiku",
		});
	}, [flags]);

	const handleSaveField = async (
		key: keyof typeof values,
		val: number | string,
	) => {
		const originalVal = flags[key];
		setSavingKey(key);
		setErrorKey(null);
		setErrorMessage(null);
		setSavedKey(null);

		// Validation
		if (key !== "enforcedSubagentModel") {
			const num = Number(val);
			const range = RANGES[key];
			if (!Number.isInteger(num) || num < range.min || num > range.max) {
				setErrorKey(key);
				setErrorMessage(
					`Must be an integer between ${range.min} and ${range.max}`,
				);
				setSavingKey(null);
				// Rollback local input state
				setValues((prev) => ({ ...prev, [key]: Number(originalVal) }));
				return;
			}
		}

		try {
			await onSave({ [key]: val });
			setSavedKey(key);
			setTimeout(() => setSavedKey((k) => (k === key ? null : k)), 2000);
		} catch (err: unknown) {
			setErrorKey(key);
			setErrorMessage(err instanceof Error ? err.message : "Failed to save");
			// Rollback to original prop
			setValues((prev) => ({ ...prev, [key]: originalVal as never }));
		} finally {
			setSavingKey(null);
		}
	};

	return (
		<Card>
			<CardHeader className="p-6 pb-3">
				<CardTitle className="text-base font-semibold">
					Numeric Limits & Thresholds
				</CardTitle>
				<CardDescription className="text-sm">
					Enforced where supported by active harness adapters.
				</CardDescription>
			</CardHeader>
			<CardContent className="p-6 pt-0 space-y-6">
				<div className="grid grid-cols-1 md:grid-cols-2 gap-4">
					{(
						[
							"maxOutputTokens",
							"maxA2aChars",
							"maxA2aLines",
							"maxSubagentTurns",
						] as const
					).map((key) => {
						const range = RANGES[key];
						const isSaving = savingKey === key;
						const isSaved = savedKey === key;
						const isError = errorKey === key;
						const hasChanged = Number(values[key]) !== Number(flags[key]);

						return (
							<div
								key={key}
								className="space-y-2 p-4 rounded-lg border bg-card text-card-foreground"
							>
								<div className="flex items-center justify-between">
									<Label htmlFor={key} className="text-sm font-medium">
										{range.label}
									</Label>
									<div className="flex items-center gap-1.5">
										{isSaving && (
											<Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
										)}
										{isSaved && (
											<span className="text-xs text-muted-foreground flex items-center gap-1">
												<Check className="h-3.5 w-3.5 text-foreground" /> Saved
											</span>
										)}
										{isError && (
											<span
												className="text-xs text-destructive flex items-center gap-1 font-medium"
												title={errorMessage || ""}
											>
												<AlertCircle className="h-3.5 w-3.5" /> Error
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
											const val = Number(e.target.value);
											setValues((prev) => ({
												...prev,
												[key]: Number.isNaN(val) ? 0 : val,
											}));
										}}
										onKeyDown={(e) => {
											if (e.key === "Enter") {
												handleSaveField(key, values[key]);
											}
										}}
										className="h-9 text-sm font-mono"
									/>
									{hasChanged && (
										<Button
											size="sm"
											variant="secondary"
											className="h-9 text-xs px-3"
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
											className="h-9 px-2.5"
											title="Reset"
											onClick={() => {
												setValues((prev) => ({
													...prev,
													[key]: Number(flags[key]),
												}));
												setErrorKey(null);
												setErrorMessage(null);
											}}
										>
											<RotateCcw className="h-3.5 w-3.5" />
										</Button>
									)}
								</div>

								<p className="text-xs text-muted-foreground leading-normal">
									{range.desc}
								</p>
								{isError && errorMessage && (
									<p className="text-xs text-destructive mt-1 font-medium">
										{errorMessage}
									</p>
								)}
							</div>
						);
					})}
				</div>

				{/* Model selection */}
				<div className="p-4 rounded-lg border bg-card text-card-foreground space-y-3">
					<div className="flex items-center justify-between">
						<div>
							<Label className="text-sm font-medium">
								Enforced Subagent Model
							</Label>
							<p className="text-xs text-muted-foreground mt-0.5">
								Claude Code Agent / Task input model rewriting
							</p>
						</div>
						{savingKey === "enforcedSubagentModel" && (
							<Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
						)}
						{savedKey === "enforcedSubagentModel" && (
							<span className="text-xs text-muted-foreground flex items-center gap-1">
								<Check className="h-3.5 w-3.5 text-foreground" /> Saved
							</span>
						)}
					</div>
					<Select
						disabled={disabled}
						value={values.enforcedSubagentModel}
						onValueChange={(val: "haiku" | "sonnet" | "opus") => {
							setValues((prev) => ({ ...prev, enforcedSubagentModel: val }));
							handleSaveField("enforcedSubagentModel", val);
						}}
					>
						<SelectTrigger className="h-9 text-sm font-mono max-w-xs">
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
	);
}
