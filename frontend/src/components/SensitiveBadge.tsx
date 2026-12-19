import { ShieldAlert } from "lucide-react";

/** US-2201: marks a field that holds personal or sensitive data (PII). */
export function SensitiveBadge({ compact = false }: { compact?: boolean }) {
  return (
    <span className={`tag tag--sensitive${compact ? " tag--sensitive-compact" : ""}`} title="Holds personal or sensitive data (PII)">
      <ShieldAlert aria-hidden size={12} />
      Sensitive
    </span>
  );
}
