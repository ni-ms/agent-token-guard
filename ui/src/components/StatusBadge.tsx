import { Badge } from "@/components/ui/badge"
import { IntegrationStatus } from "@/types/api"

interface StatusBadgeProps {
  status: IntegrationStatus
  className?: string
}

export function StatusBadge({ status, className }: StatusBadgeProps) {
  switch (status) {
    case "configured":
      return (
        <Badge variant="success" className={className}>
          CONFIGURED
        </Badge>
      )
    case "partial":
      return (
        <Badge variant="warning" className={className}>
          PARTIAL
        </Badge>
      )
    case "detected":
      return (
        <Badge variant="info" className={className}>
          DETECTED
        </Badge>
      )
    case "not_enforced":
      return (
        <Badge variant="warning" className={className}>
          NOT ENFORCED
        </Badge>
      )
    case "not_verified":
      return (
        <Badge variant="muted" className={className}>
          NOT VERIFIED
        </Badge>
      )
    case "not_installed":
      return (
        <Badge variant="destructive" className={className}>
          NOT INSTALLED
        </Badge>
      )
    case "not_detected":
    default:
      return (
        <Badge variant="secondary" className={className}>
          NOT DETECTED
        </Badge>
      )
  }
}
