import { AUTH_SCOPE_OPTIONS } from "@orbit/shared/authScopeOptions";
import type { AuthRestrictClientInput } from "@orbit/contracts";
import type { ServerClientSessionRecord } from "~/environments/primary";
import { useEffect, useRef, useState } from "react";
import { useVoiceActions } from "../../orbit/voice/voiceActions";
import { VoiceConfirmation, usePendingDecision } from "../../orbit/voice/confirmation";
import { Button } from "../ui/button";

export type Restrict = (input: AuthRestrictClientInput) => Promise<string>;
export function ClientRestriction({
  client,
  name,
  position,
  restrict,
}: {
  client: ServerClientSessionRecord;
  name: string;
  position: number;
  restrict: Restrict;
}) {
  const options = AUTH_SCOPE_OPTIONS.filter(
    (o) => o.scope !== "orchestration:read" && client.scopes.includes(o.scope),
  );
  const [choice, choose] = useState(options[0]?.scope);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [ticket] = useState(() => new VoiceConfirmation());
  const panel = useRef<HTMLDetailsElement>(null);
  const selected = options.find((o) => o.scope === choice);
  const label = "client " + position;
  const id = JSON.stringify([client.sessionId, client.scopes, choice]);
  const reviewing = usePendingDecision() && ticket.pending(id);
  useEffect(() => {
    const current = ticket;
    return () => current.cancel();
  }, []);
  function cancel() {
    ticket.cancel();
    setFeedback("");
    return "Review closed.";
  }
  function show() {
    if (panel.current) {
      panel.current.open = true;
      panel.current.scrollIntoView({ block: "nearest" });
    }
    return label + ". " + name + ". " + options.map((o) => o.title).join(". ");
  }
  function review() {
    if (!selected || busy) return "Choose a permission first.";
    show();
    ticket.request(id);
    const text =
      "Remove " +
      selected.title +
      " from " +
      name +
      "? The selected client will reconnect. Other permissions remain. Say confirm removal for " +
      label +
      ".";
    setFeedback(text);
    return text;
  }
  async function apply() {
    if (!selected || busy || document.hidden || !ticket.consume(id))
      return "Review this permission again.";
    setFeedback("Removing permission…");
    setBusy(true);
    return (async () => {
      const text = await restrict({
        sessionId: client.sessionId,
        expected: client.scopes,
        remove: selected.scope,
      });
      setFeedback(text);
      return text;
    })().finally(() => {
      setBusy(false);
    });
  }
  useVoiceActions(
    !selected
      ? []
      : [
          {
            phrases: ["read permissions for " + label, "show permissions for " + label],
            run: show,
          },
          ...options.map((o) => ({
            phrases: ["select " + o.title.toLowerCase() + " for " + label],
            run: () => {
              show();
              cancel();
              choose(o.scope);
              return o.title + ". Say review removal for " + label + ".";
            },
          })),
          { phrases: ["review removal for " + label], run: review },
          { phrases: ["confirm removal for " + label], run: apply },
          { phrases: ["cancel removal for " + label], run: cancel },
        ],
  );
  if (!selected) return null;
  return (
    <details
      ref={panel}
      onToggle={(e) => {
        if (!e.currentTarget.open) cancel();
      }}
      className="text-xs"
    >
      <summary className="cursor-pointer py-1">Limit access · {label}</summary>
      <div className="space-y-2 py-2">
        <select
          className="w-full max-w-72 rounded-md border bg-background p-2"
          aria-label={"Permission for " + label}
          disabled={busy}
          value={selected.scope}
          onChange={(e) => {
            cancel();
            choose(options.find((o) => o.scope === e.target.value)?.scope);
          }}
        >
          {options.map((o) => (
            <option key={o.scope} value={o.scope}>
              {o.title}
            </option>
          ))}
        </select>
        <p>{selected.description}</p>
        <p role="status">{reviewing || busy ? feedback : ""}</p>
        {reviewing ? (
          <>
            <Button size="xs" disabled={busy} onClick={() => void apply()}>
              Confirm removal
            </Button>{" "}
            <Button size="xs" variant="ghost" onClick={cancel}>
              Cancel
            </Button>
          </>
        ) : (
          <Button size="xs" variant="outline" disabled={busy} onClick={review}>
            Review removal
          </Button>
        )}
      </div>
    </details>
  );
}
