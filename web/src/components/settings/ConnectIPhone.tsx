import { useVoiceActions, useVoiceTarget } from "../../orbit/voice/voiceActions";
import { useConfirmedAction } from "../../orbit/voice/useConfirmedShortcut";
import { useRef, useEffect, useState } from "react";
import { Smartphone } from "lucide-react";
import { Button } from "../ui/button";
import { QRCodeSvg } from "../ui/qr-code";

const roles = {
  view: "See batch names, progress, team activity and resource status only.",
  supervise:
    "Also inspect item status and pause, resume or stop existing operations. Resuming can use provider credits.",
  execute: "Full workspace access including files, chat, tools, approvals and agent actions.",
};
type Role = keyof typeof roles;
interface PhoneState {
  role?: Role;
  awake?: number;
  online: boolean;
  paired: boolean;
  recent?: boolean;
  pending?: boolean;
  url?: string;
}
const endpoint = "/orbit/api/iphone";

const clientHeaders = (native: boolean): Record<string, string> =>
  native ? { "x-orbit-client": "companion" } : {};
function pollPhone(
  native: boolean,
  receive: (state: PhoneState) => void,
  setError: (message: string) => void,
) {
  const controller = new AbortController();
  let timer: number;
  async function read() {
    try {
      const r = await fetch(endpoint, {
        headers: clientHeaders(native),
        signal: controller.signal,
        cache: "no-store",
      });
      if (!r.ok) throw new Error("Status unavailable");
      const s: PhoneState = await r.json();
      if (controller.signal.aborted) return;
      receive(s);
      if (s.online || s.paired) timer = window.setTimeout(read, s.pending ? 2000 : 10000);
    } catch {
      if (!controller.signal.aborted)
        setError("Could not check iPhone access. Reopen this page to retry.");
    }
  }
  void read();
  return () => {
    controller.abort();
    clearTimeout(timer);
  };
}

async function updatePhone(
  action: string,
  native: boolean,
  role: Role,
): Promise<{ invite?: string }> {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { ...clientHeaders(native), "Content-Type": "application/json" },
    body: JSON.stringify({ action, role }),
  });
  if (!response.ok) throw new Error();
  return response.json();
}

export function ConnectIPhone() {
  const [native, select] = useState(false);
  useVoiceActions([
    {
      phrases: ["show native iphone pairing"],
      run: () => {
        select(true);
        return "Companion access";
      },
    },
    {
      phrases: ["show safari pairing"],
      run: () => {
        select(false);
        return "Safari access";
      },
    },
  ]);
  return (
    <div>
      <div role="group" aria-label="iPhone connection" className="flex gap-2">
        <Button variant="outline" aria-pressed={!native} onClick={() => select(false)}>
          Safari
        </Button>
        <Button variant="outline" aria-pressed={native} onClick={() => select(true)}>
          Companion
        </Button>
      </div>
      <ClientAccess native={native} key={String(native)} />
    </div>
  );
}
function ClientAccess({ native }: { native: boolean }) {
  const client = native ? "Companion" : "Safari";
  const [state, setState] = useState<PhoneState | null>(null);
  const [role, setRole] = useState<Role>("view");
  const [invite, setInvite] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [review, setReview] = useState(false);
  const [refresh, reload] = useState(0);
  useEffect(() => {
    if (busy) return;
    return pollPhone(
      native,
      (s) => {
        setState(s);
        if (s.role) setRole(s.role);
        if (!s.pending) setInvite("");
      },
      setError,
    );
  }, [native, busy, refresh]);
  async function act(action: "pair" | "retry" | "disconnect" | "awake" | "release") {
    if (busy) return;
    setBusy(true);
    setReview(false);
    setError("");
    setInvite("");
    try {
      const result = await updatePhone(action, native, role);
      setInvite(result.invite ?? "");
      if (action === "disconnect") setRole("view");
    } catch {
      setError(
        action === "disconnect"
          ? "Could not verify disconnection. Check access again."
          : "Connect both devices to the same Tailscale account. Check that private HTTPS is enabled and port " +
              (native ? "10000" : "8443") +
              " is free, then try again.",
      );
    }
    setBusy(false);
    reload((n) => n + 1);
  }
  const section = useRef<HTMLElement>(null);
  const status = state?.paired
    ? state.online
      ? state.recent
        ? "Paired · Recently active"
        : "Paired · Ready for " + client
      : "Paired · Private connection offline"
    : state?.pending
      ? "Pairing code ready. Scan it with your iPhone."
      : state
        ? "No iPhone paired."
        : "Checking iPhone connection.";
  const revision = JSON.stringify([
    client,
    role,
    state?.paired,
    state?.pending,
    state?.online,
    refresh,
    busy,
  ]);
  useVoiceTarget(revision);
  useVoiceActions([
    {
      phrases: ["read iphone status", "read phone connection"],
      run: () => error || client + ". " + status,
    },
    {
      phrases: ["refresh iphone status"],
      run: () => {
        setError("");
        reload((n) => n + 1);
        return "Checking iPhone access.";
      },
    },
  ]);
  const action = state?.paired ? "retry" : "pair";
  useConfirmedAction(
    "iphone.access",
    action === "retry" ? ["reconnect iphone"] : ["create iphone pairing code"],
    state && !busy && (!state.paired || !state.online)
      ? {
          within: section,
          revision,
          preview:
            action === "retry"
              ? "Reconnect " + client + " over the private network?"
              : "Show a single-use " + client + " QR code? " + roles[role],
          confirm: "iphone access",
          execute: async () => {
            await act(action);
            return "Check iPhone access on this Mac.";
          },
        }
      : null,
  );
  useConfirmedAction(
    "iphone.revoke",
    state?.paired ? ["disconnect iphone"] : ["cancel iphone pairing"],
    state && !busy && (state.paired || state.pending)
      ? {
          within: section,
          revision,
          preview: state.paired
            ? "Revoke " + client + " access? You will need to pair again."
            : "Cancel the current pairing code?",
          confirm: "iphone disconnect",
          execute: async () => {
            await act("disconnect");
            return "Check iPhone status for the result.";
          },
        }
      : null,
  );
  if (!state) return error ? <p role="alert">{error}</p> : null;
  return (
    <section
      ref={section}
      data-speech-action="manual"
      aria-labelledby="iphone-heading"
      className="my-4 rounded-xl border bg-card p-4 text-sm"
    >
      <div className="flex items-center gap-2">
        <Smartphone className="size-4" aria-hidden />
        <h2 id="iphone-heading" className="font-medium">
          Connect iPhone · {client}
        </h2>
      </div>
      <p className="mt-2 text-muted-foreground" role="status">
        {status}{" "}
        {!state.paired &&
          !state.pending &&
          "Keep this Mac awake, Orbit open and Tailscale connected on both devices."}
      </p>
      <div className="mt-3 space-y-2">
        <label className="flex items-center gap-3">
          Device access
          <select
            className="rounded-md border bg-background px-3 py-2"
            disabled={busy || state.pending || state.paired || !!invite}
            value={role}
            onChange={(e) => setRole(e.target.value as Role)}
          >
            <option value="view">View</option>
            <option value="supervise">Supervise</option>
            <option value="execute">Execute · full workspace</option>
          </select>
        </label>
        <p className="text-xs text-muted-foreground">
          {roles[role]}{" "}
          {state.paired
            ? "Disconnect and pair again to change access."
            : "Only pair a device you trust."}
        </p>
        {state.paired && (
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => void act(state.awake ? "release" : "awake")}
          >
            {state.awake
              ? "Release phone wake timer · " + Math.ceil(state.awake / 60) + " min left"
              : "Keep Mac awake for 30 minutes"}
          </Button>
        )}
        {state.paired && state.url && (
          <p className="break-all text-xs">
            Phone dashboard · <span className="select-all">{state.url}__orbit/supervise</span>
          </p>
        )}
      </div>
      {invite && (
        <div className="my-4 flex flex-wrap items-center gap-4">
          <div className="rounded-xl bg-white p-2">
            <QRCodeSvg
              value={invite}
              size={206}
              level="M"
              marginSize={4}
              title="Single-use Orbit pairing code"
            />
          </div>
          <ol className="min-w-44 flex-1 list-decimal space-y-2 pl-5">
            <li>Open Tailscale on your iPhone using the same account.</li>
            <li>
              {native
                ? "Scan inside the Orbit Companion app within three minutes."
                : "Scan with Camera and open in Safari within three minutes."}
            </li>
            <li>Tap Connect this iPhone. {!native && "Bookmark the Orbit page after it opens."}</li>
          </ol>
        </div>
      )}
      {!native && state.paired && state.url && (
        <p className="mt-2 break-all">
          Reopen in the same Safari profile at <span className="select-all">{state.url}</span>
        </p>
      )}
      {error && (
        <p role="alert" className="mt-2 text-destructive">
          {error}
        </p>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        {!state.paired && (
          <Button disabled={busy} onClick={() => void act("pair")}>
            {busy ? "Connecting…" : invite || state.pending ? "New QR code" : "Create QR code"}
          </Button>
        )}
        {state.paired && !state.online && (
          <Button disabled={busy} onClick={() => void act("retry")}>
            Reconnect
          </Button>
        )}
        {(state.paired || state.pending || invite) &&
          (review ? (
            <>
              <Button disabled={busy} onClick={() => void act("disconnect")}>
                Confirm disconnect
              </Button>
              <Button variant="outline" onClick={() => setReview(false)}>
                Keep paired
              </Button>
            </>
          ) : (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => (state.paired ? setReview(true) : void act("disconnect"))}
            >
              {state.paired ? "Disconnect iPhone" : "Cancel pairing"}
            </Button>
          ))}
      </div>
    </section>
  );
}
