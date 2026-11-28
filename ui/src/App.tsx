import { AlertTriangle, CheckCircle2, RefreshCw, Shield } from "lucide-react";
import * as React from "react";
import { ActivityLog } from "@/components/ActivityLog";
import { HarnessCoverage } from "@/components/HarnessCoverage";
import { Overview } from "@/components/Overview";
import { Policies } from "@/components/Policies";
import { ReportModal } from "@/components/ReportModal";
import { ThemeToggle } from "@/components/ThemeToggle";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
	fetchEvents,
	fetchFlags,
	fetchIntegrations,
	fetchSavings,
	updateFlags,
} from "@/lib/api";
import type { Flags, GuardEvent, Integration } from "@/types/api";

export function App() {
	const saveInFlight = React.useRef(false);
	const [saving, setSaving] = React.useState(false);
	const [flags, setFlags] = React.useState<Flags | null>(null);
	const [warning, setWarning] = React.useState<string | null>(null);
	const [integrations, setIntegrations] = React.useState<Integration[]>([]);
	const [flagsPath, setFlagsPath] = React.useState<string>("");
	const [events, setEvents] = React.useState<GuardEvent[]>([]);
	const [loading, setLoading] = React.useState(true);
	const [refreshing, setRefreshing] = React.useState(false);
	const [error, setError] = React.useState<string | null>(null);
	const [tab, setTab] = React.useState("overview");
	const [refreshKey, setRefreshKey] = React.useState(0);
	const [savedByGuard, setSavedByGuard] = React.useState<
		Record<string, number>
	>({});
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
				const [flagsRes, intRes, eventsRes, savingsRes] = await Promise.all([
					fetchFlags(),
					fetchIntegrations(),
					fetchEvents(),
					fetchSavings("all").catch(() => null),
				]);
				if (savingsRes) {
					const map: Record<string, number> = {};
					for (const g of savingsRes.byGuard) {
						// Subagent model downgrades are part of the reasoning/subagent guard.
						const key =
							g.guard === "enforcedSubagentModel"
								? "clampReasoningEffort"
								: g.guard;
						map[key] = (map[key] || 0) + g.usd;
					}
					setSavedByGuard(map);
				}
				setRefreshKey((k) => k + 1);

				setFlags(flagsRes.flags);
				setWarning(flagsRes.warning || null);
				setIntegrations(intRes.integrations);
				setFlagsPath(intRes.flagsPath);
				setEvents(eventsRes.events);
				if (isManualRefresh) showToast("Dashboard refreshed");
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
			showToast(`${newValue ? "Turned on" : "Turned off"}: ${flagKey}`);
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
			showToast("Policy saved");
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
									Token Guard
								</span>
								<Badge
									variant="outline"
									className="font-mono text-[10px] sm:text-xs font-normal px-1 py-0 sm:px-2"
								>
									v1.0
								</Badge>
							</div>
							<p className="text-xs text-muted-foreground hidden sm:block mt-1">
								See what your agents save, and control what they spend
							</p>
						</div>
					</div>

					<div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
						{integrations.length > 0 && (
							<Badge
								variant="outline"
								className="hidden md:inline-flex font-normal"
							>
								Protecting{" "}
								{
									integrations.filter((i) =>
										["configured", "partial"].includes(i.status),
									).length
								}{" "}
								of {integrations.length} harnesses
							</Badge>
						)}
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

				{/* Main Content Tabs */}
				{loading && !flags ? (
					<div className="flex flex-col items-center justify-center py-24 gap-3 text-muted-foreground">
						<RefreshCw className="h-6 w-6 animate-spin" />
						<span className="text-sm">
							Connecting to local agent-token-guard daemon...
						</span>
					</div>
				) : (
					<Tabs value={tab} onValueChange={setTab} className="space-y-6">
						<TabsList className="grid w-full grid-cols-4 sm:inline-grid sm:w-auto">
							<TabsTrigger value="overview">Overview</TabsTrigger>
							<TabsTrigger value="policies">Policies</TabsTrigger>
							<TabsTrigger value="harnesses">Harnesses</TabsTrigger>
							<TabsTrigger value="activity">Activity</TabsTrigger>
						</TabsList>

						<TabsContent value="overview">
							<Overview
								flags={flags}
								integrations={integrations}
								refreshKey={refreshKey}
								onNavigate={setTab}
							/>
						</TabsContent>

						<TabsContent value="policies">
							{flags && (
								<Policies
									flags={flags}
									disabled={saving}
									savedByGuard={savedByGuard}
									onToggle={handleToggleFlag}
									onSave={handleSaveNumeric}
								/>
							)}
						</TabsContent>

						<TabsContent value="harnesses">
							<HarnessCoverage
								integrations={integrations}
								flagsPath={flagsPath}
							/>
						</TabsContent>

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
				<p className="font-mono break-all px-4">
					{flagsPath ? `Settings file: ${flagsPath}` : "agent-token-guard"}
				</p>
			</footer>
		</div>
	);
}
