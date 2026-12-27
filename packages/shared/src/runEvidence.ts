import * as DateTime from "effect/DateTime";

/** The part of a projected turn item that this file reads. Other item kinds pass through untouched. */
export interface EvidenceItem {
  readonly position: number;
  readonly visibility?: string;
  readonly item: {
    readonly type: string;
    readonly id?: string;
    readonly runId?: string | null;
    readonly parentItemId?: string | null;
    readonly completedAt?: DateTime.Utc | null;
    readonly verification?:
      | { readonly input: string | null; readonly result: string | null }
      | undefined;
    readonly startedAt?: DateTime.Utc | null;
    readonly updatedAt?: DateTime.Utc;
  };
}

/** A project agent can reuse the same thread for successive Board tasks. */
export function taskEvidenceItems<T extends EvidenceItem>(
  entries: ReadonlyArray<T>,
  run: { readonly threadId: string; readonly startedAt: string },
  runs: ReadonlyArray<{ readonly threadId: string; readonly startedAt: string }>,
): ReadonlyArray<T> {
  const siblings = runs.filter((row) => row.threadId === run.threadId);
  const start = Date.parse(run.startedAt);
  if (siblings.filter((row) => Date.parse(row.startedAt) === start).length !== 1) return [];
  const end = Math.min(
    ...siblings.map((row) => Date.parse(row.startedAt)).filter((time) => time > start),
  );
  return entries.filter(({ item }) => {
    const time = item.startedAt ?? item.updatedAt;
    if (!time) return siblings.length === 1;
    const at = DateTime.toEpochMillis(time);
    return start <= at && at < end;
  });
}

/** The tone of a label. It is a subset of the status tones of the window. */
export type EvidenceTone = "success" | "warn" | "danger";

export interface RunEvidence {
  readonly label:
    | "Failed"
    | "Check failed"
    | "Verified"
    | "Reported done"
    | "Stale"
    | "Needs approval"
    | "Check required";
  readonly blocked: boolean;
  readonly records: readonly CheckRecord[];
  readonly tone: EvidenceTone;
  /** One sentence that says what was seen and what was not. */
  readonly detail: string;
  readonly verifiedCommand?: string;
}

const DIRECT_CHECK =
  /^(?:(?:\.\/node_modules\/\.bin\/)?(?:vitest|jest|mocha|pytest|(?:python3?|uv run python)[ \t]+-m[ \t]+(?:pytest|unittest)|tsc|vp[ \t]+(?:test|check))|cargo[ \t]+(?:test|check|clippy|build)|go[ \t]+(?:test|vet|build)|swift[ \t]+(?:test|build)|make[ \t]+(?:test|check))(?=[ \t]|$)/;
const SCRIPT_CHECK =
  /^(?:npm|pnpm|yarn|bun)(?:[ \t]+run)?[ \t]+(?:test|check|typecheck|build|lint)(?::[\w-]+)*(?=[ \t]|$)/;
const EXEC_PREFIX = /^(?:(?:npm|pnpm|yarn|bun)[ \t]+exec[ \t]+(?:--[ \t]+)?|npx[ \t]+)/;
const PNPM_FILTER = /^pnpm(?:[ \t]+--filter(?:[ \t]+|=)[\w@/.-]+)+[ \t]+/;
const CHANGE_DIRECTORY = /^cd[ \t]+(?:--[ \t]+)?[\w./~+-]+[ \t]*&&[ \t]*/;
const CHECK_ARGUMENTS = /^[\w \t./:@=+,%*~-]+$/;
const NON_CHECK_FLAG =
  /(?:^|[ \t])--(?:pass-?with-?no-?tests|no-?fail|allow-?empty|help|version|list(?:-?tests)?|collect-only|co|show-?config|init|dry-run)(?=[ \t=]|$)/i;

/** Count a check whose command status reflects the check itself. Allow a leading directory change. */
export function isCheckCommand(command: string): boolean {
  if (/[\r\n\u2028\u2029]/.test(command)) return false;
  const source = command.trim();
  if (/^cd[ \t]+(?:--[ \t]+)?(?:\/|~)/.test(source) || /(?:^|[ \t/])\.\.(?=[/ \t]|$)/.test(source))
    return false;
  const input = source.replace(CHANGE_DIRECTORY, "");
  if (
    /(?:^|[ \t])(?:--(?:cwd|prefix|dir|project-dir|manifest-path|work-tree|git-dir)|-C)(?:[ \t=]|$)/.test(
      input,
    )
  )
    return false;
  if (!CHECK_ARGUMENTS.test(input)) return false;
  const check = input.replace(PNPM_FILTER, "pnpm ");
  const direct = check.replace(EXEC_PREFIX, "");
  if (
    /^make[ \t]/.test(direct) &&
    /[ \t]-(?:[a-zA-Z]*[nqt]|-just-print|--?recon)(?=[ \t]|$)/.test(check)
  )
    return false;
  return (
    (SCRIPT_CHECK.test(check) || DIRECT_CHECK.test(direct)) &&
    !NON_CHECK_FLAG.test(check) &&
    !/(?:^|[ \t])-[hV](?=[ \t]|$)/.test(check)
  );
}

const FILE_WRITE_COMMAND =
  /^(?:(?:cp|mv|rm|touch|mkdir|rmdir|truncate|install|tee)(?=[ \t]|$)|git[ \t]+(?:apply|checkout|switch|restore|reset|merge|rebase|pull|cherry-pick|clean|stash)(?=[ \t]|$)|sed(?=[ \t]).*[ \t]-[Enr]*i)/;

/** Obvious file writes can happen inside a shell tool without a separate file-change item. */
function writesFile(command: string): boolean {
  // Mask quoted strings and escaped characters before looking for shell operators.
  const shell = command.replace(/'(?:[^']*)'|"(?:[^"\\]|\\[\s\S])*"|\\[\s\S]/g, "_");
  return (
    />(?!&[0-9-]+(?:[ \t;&|]|$))/.test(shell) ||
    shell.split(/[;&|\r\n]+/).some((part) => {
      const input = part.trim();
      // Inspect read-only forms of git apply separately.
      if (
        /^git[ \t]+apply\b/.test(input) &&
        /[ \t]--(?:check|stat|numstat|summary)(?=[ \t]|$)/.test(input) &&
        !/[ \t]--apply(?=[ \t]|$)/.test(input)
      )
        return false;
      return FILE_WRITE_COMMAND.test(input);
    })
  );
}

interface CommandRun {
  readonly input: string;
  readonly exitCode: number | undefined;
  readonly outputIndicatesFailure: boolean;
}

function asCommand(entry: EvidenceItem): CommandRun | null {
  if (entry.item.type !== "command_execution") return null;
  const raw = entry.item as {
    readonly input?: unknown;
    readonly exitCode?: unknown;
    readonly status?: unknown;
    readonly output?: unknown;
    readonly outputIndicatesFailure?: unknown;
  };
  if (typeof raw.input !== "string") return null;
  return {
    input: raw.input,
    exitCode:
      raw.status !== undefined && raw.status !== "completed" && raw.status !== "failed"
        ? undefined
        : typeof raw.exitCode === "number"
          ? raw.exitCode
          : exitCodeFromStatus(raw.status, raw.output),
    outputIndicatesFailure: raw.outputIndicatesFailure === true || raw.status === "failed",
  };
}

export interface CheckRecord {
  readonly id: string;
  readonly command: string;
  readonly required: boolean;
  readonly position: number;
  readonly runId: string | null;
  readonly itemId: string | null;
  readonly revision: string | null;
  readonly timestamp: string | null;
  readonly exitCode: number | undefined;
  readonly result: "passed" | "failed" | "stale" | "missing" | "unknown";
  readonly failed: boolean;
}

export interface VerificationOptions {
  readonly required?: readonly string[] | undefined;
  readonly currentRevision?: string | null;
  readonly approval?: boolean;
}

const identity = (value: string) => value.trim().replace(/[ \t]+/g, " ");

function family(command: string) {
  const program = command
    .trim()
    .replace(CHANGE_DIRECTORY, "")
    .replace(PNPM_FILTER, "pnpm ")
    .replace(EXEC_PREFIX, "")
    .replace(
      /^(?:(?:npm|pnpm|bun|yarn)(?: run)? |(?:cargo|go|swift|make|vp) |(?:python3?|uv run python) -m |\.\/node_modules\/\.bin\/)/,
      "",
    );
  if (/^(?:test|vitest|jest|pytest|unittest|mocha)\b/.test(program)) return "test suite";
  if (/^build\b/.test(program)) return "build";
  if (/^(?:tsc|typecheck)\b/.test(program)) return "typecheck";
  if (/^(?:lint|clippy|vet)\b/.test(program)) return "lint";
  return "";
}

export function requiredChecks(...sources: readonly (string | null | undefined)[]): string[] {
  const required = new Set<string>();
  for (const source of sources) {
    for (const line of source?.split(/\r?\n/) ?? []) {
      const text = line.trim().replace(/^[-*]\s+/, "");
      const directive =
        /^(?:(?:orbit|required)\s+)?(?:checks?|tests?|verification|build)\s*:\s*(.*)$/i.exec(text);
      const body = (directive?.[1] ?? text).replace(
        /^(?:(?:please|must|required to)\s+)?run\s+/i,
        "",
      );
      if (
        !directive &&
        body === text &&
        !isCheckCommand(body) &&
        !/^(?:\x60|(?:tests?|build|typecheck|lint) must pass\b)/i.test(body)
      )
        continue;
      const parts = body.replace(/[.]$/, "").split(/\s*(?:&&|;|,\s+|\s+and\s+)\s*/);
      const whole = body.replace(/^[\x60]|[\x60.]$/g, "");
      if (isCheckCommand(whole)) {
        required.add(identity(whole));
        continue;
      }
      for (const part of parts) {
        const cmd = part
          .replace(/^run\s+/i, "")
          .replace(/^\x60([^\x60]+)\x60(?:\s+(?:must pass|passes))?$/i, "$1")
          .trim();
        if (isCheckCommand(cmd)) required.add(identity(cmd));
        else if (
          /^(?:the )?(?:full )?(?:tests?|test suite|build|typecheck|lint)(?: (?:must )?(?:pass|passes|succeeds?))?$/i.test(
            cmd,
          )
        ) {
          const kind = cmd.match(/\b(?:tests?|build|typecheck|lint)\b/i)?.[0]?.toLowerCase();
          if (kind) required.add(kind.startsWith("test") ? "test suite" : kind);
        } else if (
          directive &&
          /^(?:\x60|(?:npm|pnpm|yarn|bun|cargo|swift|pytest|go|make|tsc|vitest|jest|npx|cd)\b)/.test(
            part,
          )
        )
          required.add("unrecognized check command");
      }
    }
  }
  return [...required];
}

function local(entries: readonly EvidenceItem[]) {
  return entries
    .filter((e) => e.visibility === undefined || e.visibility === "local")
    .sort((a, b) => a.position - b.position);
}

export function checkRecords(
  entries: readonly EvidenceItem[],
  options: VerificationOptions = {},
): CheckRecord[] {
  const ordered = local(entries);
  const required = new Set((options.required ?? []).map(identity));
  const records: CheckRecord[] = [];
  let edit = -Infinity;
  let lastEditTime = -Infinity;
  let revision = options.currentRevision;
  const changedPaths = new Set<string>();
  for (const { position, item } of ordered) {
    const cmd = asCommand({ position, item });
    if (item.type === "file_change" || (cmd && writesFile(cmd.input))) {
      edit = position;
      if (item.type === "file_change") {
        const change = item as { fileName?: string; changes?: readonly { path: string }[] };
        for (const path of change.changes?.length
          ? change.changes.map((c) => c.path)
          : [change.fileName])
          if (path) changedPaths.add(path.replace(/^\.\//, ""));
      }
      const end = item.completedAt ?? item.updatedAt;
      if (end) lastEditTime = Math.max(lastEditTime, DateTime.toEpochMillis(end));
    }
    if (options.currentRevision === undefined && item.verification)
      revision = item.verification.result;
  }
  for (const entry of ordered) {
    const { item, position } = entry;
    const cmd = asCommand(entry);
    if (item.parentItemId || !cmd || !isCheckCommand(cmd.input)) continue;
    const id = identity(cmd.input);
    const proof = item.verification;
    const at = item.completedAt ?? item.updatedAt;
    const changed =
      position <= edit ||
      (!!item.startedAt && DateTime.toEpochMillis(item.startedAt) < lastEditTime) ||
      (!!proof?.input && !!proof.result && proof.input !== proof.result) ||
      (revision !== undefined && !!proof?.result && proof.result !== revision);
    const subdir = /^cd[ \t]+(?:--[ \t]+)?([\w./+-]+)[ \t]*&&/
      .exec(id)?.[1]
      ?.replace(/^\.\//, "")
      .replace(/\/+$/, "");
    const unrelated =
      subdir &&
      subdir !== "." &&
      changedPaths.size &&
      ![...changedPaths].some(
        (path) =>
          path.startsWith(subdir + "/") ||
          (path.startsWith("/") && path.includes("/" + subdir + "/")),
      );
    const unbound =
      unrelated ||
      (proof && (!proof.input || !proof.result)) ||
      (!proof && (revision !== undefined || !!item.runId || required.size > 0));
    records.push({
      id,
      command: cmd.input,
      required: required.has(id),
      position,
      runId: item.runId ?? null,
      itemId: item.id ?? null,
      revision: proof?.input ?? null,
      timestamp: at ? DateTime.formatIso(at) : null,
      exitCode: cmd.exitCode,
      failed: cmd.outputIndicatesFailure || (cmd.exitCode !== undefined && cmd.exitCode !== 0),
      result: changed
        ? "stale"
        : cmd.exitCode === undefined
          ? "unknown"
          : cmd.exitCode !== 0 || cmd.outputIndicatesFailure
            ? "failed"
            : unbound
              ? "unknown"
              : "passed",
    });
  }
  const seen = new Set(records.map((r) => r.id));
  for (const id of required) {
    const selected = records.findLastIndex((r) => family(r.command) === id);
    if (selected < 0) continue;
    seen.add(id);
    records[selected] = { ...records[selected]!, required: true };
  }
  for (const id of required)
    if (!seen.has(id))
      records.push({
        id,
        command: id,
        required: true,
        position: -1,
        runId: null,
        itemId: null,
        revision: null,
        timestamp: null,
        exitCode: undefined,
        result: "missing",
        failed: false,
      });
  return records;
}

export function recordedRunChecks(entries: ReadonlyArray<EvidenceItem>) {
  return checkRecords(entries).flatMap(({ position, command, exitCode, result }) =>
    exitCode === undefined
      ? []
      : [
          {
            position,
            command,
            exitCode,
            passed: result === "passed",
            ...(result === "stale" || result === "unknown"
              ? { inconclusive: result === "stale" ? "Stale" : "Unconfirmed" }
              : {}),
          },
        ],
  );
}

/**
 * Some providers (Claude) send no exit code for a command: the tool call is "completed" when the command exited with 0 and "failed" with the text
 * "Exit code N" in the output when it did not. Without this, a check by such an agent could never be Verified. A running or unknown status says nothing.
 */
function exitCodeFromStatus(status: unknown, output: unknown): number | undefined {
  if (status === "completed") return 0;
  if (status !== "failed") return undefined;
  const code = typeof output === "string" ? /Exit code (\d+)/.exec(output)?.[1] : undefined;
  return Number(code) || 1;
}

const short = (command: string): string =>
  command.length > 60 ? `${command.slice(0, 57)}...` : command;

export function runEvidence(
  settled: "done" | "failed" | null,
  entries: ReadonlyArray<EvidenceItem>,
  options: VerificationOptions = {},
): RunEvidence | null {
  if (!settled && !options.approval) return null;
  const records = checkRecords(entries, options);
  const blocked = (
    label: RunEvidence["label"],
    detail: string,
    tone: EvidenceTone = "warn",
  ): RunEvidence => ({ label, detail, tone, records, blocked: true });
  if (options.approval)
    return blocked("Needs approval", "Waiting for owner approval before proceeding.");
  if (settled === "failed") return blocked("Failed", "The run ended with an error.", "danger");
  const latest = new Map<string, CheckRecord>();
  const failures = new Set<string>();
  for (const record of records) {
    if (record.failed) failures.add(record.id);
    if (record.result === "passed") failures.delete(record.id);
    latest.set(record.id, record);
  }
  const checks = [...latest.values()];
  const failed = checks.find((c) => c.result === "failed");
  if (failed)
    return blocked(
      "Check failed",
      short(failed.command) + " failed. Rerun that check after fixing the issue.",
      "danger",
    );
  const needed = checks.find(
    (c) => c.required && (c.result === "missing" || c.result === "unknown"),
  );
  if (needed)
    return blocked("Check required", "No current result for " + short(needed.command) + ".");
  const passed = checks.filter((c) => c.result === "passed");
  const stale = checks.find(
    (c) => c.result === "stale" && (c.required || failures.has(c.id) || !passed.length),
  );
  if (stale)
    return blocked(
      "Stale",
      short(stale.command) + " needs to be repeated against the latest inputs.",
    );
  const unknown = checks.find(
    (c) => c.result === "unknown" && (failures.has(c.id) || passed.length),
  );
  if (unknown)
    return blocked(
      "Check required",
      "The result of " + short(unknown.command) + " could not be confirmed.",
    );
  const last = records.findLast((r) => r.result === "passed" && latest.get(r.id) === r);
  if (last)
    return {
      label: "Verified",
      tone: "success",
      records,
      blocked: false,
      verifiedCommand: last.command,
      detail:
        passed.length > 1
          ? passed.length + " checks passed on the same revision."
          : short(last.command) + " passed.",
    };
  return {
    label: "Reported done",
    tone: "warn",
    records,
    blocked: false,
    detail: "The agent finished without an independently confirmed check.",
  };
}
