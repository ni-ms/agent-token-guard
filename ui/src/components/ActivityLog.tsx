import * as React from "react";
import type { GuardEvent } from "@/types/api";
import {
	Card,
	CardHeader,
	CardTitle,
	CardDescription,
	CardContent,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { RotateCw, Search, ShieldCheck } from "lucide-react";

interface ActivityLogProps {
	events: GuardEvent[];
	loading: boolean;
	onRefresh: () => void;
}

export function ActivityLog({ events, loading, onRefresh }: ActivityLogProps) {
	const [filter, setFilter] = React.useState("");
	const [sourceFilter, setSourceFilter] = React.useState<string>("all");

	const filteredEvents = React.useMemo(() => {
		return events.filter((e) => {
			if (sourceFilter !== "all" && e.source !== sourceFilter) return false;
			if (!filter) return true;
			const query = filter.toLowerCase();
			const str =
				`${e.event || ""} ${e.tool || ""} ${e.reason || ""} ${e.kind || ""} ${e.source || ""}`.toLowerCase();
			return str.includes(query);
		});
	}, [events, filter, sourceFilter]);

	return (
		<Card>
			<CardHeader className="p-6 pb-4">
				<div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
					<div>
						<CardTitle className="text-base font-semibold flex items-center gap-2">
							<ShieldCheck className="h-4 w-4" />
							Guard Activity & Audit Log
						</CardTitle>
						<CardDescription className="text-sm mt-0.5">
							Live intercepted calls and hook evaluations ({events.length}{" "}
							recorded events)
						</CardDescription>
					</div>
					<Button
						size="sm"
						variant="outline"
						className="h-9 gap-2 text-xs self-start sm:self-auto"
						onClick={onRefresh}
						disabled={loading}
					>
						<RotateCw
							className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
						/>
						Refresh
					</Button>
				</div>

				{/* Filter bar */}
				<div className="flex flex-wrap items-center gap-2 pt-3">
					<div className="relative flex-1 min-w-[200px]">
						<Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
						<Input
							placeholder="Filter by event, tool, or details..."
							value={filter}
							onChange={(e) => setFilter(e.target.value)}
							className="h-9 pl-9 text-sm"
						/>
					</div>
					<div className="flex items-center gap-1.5">
						{["all", "opencode", "claude"].map((src) => (
							<Button
								key={src}
								size="sm"
								variant={sourceFilter === src ? "default" : "secondary"}
								className="h-9 text-xs px-3 capitalize"
								onClick={() => setSourceFilter(src)}
							>
								{src}
							</Button>
						))}
					</div>
				</div>
			</CardHeader>

			<CardContent className="p-6 pt-0">
				{filteredEvents.length === 0 ? (
					<div className="text-center py-12 text-sm text-muted-foreground border border-dashed rounded-lg">
						No events match the current filter.
					</div>
				) : (
					<div className="divide-y divide-border max-h-[480px] overflow-y-auto pr-1">
						{filteredEvents.map((e) => {
							const eventKey = `${e.timestamp || ""}-${e.source || ""}-${e.event || ""}-${e.tool || ""}-${e.pid || ""}`;
							const isAllowed =
								(e.event || "").includes("allowed") ||
								(e.event || "").includes("dispatched") ||
								(e.event || "").includes("loaded");
							const isBlocked =
								(e.event || "").includes("blocked") ||
								(e.event || "").includes("rejected") ||
								(e.event || "").includes("short_circuit");

							return (
								<div
									key={eventKey}
									className="py-3 text-sm flex flex-col gap-1.5"
								>
									<div className="flex items-center justify-between gap-2">
										<div className="flex items-center gap-2 font-mono">
											<span className="text-xs text-muted-foreground">
												{e.timestamp
													? new Date(e.timestamp).toLocaleTimeString()
													: "--:--:--"}
											</span>
											<Badge
												variant="outline"
												className="text-xs uppercase font-mono font-normal"
											>
												{e.source || "harness"}
											</Badge>
											<span className="font-semibold text-foreground text-sm">
												{e.event || "event"}
											</span>
										</div>

										<div>
											{isBlocked ? (
												<Badge
													variant="destructive"
													className="text-xs font-medium"
												>
													BLOCKED
												</Badge>
											) : isAllowed ? (
												<Badge
													variant="outline"
													className="text-xs font-medium"
												>
													PERMITTED
												</Badge>
											) : (
												<Badge
													variant="secondary"
													className="text-xs font-medium"
												>
													INFO
												</Badge>
											)}
										</div>
									</div>

									<div className="font-mono text-xs text-muted-foreground flex flex-wrap gap-x-4 gap-y-1">
										{e.tool && (
											<span>
												tool: <code className="text-foreground">{e.tool}</code>
											</span>
										)}
										{e.kind && (
											<span>
												kind: <code className="text-foreground">{e.kind}</code>
											</span>
										)}
										{e.reason && (
											<span>
												reason:{" "}
												<code className="text-foreground">{e.reason}</code>
											</span>
										)}
										{e.pid && <span>pid: {e.pid}</span>}
										{e.pluginId && <span>plugin: {e.pluginId}</span>}
										{e.model && (
											<span>
												model:{" "}
												<code className="text-foreground">{e.model}</code>
											</span>
										)}
										{e.agent && <span>agent: {e.agent}</span>}
									</div>
								</div>
							);
						})}
					</div>
				)}
			</CardContent>
		</Card>
	);
}
