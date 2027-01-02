import { macDesktop, computerName } from "../../lib/macDefaults";
import { useVoiceActions } from "../voice/voiceActions";
import { useConfirmedAction } from "../voice/useConfirmedShortcut";
import { useRef, useState } from "react";

import { Field, FilterChip, TextArea, TextInput } from "./controls";
import { Button } from "../../components/ui/button";
import { Dialog } from "./Dialog";
import {
  draftToEntry,
  EMPTY_DRAFT,
  parseMcpJson,
  validateServer,
  type ServerDraft,
  type ServerEntry,
} from "./mcpForm";

const MONO = "font-[family-name:var(--orbit-font-mono)]";

/** Add one server by its command and arguments, or by its address. */
export function AddServerDialog({
  initial,
  open,
  existingNames,
  busy,
  onAdd,
  onClose,
}: {
  readonly initial?: ServerDraft | undefined;
  readonly open: boolean;
  readonly existingNames: ReadonlyArray<string>;
  readonly busy: boolean;
  readonly onAdd: (entry: ServerEntry) => Promise<boolean>;
  readonly onClose: () => void;
}) {
  const [draft, setDraft] = useState<ServerDraft>(initial ?? EMPTY_DRAFT);
  const [touched, setTouched] = useState(false);
  const errors = validateServer(draft, existingNames);
  const patch = (next: Partial<ServerDraft>) => setDraft({ ...draft, ...next });
  const close = () => {
    setDraft(EMPTY_DRAFT);
    setTouched(false);
    onClose();
  };
  const shown = touched ? errors : {};
  const form = useRef<HTMLDivElement>(null);
  useVoiceActions(
    open && !busy
      ? [
          {
            phrases: ["plugin name"],
            prefix: "plugin name",
            run: (name) => {
              patch({ name });
              return "Name updated.";
            },
          },
          {
            phrases: ["use local command"],
            run: () => {
              patch({ mode: "command" });
              return "Local command. Enter executable details on screen.";
            },
          },
          {
            phrases: ["use web address"],
            run: () => {
              patch({ mode: "url" });
              return "Remote server. Enter the address on screen.";
            },
          },
          {
            phrases: ["review plugin draft"],
            run: () => {
              setTouched(true);
              return Object.keys(errors).length
                ? "Check " + Object.keys(errors).join(", ")
                : "Ready to save " + draft.name + " as a disabled server.";
            },
          },
        ]
      : [],
  );
  useConfirmedAction(
    "plugin.add",
    ["save plugin draft"],
    open && !busy && !Object.keys(errors).length
      ? {
          within: form,
          revision: JSON.stringify(draft),
          preview:
            "Save " +
            draft.name +
            " as a disabled " +
            (draft.mode === "url" ? "remote" : "local") +
            " server?",
          confirm: "plugin save",
          execute: async () => {
            if (!(await onAdd(draftToEntry(draft)))) return "Server could not be added.";
            close();
            return "Server added and disabled.";
          },
        }
      : null,
  );
  return (
    <Dialog
      open={open}
      title="Add an MCP server"
      onClose={close}
      footer={
        <>
          <Button size="orbit" variant="outline" onClick={close}>
            Cancel
          </Button>
          <Button
            size="orbit"
            variant="default"
            disabled={busy}
            onClick={async () => {
              setTouched(true);
              if (Object.keys(errors).length > 0) return;
              if (await onAdd(draftToEntry(draft))) close();
            }}
          >
            Add server
          </Button>
        </>
      }
    >
      <div ref={form} className="flex flex-col gap-3">
        <Field label="Name" error={shown.name}>
          {(id) => (
            <TextInput
              id={id}
              value={draft.name}
              aria-invalid={shown.name !== undefined}
              onChange={(event) => patch({ name: event.target.value })}
              autoFocus
            />
          )}
        </Field>
        <div role="group" aria-label="How it runs" className="flex gap-2">
          <FilterChip
            label="Command"
            pressed={draft.mode === "command"}
            onClick={() => patch({ mode: "command" })}
          />
          <FilterChip
            label="Web address"
            pressed={draft.mode === "url"}
            onClick={() => patch({ mode: "url" })}
          />
        </div>
        {draft.mode === "command" ? (
          <>
            <Field label="Command" error={shown.command}>
              {(id) => (
                <TextInput
                  id={id}
                  data-speech-action="manual"
                  value={draft.command}
                  placeholder="npx"
                  spellCheck={false}
                  className={MONO}
                  aria-invalid={shown.command !== undefined}
                  onChange={(event) => patch({ command: event.target.value })}
                />
              )}
            </Field>
            <Field label="Arguments">
              {(id) => (
                <TextInput
                  id={id}
                  data-speech-action="manual"
                  value={draft.args}
                  placeholder="-y my-server --read-only"
                  spellCheck={false}
                  className={MONO}
                  onChange={(event) => patch({ args: event.target.value })}
                />
              )}
            </Field>
          </>
        ) : (
          <Field label="Address" error={shown.url} hint={macDesktop ? "Use the full MCP endpoint. Select a supported server after adding it to sign in with your browser." : "Use the full MCP endpoint. URL tests send no credentials."}>
            {(id) => (
              <TextInput
                id={id}
                data-speech-action="manual"
                value={draft.url}
                placeholder="https://example.com/mcp"
                spellCheck={false}
                className={MONO}
                aria-invalid={shown.url !== undefined}
                onChange={(event) => patch({ url: event.target.value })}
              />
            )}
          </Field>
        )}
        <p className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-3)]">
          {macDesktop
            ? `New servers are off and untrusted. Testing can run a command on this ${computerName}. Review the source before enabling and trusting it.`
            : "A new server starts off and untrusted. Test it, then turn it on."}
        </p>
      </div>
    </Dialog>
  );
}

/** Paste the JSON of a Claude Desktop config. The dialog shows what it found before it imports. */
export function PasteDialog({
  open,
  existingNames,
  busy,
  onImport,
  onClose,
}: {
  readonly open: boolean;
  readonly existingNames: ReadonlyArray<string>;
  readonly busy: boolean;
  readonly onImport: (entries: ReadonlyArray<ServerEntry>) => Promise<boolean>;
  readonly onClose: () => void;
}) {
  const [text, setText] = useState("");
  const result = text.trim() === "" ? null : parseMcpJson(text);
  const fresh = result?.ok
    ? result.servers.filter(
        (server) => !existingNames.some((name) => name.toLowerCase() === server.name.toLowerCase()),
      )
    : [];
  const close = () => {
    setText("");
    onClose();
  };
  const importPanel = useRef<HTMLSpanElement>(null);
  useVoiceActions(
    open
      ? [
          {
            phrases: ["review plugin import"],
            run: () => fresh.length + " new servers. Review configuration on screen.",
          },
        ]
      : [],
  );
  useConfirmedAction(
    "plugin.import",
    ["save plugin import"],
    open && !busy && fresh.length
      ? {
          within: importPanel,
          revision: JSON.stringify(fresh),
          preview: "Import " + fresh.length + " disabled servers from the reviewed configuration?",
          confirm: "plugin import",
          execute: async () => {
            if (!(await onImport(fresh)))
              return "Import incomplete. Review the server list before retrying.";
            close();
            return "Servers imported and disabled.";
          },
        }
      : null,
  );
  return (
    <Dialog
      wide
      open={open}
      title="Paste MCP JSON"
      onClose={close}
      footer={
        <>
          <Button size="orbit" variant="outline" onClick={close}>
            Cancel
          </Button>
          <span ref={importPanel} className="sr-only">
            {fresh.length} new servers
          </span>
          <Button
            size="orbit"
            variant="default"
            disabled={busy || fresh.length === 0}
            onClick={async () => {
              if (await onImport(fresh)) close();
            }}
          >
            {fresh.length > 1 ? `Import ${fresh.length} servers` : "Import server"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Field label="JSON" hint="The whole file, a list of servers or one server.">
          {(id) => (
            <TextArea
              id={id}
              data-speech-action="manual"
              value={text}
              spellCheck={false}
              placeholder={
                '{ "mcpServers": { "files": { "command": "npx", "args": ["-y", "files-mcp"] } } }'
              }
              className={`min-h-44 ${MONO} text-[length:var(--orbit-text-caption)]`}
              onChange={(event) => setText(event.target.value)}
            />
          )}
        </Field>
        {result === null ? null : result.ok ? (
          <div role="status" className="flex flex-col gap-1 text-[length:var(--orbit-text-body)]">
            <p>
              Found {result.servers.length} {result.servers.length === 1 ? "server" : "servers"}:{" "}
              <span className={MONO}>{result.servers.map((server) => server.name).join(", ")}</span>
            </p>
            {fresh.length < result.servers.length ? (
              <p className="text-[var(--orbit-warn)]">
                {result.servers.length - fresh.length} already{" "}
                {result.servers.length - fresh.length === 1 ? "exists" : "exist"} and{" "}
                {result.servers.length - fresh.length === 1 ? "is" : "are"} skipped.
              </p>
            ) : null}
            {result.skipped.length > 0 ? (
              <p className="text-[var(--orbit-warn)]">
                Skipped, no command or address: {result.skipped.join(", ")}.
              </p>
            ) : null}
            {result.envIgnored > 0 ? (
              <p className="text-[var(--orbit-fg-2)]">
                {result.envIgnored} secret {result.envIgnored === 1 ? "value was" : "values were"}{" "}
                not copied. Add {result.envIgnored === 1 ? "it" : "them"} again in your secrets
                file.
              </p>
            ) : null}
          </div>
        ) : (
          <p
            role="alert"
            className="text-[length:var(--orbit-text-body)] text-[var(--orbit-danger)]"
          >
            {result.error}
          </p>
        )}
      </div>
    </Dialog>
  );
}
