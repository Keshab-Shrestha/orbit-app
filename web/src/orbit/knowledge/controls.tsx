// Small form controls for the Memory, Brain, Skills and Plugins pages. Tokens only, visible focus.
import { useId, useState, type ReactNode } from "react";

import { Button } from "../../components/ui/button";
import { Switch as UiSwitch } from "../../components/ui/switch";
import { cn } from "../../lib/utils";

export { SelectBox, TextArea, TextInput } from "../ui/fields";

const FOCUS = "outline-none focus-visible:ring-2 focus-visible:ring-[var(--orbit-fg)]";

/** The one caption wrapper. Pass `htmlFor` and plain children, or a render function that receives a generated id. */
export function Field({
  label,
  htmlFor,
  hint,
  error,
  children,
}: {
  readonly label: string;
  /** The id of the control, when the caller sets it. Without it the field makes an id. */
  readonly htmlFor?: string | undefined;
  readonly hint?: string | undefined;
  /** A problem with the value. Shown in the danger colour and announced. */
  readonly error?: string | undefined;
  /** Receives the id to put on the input, or is plain content when `htmlFor` is set. */
  readonly children: ReactNode | ((id: string) => ReactNode);
}) {
  const generatedId = useId();
  const id = htmlFor ?? generatedId;
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-[length:var(--orbit-text-caption)] font-medium text-[var(--orbit-fg-2)]">
        {label}
      </label>
      {typeof children === "function" ? children(id) : children}
      {error ? (
        <p role="alert" className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-danger)]">
          {error}
        </p>
      ) : null}
      {hint ? (
        <p className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-3)]">{hint}</p>
      ) : null}
    </div>
  );
}

/** A filter chip button. It shows a count and is pressed or not. */
export function FilterChip({
  label,
  count,
  pressed,
  onClick,
}: {
  readonly label: string;
  readonly count?: number;
  readonly pressed: boolean;
  readonly onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-[length:var(--orbit-text-caption)] font-medium transition-[background-color,border-color,color,box-shadow,transform] duration-150 ease-[var(--orbit-ease-out)] active:scale-[0.97]",
        FOCUS,
        pressed
          ? "border-[var(--orbit-border-hover)] bg-[var(--orbit-card-bg)] text-[var(--orbit-fg)] shadow-[var(--orbit-shadow-sm)]"
          : "border-[var(--orbit-border)] bg-transparent text-[var(--orbit-fg-2)] hover:border-[var(--orbit-border-hover)] hover:bg-[var(--orbit-inset-bg)] hover:text-[var(--orbit-fg)]",
      )}
    >
      {label}
      {count === undefined ? null : (
        <span className="rounded-full bg-[var(--orbit-inset-bg-hover)] px-1.5 py-0.5 text-[length:var(--text-caption)] leading-none tabular-nums text-[var(--orbit-fg-3)]">
          {count}
        </span>
      )}
    </button>
  );
}

/** An on/off switch with a visible word. The word names the switch and toggles it. */
export function Switch({
  checked,
  onChange,
  label,
  disabled,
  title,
}: {
  readonly checked: boolean;
  readonly onChange: (next: boolean) => void;
  readonly label: string;
  readonly disabled?: boolean;
  /** Tooltip, for example the reason the switch is disabled. */
  readonly title?: string | undefined;
}) {
  const id = useId();
  return (
    <span title={title} className="inline-flex items-center gap-2 text-[length:var(--orbit-text-body)]">
      <UiSwitch id={id} size="sm" checked={checked} disabled={disabled} onCheckedChange={onChange} />
      <label htmlFor={id} className={cn("cursor-pointer", disabled && "cursor-not-allowed opacity-50")}>
        {label}
      </label>
    </span>
  );
}

/** A destructive action in two steps: the first click asks, the second one does it. */
export function ConfirmButton({
  label,
  confirmLabel,
  onConfirm,
  disabled,
  variant = "outline",
  title,
}: {
  readonly title?: string | undefined;
  readonly label: string;
  readonly confirmLabel: string;
  readonly onConfirm: () => void;
  readonly disabled?: boolean;
  /** "ghost" for a quiet secondary action. Default "outline". */
  readonly variant?: "outline" | "ghost";
}) {
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <Button size="orbit" variant={variant} disabled={disabled} title={title} onClick={() => setAsking(true)}>
        {label}
      </Button>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5" role="group" aria-label={`${label}: confirm`}>
      <Button
        size="orbit"
        variant="destructive"
        onClick={() => {
          setAsking(false);
          onConfirm();
        }}
      >
        {confirmLabel}
      </Button>
      <Button size="orbit" variant="outline" onClick={() => setAsking(false)}>
        Cancel
      </Button>
    </span>
  );
}
