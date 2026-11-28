import { Badge } from "@/components/ui/badge";
import type { IntegrationStatus } from "@/types/api";
import { cn } from "@/lib/utils";

interface StatusBadgeProps {
	status: IntegrationStatus;
	className?: string;
}

export function StatusBadge({ status, className }: StatusBadgeProps) {
	switch (status) {
		case "configured":
			return (
				<Badge variant="default" className={cn("font-medium", className)}>
					CONFIGURED
				</Badge>
			);
		case "partial":
			return (
				<Badge variant="secondary" className={cn("font-medium", className)}>
					PARTIAL
				</Badge>
			);
		case "detected":
			return (
				<Badge variant="secondary" className={cn("font-medium", className)}>
					DETECTED
				</Badge>
			);
		case "not_enforced":
			return (
				<Badge variant="outline" className={cn("font-medium", className)}>
					NOT ENFORCED
				</Badge>
			);
		case "not_verified":
			return (
				<Badge
					variant="outline"
					className={cn("text-muted-foreground font-normal", className)}
				>
					NOT VERIFIED
				</Badge>
			);
		case "not_installed":
			return (
				<Badge variant="destructive" className={cn("font-medium", className)}>
					NOT INSTALLED
				</Badge>
			);
		default:
			return (
				<Badge
					variant="outline"
					className={cn("text-muted-foreground font-normal", className)}
				>
					NOT DETECTED
				</Badge>
			);
	}
}
