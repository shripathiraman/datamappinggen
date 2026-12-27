import { useState } from "react";

interface Props {
  label: string;
  /** Accessible name, when the label alone doesn't say what it acts on. */
  ariaLabel?: string;
  className?: string;
  /** Asked in place of the button, before anything happens. */
  question: string;
  confirmLabel: string;
  disabled: boolean;
  onConfirm: () => Promise<unknown>;
}

/** BUG-233: a button whose action takes effect at once, so it asks first. */
export function ConfirmButton({ label, ariaLabel, className = "btn btn--secondary btn--sm", question, confirmLabel, disabled, onConfirm }: Props) {
  // "asked" is the button again, after its question: the focus goes back to it.
  const [step, setStep] = useState<"idle" | "asking" | "asked">("idle");

  if (step !== "asking") {
    return (
      <button type="button" className={className} aria-label={ariaLabel} disabled={disabled} autoFocus={step === "asked"} onClick={() => setStep("asking")}>
        {label}
      </button>
    );
  }
  return (
    <div className="confirm" role="group" aria-label={question}>
      <p>{question}</p>
      <div className="actions actions--start">
        <button type="button" className="btn btn--secondary btn--sm" disabled={disabled} autoFocus onClick={() => setStep("asked")}>
          Cancel
        </button>
        <button type="button" className="btn btn--danger btn--sm" disabled={disabled} onClick={() => void onConfirm().then(() => setStep("asked"))}>
          {confirmLabel}
        </button>
      </div>
    </div>
  );
}
