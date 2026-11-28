import * as React from "react";
import type { Flags, Integration, GuardEvent } from "@/types/api";
import {
	fetchFlags,
	updateFlags,
	fetchIntegrations,
	fetchEvents,
} from "@/lib/api";
import { HarnessCoverage } from "@/components/HarnessCoverage";
import { GuardSwitches } from "@/components/GuardSwitches";
import { NumericLimits } from "@/components/NumericLimits";
import { ActivityLog } from "@/components/ActivityLog";
import { ThemeToggle } from "@/components/ThemeToggle";
import { ReportModal } from "@/components/ReportModal";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import {
	Shield,
	RefreshCw,
	AlertTriangle,
	CheckCircle2,
	Database,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";

export function App() {
	const saveInFlight = React.useRef(false);
	const [saving, setSaving] = React.useState(false);
	const [flags, setFlags] = React.useState<Flags | null>(null);
	const [descriptions, setDescriptions] = React.useState<
		Record<string, string>
	>({});
	const [warning, setWarning] = React.useState<string | null>(null);
	const [integrations, setIntegrations] = React.useState<Integration[]>([]);
	const [flagsPath, setFlagsPath] = React.useState<string>("");
	const [events, setEvents] = React.useState<GuardEvent[]>([]);
	const [loading, setLoading] = React.useState(true);
	const [refreshing, setRefreshing] = React.useState(false);
	const [error, setError] = React.useState<string | null>(null);
	const [toastMessage, setToastMessage] = React.useState<string | null>(null);

	const showToast = React.useCallback((msg: string) => {
		setToastMessage(msg);
		setTimeout(() => setToastMessage((m) => (m === msg ? null : m)), 3500);
	}, []);

	const loadData = React.useCallback(
		async (isManualRefresh = false) => {
			if (isManualRefresh) setRefreshing(true);
			else setLoading(true);
			setError(null);

			try {
				const [flagsRes, intRes, eventsRes] = await Promise.all([
					fetchFlags(),
					fetchIntegrations(),
					fetchEvents(),
				]);

				setFlags(flagsRes.flags);
				setDescriptions(flagsRes.descriptions);
				setWarning(flagsRes.warning || null);
				setIntegrations(intRes.integrations);
				setFlagsPath(intRes.flagsPath);
				setEvents(eventsRes.events);
				if (isManualRefresh) showToast("Dashboard telemetry refreshed");
			} catch (err: unknown) {
				setError(
					err instanceof Error ? err.message : "Failed to load dashboard data",
				);
			} finally {
				setLoading(false);
				setRefreshing(false);
			}
		},
		[showToast],
	);

	React.useEffect(() => {
		loadData();
	}, [loadData]);

	const handleToggleFlag = async (flagKey: keyof Flags, newValue: boolean) => {
		if (!flags) return;
		if (saveInFlight.current)
			throw new Error("Another policy update is saving. Try again.");
		saveInFlight.current = true;
		setSaving(true);
		const prevFlags = { ...flags };
		// Optimistic update
		setFlags({ ...flags, [flagKey]: newValue });

		try {
			const updated = await updateFlags({ [flagKey]: newValue });
			setFlags(updated.flags);
			showToast(`Updated ${flagKey} -> ${newValue ? "ENABLED" : "DISABLED"}`);
		} catch (err: unknown) {
			// Rollback
			setFlags(prevFlags);
			throw err;
		} finally {
			saveInFlight.current = false;
			setSaving(false);
		}
	};

	const handleSaveNumeric = async (partial: Partial<Flags>) => {
		if (!flags) return;
		if (saveInFlight.current)
			throw new Error("Another policy update is saving. Try again.");
		saveInFlight.current = true;
		setSaving(true);
		const prevFlags = { ...flags };
		setFlags({ ...flags, ...partial });

		try {
			const updated = await updateFlags(partial);
			setFlags(updated.flags);
			showToast("Updated limit thresholds");
		} catch (err: unknown) {
			setFlags(prevFlags);
			throw err;
		} finally {
			saveInFlight.current = false;
			setSaving(false);
		}
	};

	return (
		<div className="min-h-screen bg-background text-foreground flex flex-col">
			{/* Top Navigation */}
			<header className="border-b bg-card sticky top-0 z-40">
				<div className="max-w-6xl mx-auto px-4 sm:px-6 h-14 sm:h-16 flex items-center justify-between gap-2 sm:gap-4">
					<div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
						<div className="h-8 w-8 sm:h-9 sm:w-9 rounded-md border bg-muted flex items-center justify-center text-foreground shrink-0">
							<Shield className="h-4 w-4 sm:h-5 sm:w-5" />
						</div>
						<div className="min-w-0">
							<div className="flex items-center gap-1.5 sm:gap-2">
								<span className="font-semibold text-sm sm:text-base leading-none tracking-tight truncate">
									agent-token-guard
								</span>
								<Badge
									variant="outline"
									className="font-mono text-[10px] sm:text-xs font-normal px-1 py-0 sm:px-2"
								>
									v1.0
								</Badge>
							</div>
							<p className="text-xs text-muted-foreground hidden sm:block mt-1">
								Local token policy controls & multi-harness LLM firewall
							</p>
						</div>
					</div>

					<div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
						<ReportModal />
						<Button
							variant="outline"
							size="icon"
							className="h-8 w-8 sm:h-9 sm:w-9 text-muted-foreground hover:text-foreground"
							onClick={() => loadData(true)}
							disabled={refreshing || loading || saving}
							title="Refresh data"
						>
							<RefreshCw
								className={`h-3.5 w-3.5 sm:h-4 sm:w-4 ${refreshing ? "animate-spin" : ""}`}
							/>
						</Button>
						<ThemeToggle />
					</div>
				</div>
			</header>

			{/* Main Container */}
			<main className="flex-1 max-w-6xl w-full mx-auto p-4 sm:p-6 space-y-6">
				{/* Toast / Notification Bar */}
				{toastMessage && (
					<div
						role="status"
						aria-live="polite"
						className="rounded-lg border bg-card text-card-foreground px-4 py-3 text-sm shadow-sm flex items-center gap-3 animate-in fade-in slide-in-from-top-1"
					>
						<CheckCircle2 className="h-4 w-4 text-foreground shrink-0" />
						<span>{toastMessage}</span>
					</div>
				)}

				{/* Invalid Stored File Warning */}
				{warning && (
					<div className="rounded-lg border border-border bg-muted/40 p-4 text-sm flex items-start gap-3">
						<AlertTriangle className="h-4 w-4 shrink-0 text-muted-foreground mt-0.5" />
						<div>
							<p className="font-medium text-foreground">
								Configuration Warning
							</p>
							<p className="text-xs text-muted-foreground mt-0.5">{warning}</p>
						</div>
					</div>
				)}

				{/* Global Error Banner */}
				{error && (
					<div
						role="alert"
						className="rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive flex items-center justify-between gap-4"
					>
						<div className="flex items-center gap-2.5">
							<AlertTriangle className="h-4 w-4 shrink-0" />
							<span>{error}</span>
						</div>
						<Button
							size="sm"
							variant="outline"
							className="text-xs"
							onClick={() => loadData()}
						>
							Retry
						</Button>
					</div>
				)}

				{/* Flags Path Bar */}
				{flagsPath && (
					<div className="flex items-center justify-between text-xs text-muted-foreground font-mono bg-muted/30 px-3.5 py-2 rounded-lg border">
						<div className="flex items-center gap-2 truncate">
							<Database className="h-3.5 w-3.5 shrink-0" />
							<span>Store: {flagsPath}</span>
						</div>
						<span className="hidden sm:inline text-xs text-muted-foreground">
							Policies reload when adapter hooks run
						</span>
					</div>
				)}

				{/* Main Content Tabs */}
				{loading && !flags ? (
					<div className="flex flex-col items-center justify-center py-24 gap-3 text-muted-foreground">
						<RefreshCw className="h-6 w-6 animate-spin" />
						<span className="text-sm">
							Connecting to local agent-token-guard daemon...
						</span>
					</div>
				) : (
					<Tabs defaultValue="overview" className="space-y-6">
						<TabsList className="grid grid-cols-3 max-w-md">
							<TabsTrigger value="overview">Harness Coverage</TabsTrigger>
							<TabsTrigger value="switches">Guard Policies</TabsTrigger>
							<TabsTrigger value="activity">
								Audit Log ({events.length})
							</TabsTrigger>
						</TabsList>

						{/* TAB 1: OVERVIEW */}
						<TabsContent value="overview" className="space-y-6">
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
						<TabsContent value="switches" className="space-y-6">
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
			<footer className="border-t py-6 text-center text-xs text-muted-foreground mt-auto">
				<p>agent-token-guard • Local policy controls</p>
			</footer>
		</div>
	);
}
