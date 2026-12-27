import { readEnvironmentScope } from "../../state/session";
import { useState, useSyncExternalStore } from "react";
import { Link } from "@tanstack/react-router";
import {
  AuthSettingsWriteScope,
  DECISION_ROLES,
  SERVER_DECISION_ROLES,
  type EnvironmentId,
  type ModelSelection,
  type ServerProvider,
} from "@orbit/contracts";
import { usePrimarySettings, useUpdatePrimarySettings } from "../../hooks/useSettings";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useVoiceTranscriptionDestination } from "../../speech/useEnvironmentSpeechInput";
import { useDiscovery } from "../../components/onboarding/macDiscovery";
import { useVoiceActions } from "../voice/voiceActions";
import { VoiceConfirmation } from "../voice/confirmation";
import {
  formatModel,
  listed,
  quickPin,
  pinKey,
  validatePin,
  receipts,
  listenReceipts,
} from "./assignments";
import { Button } from "../../components/ui/button";

export function ModelAssignments(props: {
  id: EnvironmentId;
  providers: readonly ServerProvider[];
  readOnly: boolean;
}) {
  const primary = usePrimaryEnvironmentId();
  return primary === props.id ? <Primary {...props} /> : null;
}
function Primary({
  id,
  providers,
  readOnly,
}: {
  id: EnvironmentId;
  providers: readonly ServerProvider[];
  readOnly: boolean;
}) {
  const settings = usePrimarySettings();
  const save = useUpdatePrimarySettings();
  const audio = useVoiceTranscriptionDestination();
  const { data, preference } = useDiscovery();
  const history = useSyncExternalStore(listenReceipts, receipts, receipts);
  const [open, setOpen] = useState(false);
  const [version, setVersion] = useState(0);
  let quick: ModelSelection | null = null;
  let invalid = false;
  try {
    quick = quickPin(id);
  } catch {
    invalid = true;
  }
  const options = providers
    .filter(listed)
    .flatMap((p) =>
      p.models.filter((m) => !m.isLegacy).map((m) => ({ instanceId: p.instanceId, model: m.slug })),
    );
  const textOptions = options.filter((o) =>
    providers.some((p) => p.instanceId === o.instanceId && p.supportsTextGeneration !== false),
  );
  const edits = new Map([
    ["New chats", options],
    ["New Quick Chats", options],
    ["Fallback", options],
    ["Writing", textOptions],
    ["Transcript cleanup", textOptions],
  ]);
  const [gate] = useState(() => new VoiceConfirmation());
  const [pending, setPending] = useState<{
    role: string;
    selection: ModelSelection | null;
    revision: string;
    message: string;
  } | null>(null);
  const [status, setStatus] = useState("");
  const revision = JSON.stringify([
    id,
    quick,
    invalid,
    providers.map((p) => [
      p.instanceId,
      p.auth.status,
      p.auth.profileId,
      p.auth.workspaceId,
      p.auth.email,
    ]),
    settings.defaultModelSelection,
    settings.fallbackModelSelection,
    settings.textGenerationModelSelection,
    settings.speechPostProcessingModelSelection,
    version,
  ]);
  const rows = [
    ["New chats", formatModel(settings.defaultModelSelection)],
    [
      "New Quick Chats",
      invalid
        ? "Reset required"
        : quick
          ? formatModel(quick) + (validatePin(quick, providers) ? "" : " · unavailable")
          : "Inherit scratch project defaults",
    ],
    [
      "Fallback",
      settings.fallbackModelSelection ? formatModel(settings.fallbackModelSelection) : "Off",
    ],
    ["Coordination", "Current conversation · agent overrides apply"],
    ["Writing", formatModel(settings.textGenerationModelSelection)],
    [
      "Memory answers",
      preference
        ? preference +
          (data?.ollama?.models.some((m) => m.name === preference && m.chat)
            ? " · local"
            : " · unavailable")
        : "Search only",
    ],
    ["Memory links", "Local · nomic-embed-text when available"],
    [
      "Recognition",
      audio.cloudProvider
        ? [audio.cloudProvider, audio.cloudModel].filter(Boolean).join(" · ")
        : audio.environmentId === id
          ? settings.speechModelId
          : audio.label || "Off",
    ],
    [
      "Transcript cleanup",
      settings.speechPostProcessingModelSelection
        ? formatModel(settings.speechPostProcessingModelSelection)
        : "Inherits writing model when enabled",
    ],
    ["Read aloud", settings.ttsVoice],
    ...DECISION_ROLES.map((role) => {
      const choice = (
        SERVER_DECISION_ROLES.some((r) => r === role)
          ? settings.serverDecisionModels
          : settings.decisionModels
      )[role];
      return [
        "Decision · " + role.replaceAll("_", " "),
        choice ? choice.provider + " · " + choice.model : "Off",
      ];
    }),
  ];
  function describeAccount(id: string) {
    const p = providers.find((p) => p.instanceId === id);
    if (!p) return "Unavailable";
    return [
      p.displayName ?? p.driver,
      p.instanceId,
      p.status,
      p.auth.status,
      p.models.length + " models",
      p.supportsTextGeneration === false ? "No writing support" : "",
      p.reportsContextWindow ? "Reports context limit" : "",
      "Location and rates depend on provider configuration",
    ]
      .filter(Boolean)
      .join(" · ");
  }
  const preview = (role: string, selection: ModelSelection | null) => {
    if (readOnly) return "Read only.";
    const message =
      "Change " +
      role +
      " to " +
      (selection ? formatModel(selection) : role === "Fallback" ? "Off" : "the inherited default") +
      "? " +
      (role.startsWith("New")
        ? "Existing conversations stay unchanged. "
        : "This affects future requests in existing projects too. ") +
      "Provider data sharing and charges may change.";
    gate.request(JSON.stringify([revision, role, selection]));
    setPending({ role, selection, revision, message });
    setOpen(true);
    setStatus("");
    return message;
  };
  const confirm = () => {
    setPending(null);
    if (
      !pending ||
      readOnly ||
      !readEnvironmentScope(id, AuthSettingsWriteScope) ||
      pending.revision !== revision ||
      !gate.consume(JSON.stringify([revision, pending.role, pending.selection])) ||
      !edits.has(pending.role) ||
      (pending.role === "Writing" && !pending.selection) ||
      (pending.selection &&
        !edits
          .get(pending.role)
          ?.some(
            (o) =>
              o.instanceId === pending.selection?.instanceId && o.model === pending.selection.model,
          ))
    ) {
      setStatus("Selection changed or expired. Choose again.");
      return "Choose again.";
    }
    try {
      if (!invalid && JSON.stringify(quickPin(id)) !== JSON.stringify(quick)) {
        setVersion((v) => v + 1);
        setStatus("Quick Chat changed in another window. Review again.");
        return "Review again.";
      }
      if (pending.role !== "New Quick Chats") {
        setStatus("Saving…");
        save(
          pending.role === "Writing"
            ? { textGenerationModelSelection: pending.selection! }
            : pending.role === "Transcript cleanup"
              ? { speechPostProcessingModelSelection: pending.selection }
              : pending.role === "Fallback"
                ? { fallbackModelSelection: pending.selection }
                : { defaultModelSelection: pending.selection },
          {
            onSaved: () => setStatus("Saved for " + pending.role + "."),
            onFailed: () => setStatus("Could not save the selection."),
          },
        );
        return "Requested model change. Check the save status.";
      } else if (pending.selection)
        localStorage.setItem(pinKey(id), JSON.stringify(pending.selection));
      else localStorage.removeItem(pinKey(id));
      setVersion((v) => v + 1);
      setStatus("Saved for " + pending.role + ".");
      return "Model saved.";
    } catch {
      setStatus("Could not save the selection.");
      return "Save failed.";
    }
  };
  const cancel = () => {
    gate.cancel();
    setPending(null);
    return "Change cancelled.";
  };
  useVoiceActions([
    {
      phrases: ["show model assignments", "show model center"],
      run: () => {
        setOpen(true);
        return rows.map((r) => r.join(", ")).join(". ");
      },
    },
    {
      phrases: ["read model accounts"],
      run: () =>
        providers.map((p) => describeAccount(p.instanceId)).join(". ") || "No accounts detected.",
    },
    {
      phrases: ["read model receipts"],
      run: () =>
        history.map((r) => r.role + " reported " + r.reported).join(". ") ||
        "No receipts in this window.",
    },
    ...(open && !readOnly
      ? Array.from(edits).flatMap(([role, choices]) => [
          ...(role === "Writing"
            ? []
            : [{ phrases: ["reset " + role + " model"], run: () => preview(role, null) }]),
          ...choices.map((selection) => ({
            phrases: [
              "use " + selection.model + " for " + role,
              "use " + selection.model + " from " + selection.instanceId + " for " + role,
            ],
            run: () => preview(role!, selection),
          })),
        ])
      : []),
    ...(pending
      ? [
          { phrases: ["confirm model change"], run: confirm },
          { phrases: ["cancel model change"], run: cancel },
        ]
      : []),
  ]);
  return (
    <details
      className="rounded-(--surface-radius) border border-(--surface-border) bg-card px-(--box-padding) py-3 text-sm"
      open={open}
      onToggle={(e) => {
        setOpen(e.currentTarget.open);
        if (!e.currentTarget.open) cancel();
      }}
    >
      <summary className="cursor-pointer font-medium"><span>Model assignments</span>
        <span className="ml-3 text-xs font-normal text-muted-foreground">New chats · {formatModel(settings.defaultModelSelection)}</span>
      </summary>
      <p className="my-2 text-xs text-muted-foreground">
        Project and conversation overrides take priority. Quick Chat reuses its most recent
        conversation.
      </p>
      {rows.map(([role, value]) => (
        <div
          key={role}
          className="flex flex-wrap items-center justify-between gap-1 border-t py-2 text-xs"
        >
          <span>{role}</span>
          <span className="max-w-full break-all text-muted-foreground">{value}
            {value && /unavailable|reset required/i.test(value) && <strong className="block text-[var(--orbit-warn)]">Check provider access or change the selection</strong>}
          </span>
          {edits.has(role!) && !readOnly && (
            <select
              className="max-w-full rounded-md border bg-background p-1"
              aria-label={"Change " + role}
              value=""
              onChange={(e) => preview(role!, edits.get(role!)?.[Number(e.target.value)] ?? null)}
            >
              <option disabled value="">
                Change…
              </option>
              {role !== "Writing" && (
                <option value="-1">{role === "Fallback" ? "Off" : "Inherit"}</option>
              )}
              {edits.get(role!)?.map((o, n) => (
                <option key={n} value={n}>
                  {formatModel(o)}
                </option>
              ))}
            </select>
          )}
          {pending && pending.role === role && (
            <div className="w-full rounded-lg border p-2" role="status">
              <p>{pending.message}</p>
              <Button size="sm" onClick={() => void confirm()}>
                Confirm model change
              </Button>{" "}
              <Button variant="ghost" size="sm" onClick={cancel}>
                Cancel
              </Button>
            </div>
          )}
        </div>
      ))}
      <p role="status">{status}</p>
      <div className="flex flex-wrap gap-3 text-xs underline">
        <Link to="/settings/about">Local AI &amp; Memory</Link>
        <Link to="/settings/voice">Voice</Link>
        <Link to="/settings/providers" search={{ tab: "advanced" }}>
          Decision models &amp; helpers
        </Link>
      </div>
      <details className="mt-3 text-xs">
        <summary className="cursor-pointer">Account health and capabilities</summary>
        {providers.map((p) => (
          <p className="break-words py-1" key={p.instanceId}>
            {describeAccount(p.instanceId)}
          </p>
        ))}
      </details>
      <h3 className="mt-3">Recent model receipts · this window</h3>
      {!history.length && <small>No requests recorded yet.</small>}
      {history.map((r) => (
        <p className="break-words py-1 text-xs" key={r.role}>
          {r.role} · {new Date(r.at).toLocaleTimeString()} · {r.provider} · Requested {r.requested}{" "}
          · Reported {r.reported}
        </p>
      ))}
    </details>
  );
}
