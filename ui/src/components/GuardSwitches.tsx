import * as React from "react";
import type { Flags } from "@/types/api";
import {
	Card,
	CardHeader,
	CardTitle,
	CardDescription,
	CardContent,
} from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Loader2, AlertCircle } from "lucide-react";

interface GuardSwitchesProps {
	flags: Flags;
	disabled?: boolean;
	descriptions: Record<string, string>;
	onToggle: (flagKey: keyof Flags, newValue: boolean) => Promise<void>;
}

interface FlagGroup {
	id: string;
	name: string;
	desc: string;
	keys: (keyof Flags)[];
}

const GROUPS: FlagGroup[] = [
	{
		id: "auxiliary",
		name: "Auxiliary & Maintenance LLM Calls",
		desc: "Suppress non-essential background token drains (e.g. session title generation, compaction summaries)",
		keys: [
			"blockTitleGeneration",
			"skipCompactionLlm",
			"stripSilentTurnReminders",
		],
	},
	{
		id: "a2a",
		name: "Agent-to-Agent & Multi-Turn Controls",
		desc: "Clamp messaging payloads and autonomous subagent execution depth",
		keys: [
			"autoSpillA2aMessages",
			"clampReasoningEffort",
			"clampMaxOutputTokens",
		],
	},
	{
		id: "context",
		name: "Context & Tool Interception",
		desc: "Block repetitive context pollution and expensive tool wrappers",
		keys: ["blockTranscriptPulls", "blockBuiltInWebFetch"],
	},
];

export function GuardSwitches({
	flags,
	descriptions,
	onToggle,
	disabled,
}: GuardSwitchesProps) {
	// Optimistic pending state and error tracking per key
	const [pendingKeys, setPendingKeys] = React.useState<Record<string, boolean>>(
		{},
	);
	const [errorKeys, setErrorKeys] = React.useState<
		Record<string, string | null>
	>({});

	const handleToggle = async (key: keyof Flags, currentVal: boolean) => {
		const newVal = !currentVal;
		setPendingKeys((prev) => ({ ...prev, [key]: true }));
		setErrorKeys((prev) => ({ ...prev, [key]: null }));

		try {
			await onToggle(key, newVal);
		} catch (err: unknown) {
			setErrorKeys((prev) => ({
				...prev,
				[key]: err instanceof Error ? err.message : "Failed to toggle",
			}));
		} finally {
			setPendingKeys((prev) => ({ ...prev, [key]: false }));
		}
	};

	return (
		<div className="space-y-6">
			{GROUPS.map((group) => (
				<Card key={group.id}>
					<CardHeader className="p-6 pb-3">
						<CardTitle className="text-base font-semibold">
							{group.name}
						</CardTitle>
						<CardDescription className="text-sm">{group.desc}</CardDescription>
					</CardHeader>
					<CardContent className="p-6 pt-0 divide-y divide-border">
						{group.keys.map((key) => {
							const isEnabled = Boolean(flags[key]);
							const isPending = Boolean(pendingKeys[key]);
							const error = errorKeys[key];
							const desc = descriptions[key] || "Enforce token saving policy";

							return (
								<div
									key={key}
									className="flex items-center justify-between py-3.5 first:pt-1 last:pb-1 gap-4"
								>
									<div className="space-y-1 min-w-0 pr-2">
										<div className="flex items-center gap-2">
											<span className="font-mono text-sm font-medium text-foreground">
												{key}
											</span>
										</div>
										<p className="text-sm text-muted-foreground leading-normal">
											{desc}
										</p>
										{error && (
											<p className="text-xs text-destructive flex items-center gap-1.5 font-medium mt-1">
												<AlertCircle className="h-3.5 w-3.5 shrink-0" />
												Save failed: {error} (reverted)
											</p>
										)}
									</div>

									<div className="flex items-center gap-2 shrink-0">
										{isPending && (
											<Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
										)}
										<Switch
											checked={isEnabled}
											disabled={disabled || isPending}
											onCheckedChange={() => handleToggle(key, isEnabled)}
											aria-label={`Toggle ${key}`}
										/>
									</div>
								</div>
							);
						})}
					</CardContent>
				</Card>
			))}
		</div>
	);
}
