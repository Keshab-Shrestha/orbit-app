import { useId, useState } from "react";

import { TextArea } from "../overview/controls";
import { Button } from "../../components/ui/button";

export interface ComposerProps {
  readonly text: string;
  readonly onText: (next: string) => void;
  readonly sending: boolean;
  readonly checking: boolean;
  /** The server fields were edited and not saved. Send and Check wait for Save. */
  readonly unsaved: boolean;
  readonly hasMessages: boolean;
  readonly onSend: () => void;
  readonly onCheck: () => void;
  readonly onClear: () => void;
}

/** The message box and its three buttons. Clear asks once more when there are messages. */
export function Composer(props: ComposerProps) {
  const { text, onText, sending, checking, unsaved, hasMessages, onSend, onCheck, onClear } = props;
  const id = useId();
  const [confirming, setConfirming] = useState(false);
  const busy = sending || checking;
  const clear = () => {
    if (hasMessages && !confirming) return setConfirming(true);
    setConfirming(false);
    onClear();
  };
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-3)]">
        Message to the local backup
      </label>
      <TextArea id={id} value={text} onChange={(e) => onText(e.target.value)} disabled={sending} />
      {unsaved ? (
        <p className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-warn)]">
          Save the changed server settings first. Saving clears the temporary conversation.
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="orbit" variant="default" disabled={busy || unsaved || text.trim() === ""} onClick={onSend}>
          {sending ? "Sending..." : "Send to local backup"}
        </Button>
        <Button size="orbit" variant="outline" disabled={busy || unsaved} onClick={onCheck}>
          {checking ? "Checking..." : "Check server"}
        </Button>
        <span className="flex-1" />
        {confirming ? (
          <>
            <span className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]">Discard all messages?</span>
            <Button size="orbit" variant="outline" onClick={() => setConfirming(false)}>Keep</Button>
            <Button size="orbit" variant="destructive-outline" onClick={clear}>Clear now</Button>
          </>
        ) : (
          <Button size="orbit" variant="outline" disabled={busy || (!hasMessages && text === "")} onClick={clear}>
            Clear conversation
          </Button>
        )}
      </div>
    </div>
  );
}
