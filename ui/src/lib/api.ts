import type {
	EventsResponse,
	Flags,
	FlagsResponse,
	IntegrationsResponse,
	ReportResponse,
	SavingsRange,
	SavingsResponse,
} from "@/types/api";

export async function fetchFlags(): Promise<FlagsResponse> {
	const res = await fetch("/api/flags");
	if (!res.ok) {
		throw new Error(`Failed to load flags: HTTP ${res.status}`);
	}
	return res.json();
}

export async function updateFlags(
	partialFlags: Partial<Flags>,
): Promise<{ ok: boolean; flags: Flags }> {
	const res = await fetch("/api/flags", {
		method: "POST",
		headers: {
			"content-type": "application/json",
		},
		body: JSON.stringify(partialFlags),
	});
	const data = await res.json();
	if (!res.ok || !data.ok) {
		throw new Error(data.error || `Failed to update flags: HTTP ${res.status}`);
	}
	return data;
}

export async function fetchIntegrations(): Promise<IntegrationsResponse> {
	const res = await fetch("/api/integrations");
	if (!res.ok) {
		throw new Error(`Failed to load integrations: HTTP ${res.status}`);
	}
	return res.json();
}

export async function fetchEvents(): Promise<EventsResponse> {
	const res = await fetch("/api/events");
	if (!res.ok) {
		throw new Error(`Failed to load guard events: HTTP ${res.status}`);
	}
	return res.json();
}

export async function fetchReport(): Promise<ReportResponse> {
	const res = await fetch("/api/report");
	if (!res.ok) {
		throw new Error(`Failed to load full trace report: HTTP ${res.status}`);
	}
	return res.json();
}

export async function fetchSavings(
	range: SavingsRange = "30d",
): Promise<SavingsResponse> {
	const res = await fetch(`/api/savings?range=${range}`);
	if (!res.ok) {
		throw new Error(`Failed to load savings: HTTP ${res.status}`);
	}
	return res.json();
}
