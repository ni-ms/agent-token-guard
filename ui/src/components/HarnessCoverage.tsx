import * as React from "react";
import type { Integration } from "@/types/api";
import {
	CardHeader,
	CardTitle,
	CardDescription,
	CardContent,
} from "@/components/ui/card";
import { StatusBadge } from "./StatusBadge";
import {
	AlertTriangle,
	CheckCircle2,
	Info,
	ChevronRight,
	Layers,
	ShieldAlert,
	Cpu,
} from "lucide-react";
import {
	Dialog,
	DialogContent,
	DialogHeader,
	DialogTitle,
	DialogDescription,
} from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";

interface HarnessCoverageProps {
	integrations: Integration[];
	flagsPath?: string;
	dashboardUrl?: string;
}

export function HarnessCoverage({ integrations }: HarnessCoverageProps) {
	const [selectedIntegration, setSelectedIntegration] =
		React.useState<Integration | null>(null);

	return (
		<div className="space-y-6">
			{/* Notice Banner */}
			<div className="flex items-center gap-2.5 text-sm text-muted-foreground bg-muted/40 px-4 py-3 rounded-lg border">
				<Info className="h-4 w-4 text-muted-foreground shrink-0" />
				<span>
					Coverage depends on each chat’s harness. Select any harness card below
					for exact capabilities and limitations.
				</span>
			</div>

			<div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
				{integrations.map((item) => (
					<button
						type="button"
						aria-label={`View ${item.name} coverage`}
						key={item.id}
						className="text-left rounded-xl border bg-card text-card-foreground shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring flex flex-col justify-between hover:bg-accent/40 transition-colors cursor-pointer"
						onClick={() => setSelectedIntegration(item)}
					>
						<CardHeader className="p-5 pb-3">
							<div className="flex items-center justify-between gap-2">
								<div className="flex items-center gap-2.5">
									<div className="p-2 rounded-md bg-muted text-muted-foreground">
										{item.id === "traycer" && <Layers className="h-4 w-4" />}
										{item.id === "opencode" && <Cpu className="h-4 w-4" />}
										{item.id === "claude" && (
											<ShieldAlert className="h-4 w-4" />
										)}
										{item.id === "codex" && <Info className="h-4 w-4" />}
										{item.id === "proxy" && <ShieldAlert className="h-4 w-4" />}
									</div>
									<CardTitle className="text-base font-semibold">
										{item.name}
									</CardTitle>
								</div>
								<StatusBadge status={item.status} />
							</div>
							<CardDescription className="text-sm mt-2 line-clamp-2">
								{item.detail}
							</CardDescription>
						</CardHeader>

						<CardContent className="p-5 pt-0 text-sm space-y-3">
							<div>
								<div className="text-xs font-medium text-muted-foreground mb-1.5">
									Capabilities ({item.capabilities.length})
								</div>
								<div className="flex flex-wrap gap-1.5">
									{item.capabilities.slice(0, 3).map((cap) => (
										<Badge
											key={cap}
											variant="secondary"
											className="font-mono text-xs font-normal"
										>
											{cap}
										</Badge>
									))}
									{item.capabilities.length > 3 && (
										<span className="text-xs text-muted-foreground self-center ml-0.5">
											+{item.capabilities.length - 3} more
										</span>
									)}
								</div>
							</div>

							{item.evidence && item.evidence.length > 0 && (
								<div className="pt-2 border-t text-xs text-muted-foreground flex items-center justify-between">
									<span className="truncate">Evidence: {item.evidence[0]}</span>
									<ChevronRight className="h-3.5 w-3.5 text-muted-foreground shrink-0 ml-1" />
								</div>
							)}
						</CardContent>
					</button>
				))}
			</div>

			{/* Details Dialog */}
			<Dialog
				open={!!selectedIntegration}
				onOpenChange={(open) => !open && setSelectedIntegration(null)}
			>
				{selectedIntegration && (
					<DialogContent className="max-w-lg">
						<DialogHeader>
							<div className="flex items-center justify-between gap-3 pr-6">
								<DialogTitle className="text-lg font-semibold flex items-center gap-2">
									{selectedIntegration.name}
									<StatusBadge status={selectedIntegration.status} />
								</DialogTitle>
							</div>
							<DialogDescription className="text-sm pt-1">
								{selectedIntegration.detail}
							</DialogDescription>
						</DialogHeader>

						<div className="space-y-4 pt-2 text-sm">
							<div>
								<h4 className="text-sm font-medium text-foreground mb-2">
									Capabilities & Coverage
								</h4>
								<ul className="space-y-1.5">
									{selectedIntegration.capabilities.map((c) => (
										<li key={c} className="flex items-start gap-2 text-sm">
											<CheckCircle2 className="h-4 w-4 text-muted-foreground shrink-0 mt-0.5" />
											<span>{c}</span>
										</li>
									))}
								</ul>
							</div>

							<div>
								<h4 className="text-sm font-medium text-foreground mb-2">
									Limitations & Boundaries
								</h4>
								<ul className="space-y-1.5">
									{selectedIntegration.limitations.map((lim) => (
										<li
											key={lim}
											className="flex items-start gap-2 text-sm text-muted-foreground"
										>
											<AlertTriangle className="h-4 w-4 text-muted-foreground shrink-0 mt-0.5" />
											<span>{lim}</span>
										</li>
									))}
								</ul>
							</div>

							{selectedIntegration.evidence &&
								selectedIntegration.evidence.length > 0 && (
									<div>
										<h4 className="text-sm font-medium text-foreground mb-2">
											Audit Log Evidence
										</h4>
										<div className="bg-muted/50 p-3 rounded-md font-mono text-xs space-y-1 overflow-x-auto max-h-36 border">
											{selectedIntegration.evidence.map((ev) => (
												<div
													key={ev}
													className="text-foreground/90 leading-normal"
												>
													• {ev}
												</div>
											))}
										</div>
									</div>
								)}
						</div>
					</DialogContent>
				)}
			</Dialog>
		</div>
	);
}
