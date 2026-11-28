import * as React from "react";
import { Area, AreaChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@/components/ui/card";
import {
	type ChartConfig,
	ChartContainer,
	ChartTooltip,
	ChartTooltipContent,
} from "@/components/ui/chart";
import { Progress } from "@/components/ui/progress";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { fetchSavings } from "@/lib/api";
import { formatTokens, formatUsd, timeAgo } from "@/lib/format";
import type {
	Flags,
	Integration,
	SavingsRange,
	SavingsResponse,
} from "@/types/api";
import { TOGGLE_KEYS } from "./Policies";
import { StatusBadge } from "./StatusBadge";

type Metric = "usd" | "tokens";

const chartConfig = {
	value: { label: "Saved", color: "hsl(var(--chart-1))" },
} satisfies ChartConfig;

interface OverviewProps {
	flags: Flags | null;
	integrations: Integration[];
	refreshKey: number;
	onNavigate: (tab: string) => void;
}

export function Overview({
	flags,
	integrations,
	refreshKey,
	onNavigate,
}: OverviewProps) {
	const [range, setRange] = React.useState<SavingsRange>("30d");
	const [metric, setMetric] = React.useState<Metric>("usd");
	const [data, setData] = React.useState<SavingsResponse | null>(null);
	const [error, setError] = React.useState<string | null>(null);

	// biome-ignore lint/correctness/useExhaustiveDependencies: refreshKey re-fetches when the header Refresh is pressed
	React.useEffect(() => {
		let live = true;
		setError(null);
		fetchSavings(range)
			.then((d) => live && setData(d))
			.catch(
				(e: unknown) =>
					live && setError(e instanceof Error ? e.message : "Failed to load"),
			);
		return () => {
			live = false;
		};
	}, [range, refreshKey]);

	const guardsOn = flags ? TOGGLE_KEYS.filter((k) => flags[k]).length : 0;
	const guardsOff = flags ? TOGGLE_KEYS.filter((k) => !flags[k]) : [];
	const days = Math.max(1, data?.daily.length ?? 1);
	const fmt = metric === "usd" ? formatUsd : formatTokens;
	const series = (data?.daily ?? []).map((d) => ({
		date: d.date,
		value: metric === "usd" ? d.cumulativeUsd : d.cumulativeTokens,
	}));
	const maxGuard = Math.max(
		0,
		...(data?.byGuard ?? []).map((g) => (metric === "usd" ? g.usd : g.tokens)),
	);
	const rangeLabel =
		range === "all" ? "all time" : `last ${range.replace("d", " days")}`;

	return (
		<div className="space-y-4">
			{error && (
				<p role="alert" className="text-sm text-destructive">
					{error}
				</p>
			)}

			<div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
				<Kpi
					label={`Money saved · ${rangeLabel}`}
					value={data ? formatUsd(data.totals.usd) : "—"}
					hint={data ? `≈ ${formatUsd(data.totals.usd / days)} per day` : ""}
				/>
				<Kpi
					label="Tokens avoided"
					value={data ? formatTokens(data.totals.tokens) : "—"}
					hint="estimated, input + output"
				/>
				<Kpi
					label="Wasteful calls stopped"
					value={data ? data.totals.events.toLocaleString() : "—"}
					hint="titles, WebFetch, transcript pulls…"
				/>
				<Kpi
					label="Guards on"
					value={`${guardsOn} / ${TOGGLE_KEYS.length}`}
					hint={
						guardsOff.length
							? `${guardsOff.length} off — review in Policies`
							: "All guards active"
					}
				/>
			</div>

			<div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
				<Card className="lg:col-span-2">
					<CardHeader className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 space-y-0">
						<div>
							<CardTitle className="text-base">Savings over time</CardTitle>
							<CardDescription>
								Running total,{" "}
								{metric === "usd" ? "estimated $" : "estimated tokens"}
							</CardDescription>
						</div>
						<div className="flex flex-wrap gap-2">
							<ToggleGroup
								type="single"
								variant="outline"
								size="sm"
								value={metric}
								onValueChange={(v) => v && setMetric(v as Metric)}
								aria-label="Chart metric"
							>
								<ToggleGroupItem value="usd">$</ToggleGroupItem>
								<ToggleGroupItem value="tokens">Tokens</ToggleGroupItem>
							</ToggleGroup>
							<ToggleGroup
								type="single"
								variant="outline"
								size="sm"
								value={range}
								onValueChange={(v) => v && setRange(v as SavingsRange)}
								aria-label="Time range"
							>
								<ToggleGroupItem value="7d">7d</ToggleGroupItem>
								<ToggleGroupItem value="30d">30d</ToggleGroupItem>
								<ToggleGroupItem value="90d">90d</ToggleGroupItem>
								<ToggleGroupItem value="all">All</ToggleGroupItem>
							</ToggleGroup>
						</div>
					</CardHeader>
					<CardContent>
						{data && data.totals.events === 0 ? (
							<Empty text="No savings recorded in this range yet. They appear here as soon as a guard stops a call." />
						) : (
							<ChartContainer config={chartConfig} className="h-[260px] w-full">
								<AreaChart data={series} margin={{ left: 4, right: 8 }}>
									<CartesianGrid vertical={false} />
									<XAxis
										dataKey="date"
										tickLine={false}
										axisLine={false}
										minTickGap={32}
										tickFormatter={shortDate}
									/>
									<YAxis
										tickLine={false}
										axisLine={false}
										width={56}
										tickFormatter={(v: number) => fmt(v)}
									/>
									<ChartTooltip
										content={
											<ChartTooltipContent
												labelFormatter={(l) => shortDate(String(l))}
												formatter={(v) => (
													<span className="font-mono">{fmt(Number(v))}</span>
												)}
												hideIndicator
											/>
										}
									/>
									<Area
										dataKey="value"
										type="monotone"
										stroke="var(--color-value)"
										fill="var(--color-value)"
										fillOpacity={0.15}
										strokeWidth={2}
									/>
								</AreaChart>
							</ChartContainer>
						)}
					</CardContent>
				</Card>

				<Card>
					<CardHeader>
						<CardTitle className="text-base">Where savings come from</CardTitle>
						<CardDescription>By guard, {rangeLabel}</CardDescription>
					</CardHeader>
					<CardContent className="space-y-4">
						{(data?.byGuard ?? []).length === 0 && (
							<Empty text="Nothing yet." />
						)}
						{(data?.byGuard ?? []).map((g) => {
							const v = metric === "usd" ? g.usd : g.tokens;
							return (
								<div key={g.guard} className="space-y-1.5">
									<div className="flex justify-between gap-2 text-sm">
										<span className="truncate">{g.label}</span>
										<span className="text-muted-foreground tabular-nums">
											{fmt(v)}
										</span>
									</div>
									<Progress
										value={maxGuard ? (v / maxGuard) * 100 : 0}
										aria-label={`${g.label} share`}
									/>
								</div>
							);
						})}
					</CardContent>
				</Card>
			</div>

			<div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
				<Card className="lg:col-span-2">
					<CardHeader className="flex flex-row items-center justify-between space-y-0">
						<CardTitle className="text-base">Recent savings</CardTitle>
						<Button
							variant="ghost"
							size="sm"
							onClick={() => onNavigate("activity")}
						>
							View all activity →
						</Button>
					</CardHeader>
					<CardContent>
						{(data?.recent ?? []).length === 0 ? (
							<Empty text="No saving events yet." />
						) : (
							<Table>
								<TableHeader>
									<TableRow>
										<TableHead>What happened</TableHead>
										<TableHead className="hidden sm:table-cell">
											Where
										</TableHead>
										<TableHead className="text-right">Saved</TableHead>
									</TableRow>
								</TableHeader>
								<TableBody>
									{(data?.recent ?? []).slice(0, 6).map((r) => (
										<TableRow key={`${r.timestamp}-${r.guard}-${r.summary}`}>
											<TableCell>
												<div>{r.summary}</div>
												<div className="text-xs text-muted-foreground">
													{timeAgo(r.timestamp)}
												</div>
											</TableCell>
											<TableCell className="hidden sm:table-cell capitalize">
												{r.source === "claude"
													? "Claude Code"
													: r.source === "opencode"
														? "OpenCode"
														: r.source}
											</TableCell>
											<TableCell className="text-right tabular-nums text-muted-foreground">
												{r.tokens ? `${formatTokens(r.tokens)} tok · ` : ""}
												{formatUsd(r.usd)}
											</TableCell>
										</TableRow>
									))}
								</TableBody>
							</Table>
						)}
					</CardContent>
				</Card>

				<Card>
					<CardHeader className="flex flex-row items-center justify-between space-y-0">
						<CardTitle className="text-base">Harness health</CardTitle>
						<Button
							variant="ghost"
							size="sm"
							onClick={() => onNavigate("harnesses")}
						>
							Details →
						</Button>
					</CardHeader>
					<CardContent className="space-y-3">
						{integrations.map((i) => (
							<div
								key={i.id}
								className="flex items-center justify-between gap-2 text-sm"
							>
								<span className="truncate">{i.name}</span>
								<StatusBadge status={i.status} />
							</div>
						))}
					</CardContent>
				</Card>
			</div>

			<p className="text-xs text-muted-foreground">
				All savings are estimates from fixed per-call heuristics and default
				model prices (
				{data
					? Object.entries(data.prices)
							.map(([k, v]) => `${k} $${v}/M`)
							.join(", ")
					: "…"}
				). Override prices in ~/.config/opencode/token-guard-prices.json.
			</p>
		</div>
	);
}

function Kpi({
	label,
	value,
	hint,
}: {
	label: string;
	value: string;
	hint: string;
}) {
	return (
		<Card>
			<CardHeader className="p-5 pb-1">
				<CardDescription>{label}</CardDescription>
			</CardHeader>
			<CardContent className="p-5 pt-0">
				<div className="text-2xl font-bold tracking-tight tabular-nums">
					{value}
				</div>
				<p className="text-xs text-muted-foreground mt-1">{hint}</p>
			</CardContent>
		</Card>
	);
}

function Empty({ text }: { text: string }) {
	return (
		<div className="flex items-center justify-center text-center text-sm text-muted-foreground border border-dashed rounded-lg py-10 px-4">
			<Badge variant="outline" className="mr-2 font-normal">
				Empty
			</Badge>
			{text}
		</div>
	);
}

function shortDate(iso: string) {
	const d = new Date(`${iso}T00:00:00`);
	return Number.isNaN(d.getTime())
		? iso
		: d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
