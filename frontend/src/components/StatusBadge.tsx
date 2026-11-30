import {
  AlertCircle,
  CheckCircle2,
  Clock,
  HelpCircle,
  MinusCircle,
  Scale,
  XCircle,
} from "lucide-react";
import type { Translations } from "../i18n/en";
import type { ComparisonStatus, TermState } from "../types";

interface StatusBadgeProps {
  status: ComparisonStatus | TermState | "UNRESOLVED";
  t: Translations;
}

export function StatusBadge({ status, t }: StatusBadgeProps) {
  const label = t.statusLabels[status] || status;

  switch (status) {
    case "CONFIRMED":
      return (
        <span className="badge badge-confirmed">
          <CheckCircle2 size={16} aria-hidden="true" />
          <span>{label}</span>
        </span>
      );
    case "MATCH":
      return (
        <span className="badge badge-match">
          <CheckCircle2 size={16} aria-hidden="true" />
          <span>{label}</span>
        </span>
      );
    case "PROPOSED":
      return (
        <span className="badge badge-proposed">
          <Scale size={16} aria-hidden="true" />
          <span>{label}</span>
        </span>
      );
    case "MISMATCH":
    case "AWAITING_CORRECTION":
      return (
        <span className="badge badge-mismatch">
          <AlertCircle size={16} aria-hidden="true" />
          <span>{label}</span>
        </span>
      );
    case "VAGUE":
      return (
        <span className="badge badge-vague">
          <HelpCircle size={16} aria-hidden="true" />
          <span>{label}</span>
        </span>
      );
    case "MISSING":
    case "UNRESOLVED":
      return (
        <span className="badge badge-missing">
          <MinusCircle size={16} aria-hidden="true" />
          <span>{label}</span>
        </span>
      );
    case "NOT_AGREED":
      return (
        <span className="badge badge-not-agreed">
          <XCircle size={16} aria-hidden="true" />
          <span>{label}</span>
        </span>
      );
    default:
      return (
        <span className="badge badge-neutral">
          <Clock size={16} aria-hidden="true" />
          <span>{label}</span>
        </span>
      );
  }
}
