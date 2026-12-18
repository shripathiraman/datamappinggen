import { ArrowLeft } from "lucide-react";
import { Link, useSearchParams } from "react-router";
import { safeImpactReturnUrl } from "../routes";

/** Return the validated internal Impact report URL from `?from=...` when present. */
export function useImpactOrigin(): string | null {
  const [params] = useSearchParams();
  return safeImpactReturnUrl(params.get("from"));
}

/** Contextual "← Back to impact results" link shown when arriving from an Impact report. */
export function BackToImpact() {
  const origin = useImpactOrigin();
  if (!origin) return null;
  return (
    <div className="cat-back">
      <Link to={origin} className="cat-back__link">
        <ArrowLeft aria-hidden size={15} />
        Back to impact results
      </Link>
    </div>
  );
}
