import { activeDialog } from "../../orbit/voice/voiceDialog";
import { useState, useLayoutEffect, useRef } from "react";
import { VoiceConfirmation, usePendingDecision } from "../../orbit/voice/confirmation";
import { useVoiceActions, useVoiceTarget } from "../../orbit/voice/voiceActions";

export function MacReviewAction({
  label,
  target,
  revision,
  submit,
  aliases = [],
}: {
  label: string;
  target: string;
  revision: string;
  submit: () => Promise<string>;
  aliases?: string[];
}) {
  const [gate] = useState(() => new VoiceConfirmation());
  const busy = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const [note, setNote] = useState("");
  const version = JSON.stringify([label, target, revision]);
  useVoiceTarget(version);
  useLayoutEffect(() => {
    setNote("");
    return () => gate.cancel();
  }, [gate, version]);
  const root = useRef<HTMLSpanElement>(null);
  const available = () => {
    const dialog = activeDialog(),
      el = root.current;
    return (
      !!el &&
      document.hasFocus() &&
      !!el.getClientRects().length &&
      !el.closest("[inert],[hidden],[aria-hidden=true]") &&
      (!dialog || dialog.contains(el))
    );
  };
  useLayoutEffect(() => {
    const cancel = () => gate.cancel();
    window.addEventListener("blur", cancel);
    return () => window.removeEventListener("blur", cancel);
  }, [gate]);
  const reviewing = usePendingDecision() && gate.pending(version);
  const preview = () => {
    if (busy.current) return "Request pending";
    setNote("");
    gate.request(version);
    return label + " · " + target + ". Say confirm " + label + " within 30 seconds.";
  };
  const confirm = async () => {
    if (!available() || busy.current || !gate.consume(version))
      return "Review " + label + " again.";
    busy.current = true;
    setSubmitting(true);
    setNote("Request pending");
    let result: string;
    try {
      result = await submit();
    } catch {
      result = "Could not confirm the result. Check the current state before retrying.";
    }
    busy.current = false;
    setSubmitting(false);
    setNote(result);
    return result;
  };
  useVoiceActions([
    { available, phrases: [label.toLowerCase(), ...aliases], run: preview },
    { available, phrases: ["confirm " + label.toLowerCase()], run: confirm },
    {
      phrases: ["cancel " + label.toLowerCase()],
      run: () => {
        gate.cancel();
        return "Review cancelled";
      },
    },
  ]);
  return (
    <span ref={root} className="inline-flex flex-wrap items-center gap-2 text-xs">
      {reviewing ? (
        <>
          <span>{target}</span>
          <button type="button" className="underline" onClick={confirm}>
            Confirm {label.toLowerCase()}
          </button>
          <button type="button" onClick={() => gate.cancel()}>
            Cancel
          </button>
        </>
      ) : (
        <button type="button" className="underline" disabled={submitting} onClick={preview}>
          {label}
        </button>
      )}
      <span role="status">{note}</span>
    </span>
  );
}
