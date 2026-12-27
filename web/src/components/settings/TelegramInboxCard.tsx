import { macDesktop } from "../../lib/macDefaults";
import { useVoiceActions } from "../../orbit/voice/voiceActions";
import { useConfirmedAction } from "../../orbit/voice/useConfirmedShortcut";
import { isAtomCommandInterrupted, squashAtomCommandFailure } from "@orbit/client-runtime/state/runtime";
import type { EnvironmentId, TelegramActionInput, TelegramStatus } from "@orbit/contracts";
import { useState } from "react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { useEnvironmentProviders, usePrimaryEnvironmentId } from "../../state/environments";
import { useProjects } from "../../state/entities";
import { EMPTY_SERVER_PROVIDERS } from "../../state/server";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { OPEN_AT_LOGIN_TITLE } from "./openAtLogin.logic";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME, SettingsRow, SettingsSection } from "./settingsLayout";
import {
  TELEGRAM_AUTO_NOTE,
  TELEGRAM_HELP,
  TELEGRAM_KEEP_AWAKE_NOTE,
  TELEGRAM_MODE_LABELS,
  TELEGRAM_POWER_LABELS,
  telegramCardView,
  telegramProjectChoices,
  telegramTargetAction,
} from "./TelegramInboxCard.logic";

// ADR-103. The Telegram bot inbox. The token field is write-only: the sidecar never sends the token back.
// Orbit contacts api.telegram.org only after a click on Start, or at launch when the owner turned on Start automatically (ADR-105).

export function TelegramInboxCard({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const isLocal = primaryEnvironmentId === environmentId;
  const statusQuery = useEnvironmentQuery(
    isLocal ? serverEnvironment.telegramStatus({ environmentId, input: {} }) : null,
  );
  const act = useAtomCommand(serverEnvironment.telegramAction, { reportFailure: false });
  const [pending, setPending] = useState<TelegramActionInput["action"] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [draftToken, setDraftToken] = useState("");
  const projects = useProjects();
  const settings = useEnvironmentSettings(environmentId);
  const providersByEnvironment = useEnvironmentProviders();

  // The bot runs on this Mac. A remote environment has no local inbox to set up.
  if (!isLocal) return null;

  const status = statusQuery.data;
  const view = telegramCardView(status, pending !== null, pending === "start");
  const providers = providersByEnvironment.get(environmentId) ?? EMPTY_SERVER_PROVIDERS;
  const entries = providerInstanceEntriesFor(providers, settings, null);
  const shownModel = status?.modelSelection ?? null;
  const shownInstanceId = shownModel?.instanceId ?? entries[0]?.instanceId;
  const modelOptions = getCustomModelOptionsByInstance(settings, providers, shownModel?.instanceId, shownModel?.model);
  const projectChoices = telegramProjectChoices(
    projects.filter((project) => project.environmentId === environmentId),
    { projectId: status?.projectId ?? null, label: view.projectLabel },
  );

  const run = async (input: TelegramActionInput) => {
    if (pending !== null) return;
    setPending(input.action);
    setProblem(null);
    const result = await act({ environmentId, input });
    setPending(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result as never)) {
      const cause = squashAtomCommandFailure(result as never);
      setProblem(cause instanceof Error ? cause.message : String(cause));
    }
    if (input.action === "setToken") setDraftToken("");
    statusQuery.refresh();
  };

  return (
    <SettingsSection title="Telegram bot inbox">
      <SettingsRow
        id="telegram-inbox"
        title={
          <span className="inline-flex items-center gap-2">
            Telegram
            <Badge variant={view.chipVariant} size="sm">
              {view.chipLabel}
            </Badge>
          </span>
        }
        description={view.note ?? TELEGRAM_HELP}
        control={
          <div className="flex shrink-0 items-center gap-2">
            {view.canStop ? (
              <Button size="sm" variant="outline" onClick={() => void run({ action: "stop" })}>
                Pause
              </Button>
            ) : (
              <Button size="sm" disabled={!view.canStart} onClick={() => void run({ action: "start" })}>
                {view.startLabel}
              </Button>
            )}
          </div>
        }
      />
      <SettingsRow
        title="Start automatically when Orbit opens"
        description={TELEGRAM_AUTO_NOTE}
        control={
          <Switch
            checked={view.autoStart}
            disabled={!view.canChangeAuto}
            aria-label="Start automatically when Orbit opens"
            onCheckedChange={(checked) => void run({ action: "setAutoStart", enabled: checked })}
          />
        }
      />
      <SettingsRow
        title="Keep awake"
        description={view.keepAwakeNote ?? TELEGRAM_KEEP_AWAKE_NOTE}
        control={
          <Switch
            checked={view.keepAwake}
            disabled={!view.canChangeAuto}
            aria-label="Keep awake"
            onCheckedChange={(checked) => void run({ action: "setKeepAwake", enabled: checked })}
          />
        }
      />
      <SettingsRow
        title={OPEN_AT_LOGIN_TITLE}
        description={view.openAtLogin.note}
        control={
          <Switch
            checked={view.openAtLogin.checked}
            disabled={view.openAtLogin.disabled}
            aria-label={OPEN_AT_LOGIN_TITLE}
            onCheckedChange={(checked) => void run({ action: "setOpenAtLogin", enabled: checked })}
          />
        }
      />
      <SettingsRow
        title="Bot token"
        description={`${view.tokenLabel}. The bot sees only messages sent to it. Orbit keeps the token write-only.`}
        control={
          <div className="flex shrink-0 items-center gap-2">
            <Input
              type="password"
              autoComplete="off"
              size="sm"
              className="w-56"
              placeholder="Paste token"
              aria-label="Telegram bot token"
              value={draftToken}
              onChange={(event) => setDraftToken(event.target.value)}
            />
            <Button
              size="sm"
              variant="outline"
              disabled={!view.canSaveToken(draftToken)}
              onClick={() => void run({ action: "setToken", token: draftToken.trim() })}
            >
              Save
            </Button>
            {view.canClearToken ? (
              <Button size="sm" variant="ghost-muted" onClick={() => void run({ action: "clearToken" })}>
                Clear
              </Button>
            ) : null}
          </div>
        }
      />
      <SettingsRow
        title="Mode"
        description="Chat: an allowed chat talks to an Orbit agent. Drafts: Orbit saves each message as a reply draft."
        control={
          <Select
            value={view.mode}
            onValueChange={(value) => {
              if (value === "chat" || value === "drafts") void run({ action: "setMode", mode: value });
            }}
          >
            <SelectTrigger size="sm" aria-label="Telegram mode" disabled={!view.canChangeSettings}>
              <SelectValue>{TELEGRAM_MODE_LABELS[view.mode]}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              <SelectItem value="chat">{TELEGRAM_MODE_LABELS.chat}</SelectItem>
              <SelectItem value="drafts">{TELEGRAM_MODE_LABELS.drafts}</SelectItem>
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        title="Power"
        description={
          <>
            Full access: the agent uses tools without asking. Ask in Telegram: each request comes to the chat with
            Approve and Deny buttons. A change starts a new thread on the next message.
            {view.powerWarning === null ? null : (
              <span role="note" className="mt-1 block text-warning-foreground">
                {view.powerWarning}
              </span>
            )}
          </>
        }
        control={
          <Select
            value={view.power}
            onValueChange={(value) => {
              if (value === "full-access" || value === "approval-required") void run({ action: "setPower", power: value });
            }}
          >
            <SelectTrigger size="sm" aria-label="Telegram power" disabled={!view.canChangeSettings}>
              <SelectValue>{TELEGRAM_POWER_LABELS[view.power]}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              <SelectItem value="full-access">{TELEGRAM_POWER_LABELS["full-access"]}</SelectItem>
              <SelectItem value="approval-required">{TELEGRAM_POWER_LABELS["approval-required"]}</SelectItem>
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        title="Project"
        description="Where the agent works. A change starts a new thread on the next message."
        control={
          <Select
            value={view.projectValue}
            onValueChange={(value) => {
              if (value !== null && status !== null) void run(telegramTargetAction(status, { projectValue: value }));
            }}
          >
            <SelectTrigger size="sm" aria-label="Telegram project" disabled={!view.canChangeSettings}>
              <SelectValue>{view.projectLabel}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {projectChoices.map((choice) => (
                <SelectItem key={choice.value} value={choice.value}>
                  {choice.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        title="Model"
        description="Default for new Telegram threads. In Telegram Chat mode, /model and /provider can override it for one chat."
        control={
          <div className="flex shrink-0 items-center gap-2">
            {shownInstanceId === undefined ? (
              <span className="text-xs text-muted-foreground">No provider is ready.</span>
            ) : (
              <ProviderModelPicker
                environmentId={environmentId}
                activeInstanceId={shownInstanceId}
                model={shownModel?.model ?? ""}
                lockedProvider={null}
                instanceEntries={entries}
                modelOptionsByInstance={modelOptions}
                triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                triggerAriaLabel="Telegram model"
                triggerLabel={view.modelLabel}
                disabled={!view.canChangeSettings}
                onInstanceModelChange={(instanceId, model) => {
                  if (status !== null) void run(telegramTargetAction(status, { model: { instanceId, model } }));
                }}
              />
            )}
            {view.hasModel && status !== null ? (
              <Button
                size="sm"
                variant="ghost-muted"
                disabled={!view.canChangeSettings}
                onClick={() => void run(telegramTargetAction(status, { model: null }))}
              >
                Use default
              </Button>
            ) : null}
          </div>
        }
      />
      {status?.workflowDelivery && (
        <WorkflowDeliverySettings
          key={JSON.stringify(status.workflowDelivery.destination)}
          delivery={status.workflowDelivery}
          allowed={status.allowedChats}
          disabled={pending !== null}
          run={run}
        />
      )}
      {view.pending.map((chat) => (
        <SettingsRow
          key={`pending-${chat.chatId}`}
          title={chat.label}
          description="Wrote to the bot and waits for you. Orbit did not save the message."
          control={
            <div className="flex shrink-0 items-center gap-2">
              <Button
                size="sm"
                disabled={!view.canChangeLists}
                onClick={() => void run({ action: "allowChat", chatId: chat.chatId })}
              >
                Allow
              </Button>
              <Button
                size="sm"
                variant="ghost-muted"
                disabled={!view.canChangeLists}
                onClick={() => void run({ action: "ignorePending", chatId: chat.chatId })}
              >
                Ignore
              </Button>
            </div>
          }
        />
      ))}
      {view.allowed.map((chat) => (
        <SettingsRow
          key={`allowed-${chat.chatId}`}
          title={chat.label}
          description={view.allowedNote}
          control={
            <Button
              size="sm"
              variant="ghost-muted"
              disabled={!view.canChangeLists}
              onClick={() => void run({ action: "removeChat", chatId: chat.chatId })}
            >
              Remove
            </Button>
          }
        />
      ))}
      {problem ?? statusQuery.error ? (
        <p role="alert" className="px-4 pb-3 text-xs text-destructive-foreground">
          {problem ?? statusQuery.error}
        </p>
      ) : null}
    </SettingsSection>
  );
}

export function WorkflowDeliverySettings({ delivery, allowed, disabled, run }: {
  readonly delivery: NonNullable<TelegramStatus["workflowDelivery"]>;
  readonly allowed: TelegramStatus["allowedChats"];
  readonly disabled: boolean;
  readonly run: (input: TelegramActionInput) => Promise<void>;
}) {
  const [chatId, setChatId] = useState(delivery.destination?.chatId ?? "");
  const [origin, setOrigin] = useState(delivery.destination?.reviewOrigin ?? "");
  const [selected,select]=useState("");
  const revision = (entry: (typeof delivery.deliveries)[number]) =>
    JSON.stringify([delivery.destination, entry.id, entry.title, entry.createdAtMs, entry.error]);
  const canRetry = !disabled && allowed.some(chat => chat.chatId === delivery.destination?.chatId);
  const target = canRetry && selected
    ? delivery.deliveries.find(entry => entry.status === "failed" && revision(entry) === selected)
    : undefined;
  const warning="Check Telegram first. A retry could deliver the same message twice.";
  function preview(id:string){
    const entry=delivery.deliveries.find(r=>r.id===id);
    if (!entry || entry.status !== "failed" || !canRetry) {
      select("");
      return "This delivery cannot be retried.";
    }
    select(revision(entry));
    return entry.title+". "+warning+" Say retry selected delivery.";
  }
  async function retry(){
    if(!target||disabled||!delivery.destination)return "Delivery changed. Check Telegram.";
    select("");
    await run({action:"retryWorkflowDelivery",id:target.id});
    return "Check the delivery status for the result.";
  }
  useVoiceActions(macDesktop?[
    {phrases:["read telegram deliveries"],run:()=>delivery.deliveries.map((r,i)=>(i+1)+". "+r.title+". "+r.status).join(". ")||"No deliveries."},
    {phrases:["review telegram delivery"],prefix:"review telegram delivery",run:v=>preview(delivery.deliveries[Number(v)-1]?.id??"")},
    {phrases:["close delivery review"],run:()=>{select("");return "Closed delivery review."}},
  ]:[]);
  useConfirmedAction("telegram.retry",["retry selected delivery"],macDesktop&&target&&!disabled&&delivery.destination?{
    revision:selected,
    preview:target.title+". "+warning,confirm:"delivery retry",execute:retry
  }:null);
  return (
    <div className="space-y-3 border-t border-border px-3 py-3">
      <div>
        <h3 className="text-sm font-medium">Automation notifications</h3>
        <p className="text-xs text-muted-foreground">Send this machine’s workflow results and approval links to an allowed private chat.</p>
      </div>
      <form className="grid gap-2" onSubmit={(event) => {
        event.preventDefault();
        if (chatId && origin.trim()) void run({ action: "setWorkflowDestination", destination: { chatId, reviewOrigin: origin.trim() } });
      }}>
        <label className="grid gap-1 text-xs">
          <span id="telegram-workflow-chat">Notification chat</span>
          <select aria-labelledby="telegram-workflow-chat" value={chatId} disabled={disabled} onChange={(event) => setChatId(event.target.value)}
            className="min-w-0 rounded-md border border-border bg-background px-2 py-2">
            <option value="">Choose an allowed chat</option>
            {allowed.map((chat) => <option key={chat.chatId} value={chat.chatId}>{chat.label}</option>)}
          </select>
        </label>
        <label className="grid gap-1 text-xs">
          HTTPS Orbit address
          <Input type="url" required maxLength={300} value={origin} placeholder="https://orbit.example.com"
            onChange={(event) => setOrigin(event.target.value)} disabled={disabled} />
        </label>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" type="submit" disabled={disabled || !chatId || !origin.trim()}>Save destination</Button>
          {delivery.destination && <Button size="sm" variant="outline" type="button" disabled={disabled}
            onClick={() => void run({ action: "setWorkflowDestination", destination: null })}>Turn off</Button>}
        </div>
      </form>
      {delivery.deliveries.length > 0 && <ul aria-label="Automation deliveries" className="divide-y divide-border/70">
        {delivery.deliveries.map((entry,index) => (
          <li key={entry.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs">
            <div className="min-w-0 basis-48 flex-1">
              <p className="break-words font-medium">{macDesktop?(index+1)+". ":""}{entry.title}</p>
              <p className="text-muted-foreground">{entry.error ?? { queued: "Queued", sending: "Sending", sent: "Delivered", failed: "Delivery failed", cancelled: "Cancelled" }[entry.status]}</p>
            </div>
            {entry.status === "failed" && <Button size="sm" variant="outline" disabled={macDesktop ? !canRetry : disabled}
              onClick={() => macDesktop?preview(entry.id):void run({ action: "retryWorkflowDelivery", id: entry.id })}>Retry delivery</Button>}
            {macDesktop&&entry.id===target?.id&&<div className="flex flex-wrap items-center gap-2">
              <span role="status">{warning}</span>
              <Button size="sm" type="button" variant="outline" onClick={()=>select("")}>Cancel</Button>
              <Button size="sm" type="button" disabled={disabled} onClick={()=>void retry()}>Confirm retry</Button>
            </div>}
          </li>
        ))}
      </ul>}
    </div>
  );
}
