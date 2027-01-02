import { ChevronRight } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { EnvironmentId } from "@orbit/contracts";
import type { Skill } from "../api";
import { useVoiceActions } from "../voice/voiceActions";
import { SkillChangesView } from "./SkillChanges";
import { RunSkillDraft } from "./RunSkillDraft";
import { stillSupported, reviewKey, curate, overlappingSkills, type Lesson } from "./lessonModel";

export function Lessons({
  skills,
  environment,
  refresh,
}: {
  skills: readonly Skill[];
  environment: EnvironmentId;
  refresh: () => void;
}) {
  const [open, show] = useState(false);
  const [rows, setRows] = useState<Lesson[]>();
  const [scanned,setScanned] = useState(0);
  const [historyPage,setHistoryPage] = useState(0);
  const [error, setError] = useState(false);
  const [draft, setDraft] = useState<Lesson>();
  const [version, reload] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    async function read() {
      try {
        const response = await fetch("/api/rag/run-lessons", {
          signal: controller.signal,
          cache: "no-store",
        });
        if (!response.ok) {
          if (!controller.signal.aborted) {
            setRows(undefined);
            setError(true);
          }
          return;
        }
        const data = (await response.json()) as { rows: Lesson[]; scanned?: number };
        if (!controller.signal.aborted) {
          setRows(data.rows);
          setScanned(data.scanned ?? 0);
          setError(false);
        }
      } catch {
        if (!controller.signal.aborted) {
          setRows(undefined);
          setError(true);
        }
      }
    }
    void read();
    return () => controller.abort();
  }, [version]);
  useEffect(() => {
    if (!open || draft) return;
    const timer = setInterval(() => reload((n) => n + 1), 60000);
    return () => clearInterval(timer);
  }, [open, draft]);
  const key = "orbit.skill.review.v1." + environment;
  const [hidden, setHidden] = useState<Record<string, number>>({});
  const [notice, announce] = useState("");
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? "{}");
      setHidden(
        saved && typeof saved === "object"
          ? Object.fromEntries(
              Object.entries<number>(saved).filter(([, t]) => t === 0 || t > Date.now()),
            )
          : {},
      );
    } catch {
      setHidden({});
    }
  }, [key]);
  useEffect(() => {
    const now = Date.now();
    const delay = Math.min(
      ...Object.values(hidden)
        .filter((t) => t > now)
        .map((t) => t - now),
    );
    if (!Number.isFinite(delay)) return;
    const id = setTimeout(
      () =>
        setHidden((prev) =>
          Object.fromEntries(Object.entries(prev).filter(([, t]) => t === 0 || t > Date.now())),
        ),
      Math.min(delay + 1, 86400001),
    );
    return () => clearTimeout(id);
  }, [hidden]);
  const allGroups = useMemo(() => curate(rows ?? [], skills), [rows, skills]);
  const groups = allGroups.filter((g) => hidden[reviewKey(g.first)] === undefined);
  function defer(row?: Lesson, snooze = false) {
    const next = row ? { ...hidden, [reviewKey(row)]: snooze ? Date.now() + 86400000 : 0 } : {};
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      return "Could not save review preference.";
    }
    setHidden(next);
    const result = !row
      ? "Review ideas restored."
      : snooze
        ? "Snoozed for one day."
        : "Idea dismissed.";
    announce(result);
    return result;
  }
  const overlaps = useMemo(() => overlappingSkills(skills), [skills]);
  const summary = error
    ? "Review unavailable."
    : !rows
      ? "Checking reviews…"
      : rows.length +
        " reviewed · " +
        rows.filter((r) => r.verdict === "Verified").length +
        " verified · " +
        groups.filter((g) => !g.match).length +
        " draft ideas · " +
        overlaps.length +
        " identical pairs";
  const progress = !rows ? summary : scanned ? "Current review pass · "+scanned+" runs scanned." : "No saved review cursor.";
  const lastPage = Math.max(0,Math.ceil((rows?.length ?? 0)/5)-1);
  const currentPage = Math.min(historyPage,lastPage);
  const pageRows = (page:number) => rows?.slice(page*5,page*5+5) ?? [];
  function readPage(page:number) {
    setHistoryPage(page);
    show(true);
    return pageRows(page).map(r => new Date(r.started).toLocaleString()+". "+r.verdict+". "+r.passed+" passed, "+r.failed+" failed.").join(" ") || summary;
  }
  function update() {
    reload((n) => n + 1);
    return "Refreshing reviews.";
  }
  function review(value: boolean) {
    show(value);
    return value ? summary : "Closed skill review.";
  }
  function create(row: Lesson) {
    setDraft(row);
    return "Draft open for review. Nothing saved.";
  }
  useVoiceActions([
    { phrases: ["show skill review", "what did we learn"], run: () => review(true) },
    { phrases: ["close skill review"], run: () => review(false) },
    ...(open ? [{ phrases: ["restore skill ideas"], run: () => defer() }] : []),
    {phrases:["read improver progress"],run:()=>{show(true); return progress;}},
    {phrases:["read reviewed runs"],run:()=>readPage(currentPage)},
    ...(open && currentPage<lastPage ? [{phrases:["older reviewed runs"],run:()=>readPage(currentPage+1)}] : []),
    ...(open && currentPage>0 ? [{phrases:["newer reviewed runs"],run:()=>readPage(currentPage-1)}] : []),
    { phrases: ["refresh skill review"], run: update },
    ...(open
      ? groups.flatMap(({ first, check, count, match }, i) => [
          {
            phrases: ["read skill idea " + (i + 1)],
            run: () =>
              check +
              " passed on " +
              count +
              " tasks. " +
              (match ? "Review " + match.name : "Draft available."),
          },
          { phrases: ["dismiss skill idea " + (i + 1)], run: () => defer(first) },
          { phrases: ["snooze skill idea " + (i + 1)], run: () => defer(first, true) },
          ...(!match
            ? [{ phrases: ["draft skill idea " + (i + 1)], run: () => create(first) }]
            : []),
        ])
      : []),
    ...(open
      ? [
          {
            phrases: ["read duplicate skills"],
            run: () => overlaps.join(". ") || "No identical bodies found.",
          },
        ]
      : []),
  ]);
  return (
    <section className="rounded-(--surface-radius) border bg-card px-4 py-3 text-xs">
      <button
        type="button"
        className="flex w-full flex-wrap items-center gap-x-2 gap-y-1 text-left"
        aria-expanded={open}
        onClick={() => review(!open)}
      >
        <ChevronRight aria-hidden size={14} className={`shrink-0 opacity-70 transition-transform motion-reduce:transition-none ${open ? "rotate-90" : ""}`} />
        <strong className="mr-auto text-[length:var(--text-ui)]">Skill improvements</strong>
        <span role="status" className="text-muted-foreground tabular-nums">{summary}</span>
      </button>
      {open && (
        <div className="mt-3 grid gap-2">
          <p className="text-muted-foreground">
            {progress} Showing up to 500 recent reviews. Repeated checks suggest a procedure. Review its scope before
            saving. Pause the Improver review worker in Settings, Diagnostics.
          </p>
          <SkillChangesView />
          <button className="justify-self-start underline" onClick={update}>
            Refresh reviews
          </button>
          {Object.keys(hidden).length > 0 && (
            <button type="button" className="justify-self-start underline" onClick={() => defer()}>
              Restore hidden ideas
            </button>
          )}
          {notice && <p role="status">{notice}</p>}
          {groups.map(({ first, check, count, failures, counterexamples, match }, i) => (
            <div className="space-y-1 border-t pt-2" key={first.id}>
              <strong>
                {i + 1}. {check}
              </strong>{" "}
              · {count} verified tasks · {failures} earlier failed checks
              <p>
                {first.curatedAt && <>Curated {new Date(first.curatedAt).toLocaleString()} · </>}
                Project {first.project} · {counterexamples} other unsuccessful runs in this project
              </p>
              <div className="flex gap-3">
                <button type="button" onClick={() => defer(first, true)}>
                  Snooze one day
                </button>
                <button type="button" onClick={() => defer(first)}>
                  Dismiss
                </button>
              </div>
              {match ? (
                <p>
                  Review existing skill · {match.name}
                  {match.archived ? " (archived)" : ""}
                </p>
              ) : (
                <button className="underline" onClick={() => create(first)}>
                  Review draft
                </button>
              )}
            </div>
          ))}
          {overlaps.map((pair, i) => (
            <p key={i}>Identical instructions · {pair}</p>
          ))}
          <div className="max-h-44 overflow-auto">
            {lastPage>0 && <div className="flex justify-between py-1">
              <button disabled={!currentPage} onClick={()=>readPage(currentPage-1)}>Newer reviewed runs</button>
              <span>{currentPage+1} / {lastPage+1}</span>
              <button disabled={currentPage===lastPage} onClick={()=>readPage(currentPage+1)}>Older reviewed runs</button>
            </div>}
            {pageRows(currentPage).map((r) => (
              <p key={r.id} className="border-t py-1">
                {new Date(r.started).toLocaleString()} · {r.verdict} · {r.passed} passed ·{" "}
                {r.failed} failed
              </p>
            ))}
          </div>
        </div>
      )}
      {draft?.recipe && (
        <RunSkillDraft
          source={{
            environmentId: environment,
            threadId: draft.thread,
            taskId: draft.task,
            taskRunId: draft.id,
            title: "Verify with " + draft.recipe,
          }}
          files={[]}
          check={draft.recipe}
          validateEvidence={async catalog=>{
            const response=await fetch("/api/rag/run-lessons",{cache:"no-store"});
            if(!response.ok) return false;
            const data=await response.json() as {rows:Lesson[]};
            return stillSupported(draft,data.rows,catalog);
          }}
          onClose={() => {
            setDraft(undefined);
            refresh();
          }}
        />
      )}
    </section>
  );
}
