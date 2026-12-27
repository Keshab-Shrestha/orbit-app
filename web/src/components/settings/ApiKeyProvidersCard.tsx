import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@orbit/client-runtime/state/runtime";
import type {
  ApiKeyProviderActionInput,
  ApiKeyProviderTestResult,
  EnvironmentId,
} from "@orbit/contracts";
import { useState } from "react";

import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { ConfirmButton } from "../../orbit/knowledge/controls";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import {
  apiKeyEntriesView,
  apiKeyFormView,
  draftFromEntry,
  EMPTY_API_KEY_FORM,
  isTestResult,
  KEEP_KEY_NOTE,
  modelsCountLabel,
  testResultView,
} from "./ApiKeyProvidersCard.logic";

// ADR-092 and ADR-093. Connect a provider with an API key. The key field is write-only: the sidecar never sends it back.

export function ApiKeyProvidersCard({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const isLocal = primaryEnvironmentId === environmentId;
  const listQuery = useEnvironmentQuery(
    isLocal ? serverEnvironment.apiKeyProvidersList({ environmentId, input: {} }) : null,
  );
  const act = useAtomCommand(serverEnvironment.apiKeyProvidersAction, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<
    Readonly<Record<string, ApiKeyProviderTestResult>>
  >({});
  const [problem, setProblem] = useState<string | null>(null);
  const [draft, setDraft] = useState(EMPTY_API_KEY_FORM);

  // The keys live on this Mac. A remote environment gets no form.
  if (!isLocal)
    return (
      <p id="provider-keys" className="text-xs text-muted-foreground">
        Manage API keys on the host that stores them.
      </p>
    );

  const entries = apiKeyEntriesView(listQuery.data);
  const view = apiKeyFormView(draft, entries.length, busy);

  const run = async (input: ApiKeyProviderActionInput) => {
    if (busy || testingId !== null) return;
    setBusy(true);
    setProblem(null);
    const result = await act({ environmentId, input });
    setBusy(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result as never)) {
        const cause = squashAtomCommandFailure(result as never);
        setProblem(cause instanceof Error ? cause.message : String(cause));
      }
    } else if (input.action === "save" || input.action === "update") {
      // The key never stays in the page after a save.
      setDraft(EMPTY_API_KEY_FORM);
    }
    listQuery.refresh();
  };

  const runTest = async (instanceId: string) => {
    if (busy || testingId !== null) return;
    setTestingId(instanceId);
    setProblem(null);
    const result = await act({ environmentId, input: { action: "test", instanceId } });
    setTestingId(null);
    if (result._tag === "Success" && isTestResult(result.value)) {
      setTestResults({ ...testResults, [instanceId]: result.value });
    } else if (result._tag === "Failure" && !isAtomCommandInterrupted(result as never)) {
      const cause = squashAtomCommandFailure(result as never);
      setProblem(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const shownProblem = problem ?? view.problem ?? listQuery.error;

  return (
    <SettingsSection id="provider-keys" title="API keys">
      {entries.map((entry) => {
        const testResult = testResults[entry.instanceId];
        const shown = testResult === undefined ? null : testResultView(testResult);
        return (
          <SettingsRow
            key={entry.instanceId}
            title={
              <span className="inline-flex items-center gap-2">
                {entry.label}
                <Badge variant="success" size="sm">
                  Key saved
                </Badge>
              </span>
            }
            description={
              <>
                {`Sends chats to ${entry.host}. ${modelsCountLabel(entry.models.length)}.`}
                {shown === null ? null : (
                  <span
                    role={shown.tone === "error" ? "alert" : "status"}
                    className={
                      shown.tone === "error"
                        ? "ml-2 text-destructive-foreground"
                        : "ml-2 text-muted-foreground"
                    }
                  >
                    {shown.text}
                  </span>
                )}
              </>
            }
            control={
              <div className="flex shrink-0 items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || testingId !== null}
                  onClick={() => {
                    setProblem(null);
                    setDraft(draftFromEntry(entry));
                  }}
                >
                  Edit
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || testingId !== null}
                  onClick={() => void runTest(entry.instanceId)}
                >
                  {testingId === entry.instanceId ? "Testing..." : "Test"}
                </Button>
                <ConfirmButton
                  label="Remove"
                  confirmLabel="Remove provider"
                  disabled={busy || testingId !== null}
                  onConfirm={() => void run({ action: "remove", instanceId: entry.instanceId })}
                />
              </div>
            }
          />
        );
      })}
      <SettingsRow
        title={view.isEditing ? "Edit API key provider" : "Add API key provider"}
        description="Use the Claude-compatible (Anthropic-style) address of the provider. For example DeepSeek: https://api.deepseek.com/anthropic"
        control={
          <div className="flex min-w-0 w-full flex-col gap-2 @min-[38rem]/settings-row:w-auto @min-[38rem]/settings-row:flex-row">
            <Input
              size="sm"
              className="w-full @min-[38rem]/settings-row:w-36"
              placeholder="Name"
              aria-label="Name"
              autoComplete="off"
              value={draft.label}
              onChange={(event) => setDraft({ ...draft, label: event.target.value })}
            />
            <Input
              size="sm"
              className="w-full @min-[38rem]/settings-row:w-64"
              placeholder="https://api.example.com/anthropic"
              aria-label="Base URL"
              autoComplete="off"
              value={draft.baseUrl}
              onChange={(event) => setDraft({ ...draft, baseUrl: event.target.value })}
            />
          </div>
        }
      />
      <SettingsRow
        title="Models (optional)"
        description="One name per line or comma separated. The first name is used for Test."
        control={
          <Textarea
            size="sm"
            className="w-full @min-[32rem]/settings-row:w-80"
            rows={3}
            placeholder="model-name"
            aria-label="Models"
            autoComplete="off"
            value={draft.modelsText}
            onChange={(event) => setDraft({ ...draft, modelsText: event.target.value })}
          />
        }
      />
      <SettingsRow
        title="API key"
        description={
          view.isEditing
            ? `${view.hostLine} ${KEEP_KEY_NOTE}.`
            : `${view.hostLine} Orbit never shows the key again.`
        }
        control={
          <div className="flex min-w-0 w-full items-center gap-2">
            <Input
              type="password"
              autoComplete="off"
              size="sm"
              className="min-w-0 flex-1 @min-[32rem]/settings-row:w-56"
              placeholder={view.isEditing ? KEEP_KEY_NOTE : "Paste key"}
              aria-label="API key"
              value={draft.apiKey}
              onChange={(event) => setDraft({ ...draft, apiKey: event.target.value })}
            />
            <Button
              size="sm"
              disabled={!view.canSave || testingId !== null}
              onClick={() => {
                if (view.saveAction !== null) void run(view.saveAction);
              }}
            >
              {view.isEditing ? "Save changes" : "Save"}
            </Button>
            {view.isEditing ? (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  setProblem(null);
                  setDraft(EMPTY_API_KEY_FORM);
                }}
              >
                Cancel
              </Button>
            ) : null}
          </div>
        }
      />
      {shownProblem ? (
        <p role="alert" className="px-4 pb-3 text-xs text-destructive-foreground">
          {shownProblem}
        </p>
      ) : null}
    </SettingsSection>
  );
}
