import {
  createContext,
  useContext,
  useRef,
  lazy,
  Suspense,
  useState,
  useMemo,
  useEffect,
  type ReactNode,
  type CSSProperties,
  type RefObject,
} from "react";
import {
  AuthTerminalOperateScope,
  AuthPreviewOperateScope,
  AuthOrchestrationOperateScope,
  type EnvironmentId,
} from "@orbit/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useEnvironmentScope } from "~/state/session";
import { primaryServerKeybindingsAtom } from "~/state/server";
import { useVisibleThreadShells } from "~/state/entities";
import { useProjectContentSearch } from "~/state/queries";
import { referenceProps } from "~/components/chat/orbitReferences";
import { Reply } from "../automations/ExecutionTimeline";
import { Pin, Columns2, Search, Terminal, Globe, MessageSquare, PanelLeft } from "lucide-react";
import type { Project } from "../api";
import { FileActivity } from "./FileActivity";

const Preview = lazy(() =>
  import("~/components/preview/PreviewPanel").then((m) => ({ default: m.PreviewPanel })),
);
const Console = lazy(() =>
  import("~/components/ThreadTerminalDrawer").then((m) => ({ default: m.TerminalViewport })),
);
type Scope = { environmentId: EnvironmentId; project: Project };
type Layout = { pins: string[]; recent: string[]; side: number; split: number; collapsed: boolean };
const defaults: Layout = { pins: [], recent: [], side: 24, split: 52, collapsed: false };
function layout(key: string): Layout {
  try {
    const data = JSON.parse(localStorage.getItem(key) ?? "null") as Layout;
    const safe = (a: unknown) =>
      Array.isArray(a) &&
      a.every(
        (p) => typeof p === "string" && p && !p.startsWith("/") && !p.split("/").includes(".."),
      );
    if (
      data &&
      safe(data.pins) &&
      safe(data.recent) &&
      data.side >= 15 &&
      data.side <= 42 &&
      data.split >= 25 &&
      data.split <= 75
    )
      return data;
  } catch {}
  return defaults;
}

type SearchHit = { path: string; query: string; replacement: string; line: number };
const SearchContext = createContext<SearchHit | null>(null);
export function EditorTools({
  path,
  environmentId,
  cwd,
  editor,
  code,
  editable,
  save,
}: {
  path: string;
  environmentId: EnvironmentId;
  cwd: string;
  editor: RefObject<HTMLTextAreaElement | null>;
  code: string;
  editable: boolean;
  save: (s: string) => void;
}) {
  const [query, find] = useState("");
  const [replacement, replace] = useState("");
  const hit = useContext(SearchContext);
  const details = useRef<HTMLDetailsElement>(null);
  const [review, setReview] = useState<string | null>(null);
  const [selected, setSelected] = useState("");
  useEffect(() => {
    setSelected("");
    setReview(null);
  }, [path, code]);
  const outline = useMemo(
    () =>
      code
        .split("\n")
        .flatMap((line, i) =>
          /^\s*(?:#{1,6} |(?:export |pub |async |default |public |private )*(?:class|def|function|fn|interface|struct|type|enum|const|trait|impl|func)\s+)/.test(
            line,
          )
            ? [{ line: i + 1, label: line.trim().slice(0, 90) }]
            : [],
        ),
    [code],
  );
  useEffect(() => {
    const el = editor.current;
    if (!el) return;
    const capture = () => setSelected(el.value.slice(el.selectionStart, el.selectionEnd));
    el.addEventListener("select", capture);
    el.addEventListener("keyup", capture);
    el.addEventListener("mouseup", capture);
    return () => {
      el.removeEventListener("select", capture);
      el.removeEventListener("keyup", capture);
      el.removeEventListener("mouseup", capture);
    };
  }, [editor, editable]);
  useEffect(() => {
    if (!hit || hit.path !== path || !details.current) return;
    find(hit.query);
    replace(hit.replacement);
    setReview(null);
    details.current.open = true;
    const el = editor.current;
    if (!el) return;
    const lines = el.value.split("\n");
    const start = hit.line <= 1 ? 0 : lines.slice(0, hit.line - 1).join("\n").length + 1;
    el.setSelectionRange(start, start + (lines[hit.line - 1]?.length ?? 0));
    el.scrollTo({top:(hit.line - 1) * parseFloat(getComputedStyle(el).lineHeight)});
  }, [hit, path, editor]);
  const changes = query
    ? code
        .split("\n")
        .flatMap((line, i) =>
          line.includes(query)
            ? [{ line, i, after: line.replaceAll(query, () => replacement) }]
            : [],
        )
    : [];
  const jump = (n: number) => {
    const el = editor.current;
    if (!el || !n) return;
    const lines = code.split("\n");
    const start = n === 1 ? 0 : lines.slice(0, n - 1).join("\n").length + 1;
    el.focus();
    el.setSelectionRange(start, start + (lines[n - 1]?.length ?? 0));
    el.scrollTo({top:(n - 1) * parseFloat(getComputedStyle(el).lineHeight)});
  };
  return (
    <div className="shrink-0 border-b px-2 py-1 text-xs">
      <div className="flex items-center gap-2">
        <button
          type="button"
          className="min-w-0 flex-1 truncate text-left text-muted-foreground"
          title={"Drag to chat · " + path}
          {...referenceProps({
            kind: "file",
            path: cwd.replace(/\/$/, "") + "/" + path,
            environmentId,
          })}
        >
          {path.split("/").join("  ›  ")}
        </button>
        {selected && (
          <span
            className="bt-action"
            {...referenceProps({ kind: "selection", environmentId, path, text: selected })}
          >
            Drag selection
          </span>
        )}
        {!!outline.length && (
          <select
            aria-label="Outline"
            className="max-w-[38%] truncate"
            value=""
            onChange={(e) => jump(Number(e.target.value))}
          >
            <option value="">Outline</option>
            {outline.map((o) => (
              <option value={o.line} key={o.line}>
                {o.line} · {o.label}
              </option>
            ))}
          </select>
        )}
      </div>
      <details ref={details}>
        <summary className="cursor-pointer py-1">
          Find{editable ? " and replace" : ""} in file
        </summary>
        <div className="flex flex-wrap gap-1">
          <input
            aria-label="Find text"
            placeholder="Find exact text"
            className="min-w-0 flex-1 rounded border px-2"
            value={query}
            onChange={(e) => {
              find(e.target.value);
              setReview(null);
            }}
          />
          {editable && (
            <>
              <input
                className="min-w-0 flex-1 rounded border px-2"
                aria-label="Replacement"
                placeholder="Replace with"
                value={replacement}
                onChange={(e) => {
                  replace(e.target.value);
                  setReview(null);
                }}
              />
              <button
                type="button"
                className="bt-action"
                disabled={!changes.length || replacement === query}
                onClick={() => setReview(code)}
              >
                Preview
              </button>
            </>
          )}
        </div>
        <div className="max-h-36 overflow-auto">
          {changes.map(({ line, i, after }) => (
            <button
              type="button"
              key={i}
              onClick={() => jump(i + 1)}
              className="block w-full break-all py-1 text-left"
            >
              <span>
                {i + 1} · {line}
              </span>
              {review === code && <ins className="block text-[var(--orbit-success)]">{after}</ins>}
            </button>
          ))}
        </div>
        {review !== null && editable && (
          <button
            type="button"
            className="bt-action"
            disabled={review !== code || !changes.length}
            onClick={() => {
              if (review === code && editor.current?.value === code) {
                save(code.replaceAll(query, () => replacement));
                setReview(null);
                setSelected("");
              }
            }}
          >
            {review === code
              ? "Replace and autosave · " + changes.length + " lines"
              : "File changed · preview again"}
          </button>
        )}
      </details>
    </div>
  );
}
function SearchFiles({ environmentId, project, open }: Scope & { open: (p: SearchHit) => void }) {
  const [query, set] = useState("");
  const [replacement, change] = useState("");
  const results = useProjectContentSearch({
    environmentId,
    cwd: project.path,
    query,
    caseSensitive: true,
    useRegex: false,
    wholeWord: false,
  });
  return (
    <div className="space-y-2 rounded-lg border p-3 text-xs">
      <div className="flex flex-wrap gap-2">
        <input
          type="search"
          placeholder="Exact text across project"
          aria-label="Search project contents"
          value={query}
          onChange={(e) => set(e.target.value)}
          className="min-w-0 flex-1 rounded border p-2"
        />
        <input
          placeholder="Preview replacement"
          aria-label="Preview project replacement"
          value={replacement}
          onChange={(e) => change(e.target.value)}
          className="min-w-0 flex-1 rounded border p-2"
        />
      </div>
      {results.isPending ? (
        "Searching…"
      ) : results.error || !results.hasQuery ? (
        results.error
      ) : (
        <>
          <p>
            {results.matches.length} matching lines{results.truncated ? " · Partial results" : ""}.
            Open a file to review and apply replacements.
          </p>
          <div className="max-h-52 overflow-auto">
            {results.matches.map((m, i) => (
              <button
                type="button"
                className="block w-full border-t py-2 text-left"
                key={i}
                onClick={() => open({ path: m.path, line: m.lineNumber, query, replacement })}
              >
                <strong>
                  {m.path} · {m.lineNumber}
                </strong>
                <code className="block truncate">{m.lineContent}</code>
                {replacement && (
                  <ins className="block truncate text-[var(--orbit-success)]">
                    {m.lineContent.replaceAll(query, () => replacement)}
                  </ins>
                )}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
type Pane = "Compare" | "Chat" | "Terminal" | "Preview";
function ProjectPane({
  environmentId,
  project,
  pane,
  close,
}: Scope & { pane: Pane; close: () => void }) {
  const threads = useVisibleThreadShells().filter(
    (t) =>
      t.environmentId === environmentId &&
      t.projectId === project.id &&
      !t.deletedAt &&
      !t.archivedAt &&
      !t.worktreePath,
  );
  const [id, select] = useState("");
  const thread = threads.find((t) => t.id === id);
  const threadId = thread?.id;
  const ref = threadId ? { threadId, environmentId } : null;
  const keys = useAtomValue(primaryServerKeybindingsAtom);
  const [ended, end] = useState(false);
  const can = useEnvironmentScope(
    environmentId,
    pane === "Terminal"
      ? AuthTerminalOperateScope
      : pane === "Preview"
        ? AuthPreviewOperateScope
        : AuthOrchestrationOperateScope,
  );
  return (
    <>
      <select
        className="m-2 min-w-0 rounded border p-1 text-xs"
        aria-label="Project chat for panel"
        value={thread?.id ?? ""}
        onChange={(e) => {
          select(e.target.value);
          end(false);
        }}
      >
        <option value="">Choose a project chat</option>
        {threads.map((t) => (
          <option key={t.id} value={t.id}>
            {t.title}
          </option>
        ))}
      </select>
      {!can ? (
        <p>Access to this panel is unavailable.</p>
      ) : !ref ? (
        <p className="p-3 text-xs text-muted-foreground">
          Use a chat in this project’s main checkout for {pane.toLowerCase()}. Separate worktrees
          stay isolated.
        </p>
      ) : (
        <Suspense fallback="Opening…">
          {pane === "Chat" ? (
            <Reply
              key={id}
              title={project.name}
              thread={ref.threadId}
              environment={environmentId}
              backLabel="Close"
              back={close}
            />
          ) : pane === "Preview" ? (
            <Preview key={id} mode="embedded" visible threadRef={ref} />
          ) : ended ? (
            <button type="button" className="bt-action" onClick={() => end(false)}>
              Reopen terminal
            </button>
          ) : (
            <div className="relative min-h-0 flex-1">
              <Console
                key={id}
                threadId={ref.threadId}
                threadRef={ref}
                terminalId="orbit-workspace"
                terminalLabel="Workspace"
                cwd={project.path}
                visible
                keybindings={keys}
                advancedTypography={false}
                onSessionExited={() => end(true)}
              />
            </div>
          )}
        </Suspense>
      )}
    </>
  );
}
export function WorkspaceStudio({
  project,
  environmentId,
  path,
  tabs,
  open,
  files,
  editor,
  preview,
}: Scope & {
  path: string | null;
  tabs: string[];
  open: (p: string) => void;
  files: ReactNode;
  editor: ReactNode;
  preview: (path: string) => ReactNode;
}) {
  const key = JSON.stringify(["orbit.workspace.layout", environmentId, project.id, project.path]);
  const [prefs, set] = useState(() => layout(key));
  const [pane, show] = useState<Pane | null>(null);
  const [other, compare] = useState("");
  const [search, toggle] = useState(false);
  const [hit, selectHit] = useState<SearchHit | null>(null);
  useEffect(() => {
    if (path)
      set((p) => ({ ...p, recent: [path, ...p.recent.filter((v) => v !== path)].slice(0, 20) }));
  }, [path]);
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(prefs));
    } catch {}
  }, [key, prefs]);
  const pinned = path && prefs.pins.includes(path);
  const choices = [...new Set([...prefs.pins, ...tabs, ...prefs.recent])].filter((v) => v !== path);
  const second = choices.includes(other) ? other : choices[0];
  const style = {
    "--bt-tree": prefs.collapsed ? "0px" : prefs.side + "%",
    "--bt-file": pane ? prefs.split + "%" : "100%",
  } as CSSProperties;
  return (
    <div className="space-y-2" style={style}>
      <div className="flex flex-wrap items-center gap-1">
        <button
          className="bt-action"
          type="button"
          aria-label="Show file tree"
          aria-pressed={!prefs.collapsed}
          onClick={() => set({ ...prefs, collapsed: !prefs.collapsed })}
        >
          <PanelLeft size={14} />
        </button>
        <button
          className="bt-action"
          type="button"
          aria-pressed={search}
          onClick={() => toggle(!search)}
        >
          <Search size={14} />
          Search
        </button>
        <button
          type="button"
          className="bt-action"
          disabled={!path}
          aria-pressed={!!pinned}
          onClick={() =>
            path &&
            set({
              ...prefs,
              pins: pinned ? prefs.pins.filter((p) => p !== path) : [path, ...prefs.pins],
            })
          }
        >
          <Pin size={14} />
          {pinned ? "Unpin" : "Pin"}
        </button>
        <select
          aria-label="Pinned and recent files"
          className="max-w-44 truncate text-xs"
          value=""
          onChange={(e) => open(e.target.value)}
        >
          <option value="" disabled>
            Pinned & recent
          </option>
          {[...new Set([...prefs.pins, ...prefs.recent])].map((p) => (
            <option key={p} value={p}>
              {prefs.pins.includes(p) ? "★ " : ""}
              {p}
            </option>
          ))}
        </select>
        {(
          [
            ["Compare", Columns2],
            ["Terminal", Terminal],
            ["Preview", Globe],
            ["Chat", MessageSquare],
          ] as const
        ).map(([label, Icon]) => (
          <button
            key={label}
            type="button"
            className="bt-action"
            aria-pressed={pane === label}
            onClick={() => show(pane === label ? null : label)}
          >
            <Icon size={13} />
            {label}
          </button>
        ))}
        <details className="text-xs">
          <summary>Layout</summary>
          <label>
            Tree width{" "}
            <input
              type="range"
              min="15"
              max="42"
              value={prefs.side}
              onChange={(e) => set({ ...prefs, side: Number(e.target.value) })}
            />
          </label>
          <label>
            Editor width{" "}
            <input
              type="range"
              min="25"
              max="75"
              value={prefs.split}
              onChange={(e) => set({ ...prefs, split: Number(e.target.value) })}
            />
          </label>
        </details>
      </div>
      {search && (
        <SearchFiles
          {...{ project, environmentId }}
          open={(result) => {
            selectHit(result);
            open(result.path);
          }}
        />
      )}
      <FileActivity {...{ project, environmentId, open }} />
      <div data-slot="project-files" className="bt-studio-grid overflow-hidden rounded-(--surface-radius) border">
        <div className="min-w-0 overflow-hidden" hidden={prefs.collapsed}>
          {files}
        </div>
        <div className="bt-editor-split">
          <SearchContext.Provider value={hit}>{editor}</SearchContext.Provider>
          {pane && (
            <div className="flex h-[64dvh] min-w-0 flex-col overflow-hidden border-l">
              {pane === "Compare" ? (
                <>
                  <select
                    className="m-2 min-w-0 truncate rounded border p-1 text-xs"
                    aria-label="Compare file"
                    value={second ?? ""}
                    onChange={(e) => compare(e.target.value)}
                  >
                    {choices.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                  {second ? (
                    preview(second)
                  ) : (
                    <p className="p-2 text-xs">Open a second file to compare.</p>
                  )}
                </>
              ) : (
                <ProjectPane
                  key={pane}
                  {...{ environmentId, project, pane }}
                  close={() => show(null)}
                />
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
