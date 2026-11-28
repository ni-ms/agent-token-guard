export type IntegrationStatus =
	| "detected"
	| "configured"
	| "partial"
	| "not_installed"
	| "not_detected"
	| "not_enforced"
	| "not_verified";

export interface Integration {
	id: string;
	name: string;
	status: IntegrationStatus;
	detail: string;
	evidence: string[];
	capabilities: string[];
	limitations: string[];
}

export interface IntegrationsResponse {
	flagsPath: string;
	dashboardUrl: string;
	integrations: Integration[];
}

export interface Flags {
	blockTitleGeneration: boolean;
	skipCompactionLlm: boolean;
	stripSilentTurnReminders: boolean;
	clampMaxOutputTokens: boolean;
	maxOutputTokens: number;
	autoSpillA2aMessages: boolean;
	maxA2aChars: number;
	maxA2aLines: number;
	clampReasoningEffort: boolean;
	enforcedSubagentModel: "haiku" | "sonnet" | "opus";
	maxSubagentTurns: number;
	blockTranscriptPulls: boolean;
	blockBuiltInWebFetch: boolean;
}

export interface FlagsResponse {
	flags: Flags;
	descriptions: Record<string, string>;
	warning?: string | null;
}

export interface GuardEvent {
	timestamp?: string;
	source?: "opencode" | "claude" | string;
	event?: string;
	kind?: string;
	tool?: string;
	reason?: string;
	pid?: number;
	pluginId?: string;
	sessionID?: string;
	directory?: string;
	agent?: string;
	model?: string;
	[key: string]: unknown;
}

export interface EventsResponse {
	events: GuardEvent[];
}

export interface TraceAuditFinding {
	harness: string;
	category: string;
	detail: string;
	tokensSavedEstimate?: number;
}

export interface ReportResponse {
	flags: Flags;
	verification: {
		allPassed: boolean;
		checks: Array<{
			id: string;
			path: string;
			passed: boolean;
			detail: string;
		}>;
	};
	audit: {
		generatedAt: string;
		claudeCode: {
			fileCount: number;
			totalApiRequests: number;
			outputTokens: number;
			querySources: Record<string, number>;
			superfluousFindings: TraceAuditFinding[];
		};
		openCode: {
			sessions: unknown[];
			compactionCount: number;
			outputTokens: number;
			reasoningTokens: number;
			superfluousFindings: TraceAuditFinding[];
		};
		codex: {
			totalSessionFiles: number;
			recentSessionsAnalyzed: number;
			turnCount: number;
			outputTokens: number;
			conversationDetailMode: string;
			superfluousFindings: TraceAuditFinding[];
		};
		liveGuardEvents: GuardEvent[];
		allFindings: TraceAuditFinding[];
	};
}

export type SavingsRange = "7d" | "30d" | "90d" | "all";

export interface SavingsDay {
	date: string;
	tokens: number;
	usd: number;
	count: number;
	cumulativeTokens: number;
	cumulativeUsd: number;
}

export interface SavingsResponse {
	range: SavingsRange;
	estimated: boolean;
	prices: Record<string, number>;
	totals: { tokens: number; usd: number; events: number };
	daily: SavingsDay[];
	byGuard: Array<{
		guard: string;
		label: string;
		tokens: number;
		usd: number;
		count: number;
	}>;
	recent: Array<{
		timestamp: string;
		source: string;
		guard: string;
		summary: string;
		tokens: number;
		usd: number;
	}>;
}
