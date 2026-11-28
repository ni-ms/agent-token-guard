import { AlertCircle, Loader2 } from "lucide-react";
import * as React from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { formatUsd } from "@/lib/format";
import type { Flags } from "@/types/api";
import { NumericLimits } from "./NumericLimits";

type ToggleKey = {
	[K in keyof Flags]: Flags[K] extends boolean ? K : never;
}[keyof Flags];

interface PolicyItem {
	key: ToggleKey;
	title: string;
	help: string;
	/** Which savings guard id this toggle feeds (for the "saved" badge). */
	savingsGuard?: string;
}

const SECTIONS: { title: string; desc: string; items: PolicyItem[] }[] = [
	{
		title: "Stop background LLM calls",
		desc: "Calls the harness makes on its own that you rarely need.",
		items: [
			{
				key: "blockTitleGeneration",
				title: "Don't generate chat titles",
				help: "Skips the extra LLM call used only to name a session.",
				savingsGuard: "blockTitleGeneration",
			},
			{
				key: "skipCompactionLlm",
				title: "Skip AI-written compaction summaries",
				help: "Compacts context with a short static note instead of paying for a summary.",
				savingsGuard: "skipCompactionLlm",
			},
			{
				key: "stripSilentTurnReminders",
				title: 'Remove "you\'ve been quiet" reminders',
				help: "Strips mid-turn system nudges that make agents write status updates.",
			},
		],
	},
	{
		title: "Keep agents from overspending",
		desc: "Limits on how big and how expensive agent work can get.",
		items: [
			{
				key: "clampReasoningEffort",
				title: "Cap reasoning effort and subagent model",
				help: "Child agents asking for high/max effort get medium; Claude Code subagents run on the model set in Limits below instead of inheriting Opus.",
				savingsGuard: "clampReasoningEffort",
			},
			{
				key: "clampMaxOutputTokens",
				title: "Limit reply length",
				help: "Applies the max output tokens limit below to every turn.",
			},
			{
				key: "autoSpillA2aMessages",
				title: "Shrink long agent-to-agent messages",
				help: "Long messages are saved to a file and replaced with a short preview plus the path.",
				savingsGuard: "autoSpillA2aMessages",
			},
		],
	},
	{
		title: "Block expensive tools",
		desc: "Tools that quietly pull a lot of tokens into context.",
		items: [
			{
				key: "blockBuiltInWebFetch",
				title: "Block built-in WebFetch",
				help: "WebFetch adds a hidden summarisation call per page. Agents fall back to curl.",
				savingsGuard: "blockBuiltInWebFetch",
			},
			{
				key: "blockTranscriptPulls",
				title: "Block full transcript pulls",
				help: "Stops agents copying another agent's whole conversation into their context.",
				savingsGuard: "blockTranscriptPulls",
			},
		],
	},
];

export const TOGGLE_KEYS: ToggleKey[] = SECTIONS.flatMap((s) =>
	s.items.map((i) => i.key),
);

const PRESETS: { id: string; label: string; flags: Partial<Flags> }[] = [
	{
		id: "light",
		label: "Light",
		flags: {
			blockTitleGeneration: true,
			skipCompactionLlm: false,
			stripSilentTurnReminders: true,
			clampReasoningEffort: false,
			clampMaxOutputTokens: false,
			autoSpillA2aMessages: false,
			blockBuiltInWebFetch: false,
			blockTranscriptPulls: true,
		},
	},
	{
		id: "balanced",
		label: "Balanced",
		flags: {
			blockTitleGeneration: true,
			skipCompactionLlm: false,
			stripSilentTurnReminders: true,
			clampReasoningEffort: true,
			clampMaxOutputTokens: true,
			autoSpillA2aMessages: true,
			blockBuiltInWebFetch: true,
			blockTranscriptPulls: true,
		},
	},
	{
		id: "max",
		label: "Max savings",
		flags: {
			blockTitleGeneration: true,
			skipCompactionLlm: true,
			stripSilentTurnReminders: true,
			clampReasoningEffort: true,
			clampMaxOutputTokens: true,
			autoSpillA2aMessages: true,
			blockBuiltInWebFetch: true,
			blockTranscriptPulls: true,
			enforcedSubagentModel: "haiku",
		},
	},
];

interface PoliciesProps {
	flags: Flags;
	disabled?: boolean;
	savedByGuard: Record<string, number>;
	onToggle: (key: keyof Flags, value: boolean) => Promise<void>;
	onSave: (partial: Partial<Flags>) => Promise<void>;
}

export function Policies({
	flags,
	disabled,
	savedByGuard,
	onToggle,
	onSave,
}: PoliciesProps) {
	const [pending, setPending] = React.useState<Record<string, boolean>>({});
	const [errors, setErrors] = React.useState<Record<string, string | null>>({});
	const [presetError, setPresetError] = React.useState<string | null>(null);

	const activePreset = PRESETS.find((p) =>
		Object.entries(p.flags).every(([k, v]) => flags[k as keyof Flags] === v),
	)?.id;

	const toggle = async (key: ToggleKey) => {
		setPending((p) => ({ ...p, [key]: true }));
		setErrors((e) => ({ ...e, [key]: null }));
		try {
			await onToggle(key, !flags[key]);
		} catch (err: unknown) {
			setErrors((e) => ({
				...e,
				[key]: err instanceof Error ? err.message : "Failed to save",
			}));
		} finally {
			setPending((p) => ({ ...p, [key]: false }));
		}
	};

	const applyPreset = async (partial: Partial<Flags>) => {
		setPresetError(null);
		try {
			await onSave(partial);
		} catch (err: unknown) {
			setPresetError(err instanceof Error ? err.message : "Failed to save");
		}
	};

	return (
		<div className="space-y-6">
			<Card>
				<CardHeader>
					<CardTitle className="text-base">Start from a preset</CardTitle>
					<CardDescription>
						Pick a level, then fine-tune individual guards below.
					</CardDescription>
				</CardHeader>
				<CardContent className="flex flex-wrap items-center gap-2">
					{PRESETS.map((p) => (
						<Button
							key={p.id}
							variant={activePreset === p.id ? "default" : "outline"}
							disabled={disabled}
							aria-pressed={activePreset === p.id}
							onClick={() => applyPreset(p.flags)}
						>
							{p.label}
							{p.id === "balanced" && (
								<span className="ml-1 opacity-70">(recommended)</span>
							)}
						</Button>
					))}
					{!activePreset && <Badge variant="secondary">Custom</Badge>}
					{presetError && (
						<p className="w-full text-sm text-destructive">
							Save failed: {presetError}
						</p>
					)}
				</CardContent>
			</Card>

			{SECTIONS.map((section) => (
				<Card key={section.title}>
					<CardHeader className="pb-2">
						<CardTitle className="text-base">{section.title}</CardTitle>
						<CardDescription>{section.desc}</CardDescription>
					</CardHeader>
					<CardContent className="divide-y">
						{section.items.map((item) => {
							const on = Boolean(flags[item.key]);
							const saved = item.savingsGuard
								? savedByGuard[item.savingsGuard]
								: undefined;
							return (
								<div
									key={item.key}
									className="flex items-center justify-between gap-4 py-4 first:pt-1 last:pb-1"
								>
									<div className="min-w-0 space-y-1">
										<div className="flex flex-wrap items-center gap-2">
											<span className="text-sm font-medium">{item.title}</span>
											{saved ? (
												<Badge variant="secondary" className="font-normal">
													saved {formatUsd(saved)}
												</Badge>
											) : null}
										</div>
										<p className="text-sm text-muted-foreground">{item.help}</p>
										<p className="font-mono text-xs text-muted-foreground">
											{item.key}
										</p>
										{errors[item.key] && (
											<p className="flex items-center gap-1.5 text-xs font-medium text-destructive">
												<AlertCircle className="h-3.5 w-3.5" />
												Save failed: {errors[item.key]} (reverted)
											</p>
										)}
									</div>
									<div className="flex shrink-0 items-center gap-2">
										{pending[item.key] && (
											<Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
										)}
										<Switch
											checked={on}
											disabled={disabled || pending[item.key]}
											onCheckedChange={() => toggle(item.key)}
											aria-label={item.title}
										/>
									</div>
								</div>
							);
						})}
					</CardContent>
				</Card>
			))}

			<NumericLimits flags={flags} onSave={onSave} disabled={disabled} />
		</div>
	);
}
