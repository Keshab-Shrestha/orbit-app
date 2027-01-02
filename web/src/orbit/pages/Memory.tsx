import {PlanningMemory} from "../overview/Assistance";
import {SharedMemory} from "../automations/SharedMemory";
import {macDesktop} from "../../lib/macDefaults";
import { useVoiceActions } from "../voice/voiceActions";
import { BookOpen, Plus, Search } from "lucide-react";
import { useCallback, useState } from "react";

import { useOrbitApi, useOrbitQuery, type MemorySuggestion } from "../api";
import type { MemoryTab } from "../knowledge/MemoryTabs";
import { MemoryGraphTab } from "./MemoryGraph";
import { FilterChip, TextArea, TextInput } from "../knowledge/controls";
import { Button } from "../../components/ui/button";
import { EpisodeTimeline } from "../knowledge/EpisodeTimeline";
import { FactRow } from "../knowledge/FactRow";
import { MemoryRecallToggle } from "../knowledge/MemoryRecallToggle";
import {RecallPreview, useMemoryReview} from "../knowledge/MemoryReview";
import {
  MEMORY_FILTERS,
  type MemoryFilter,
} from "../knowledge/memoryModel";
import { FactComparison, SuggestionStrip } from "../knowledge/SuggestionStrip";
import { timeAgo } from "../knowledge/time";
import { useToast } from "../knowledge/Toast";
import { useRun } from "../knowledge/useRun";
import { EmptyState, Section, StatusDot, LoadState } from "../ui";

export function MemoryPage({ target,tab = "brain", onTab = () => {} }: { readonly target?:string|undefined; readonly tab?: MemoryTab; readonly onTab?: (tab: MemoryTab) => void }) {
  return <MemoryGraphTab target={target} tab={tab} facts={macDesktop ? (tab === "facts" && <MemoryFactsTab />) : <details open={tab === "facts"} onToggle={event => {
    if (event.currentTarget.open !== (tab === "facts")) onTab(event.currentTarget.open ? "facts" : "brain");
  }}>
    <summary className="cursor-pointer py-3 font-medium">Facts and episodes</summary>
    {tab === "facts" && <MemoryFactsTab />}
  </details>} onTab={onTab} />;
}

function MemoryFactsTab() {
  const api = useOrbitApi();
  const load = useCallback(
    (client: typeof api) =>
      Promise.all([client.memory.list(), client.memory.suggestions.list(), client.memory.status()]),
    [],
  );
  const query = useOrbitQuery(["memory"], load);
  const { toast, show } = useToast();
  const { busy, run } = useRun(useCallback((text: string) => show({ text, tone: "error" }), [show]));
  const [now] = useState(() => new Date());
  const [filter, setFilter] = useState<MemoryFilter>("all");
  const [search, setSearch] = useState("");
  useVoiceActions([{
    phrases: ["search facts"], prefix: "search facts", run: value => {
      setSearch(value);
      return value ? "Searching memory for " + value : "Showing all memory";
    },
  }]);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const [draftKind, setDraftKind] = useState<"fact" | "note">("fact");

  const decide = (suggestion: MemorySuggestion, accept: boolean) =>
    run(`suggestion:${suggestion.id}`, async () => {
      if (accept) await api.memory.suggestions.accept(suggestion.id);
      else await api.memory.suggestions.deny(suggestion.id);
      show({
        text: accept ? "Kept." : "Not kept. Orbit will not ask again.",
        undo: () => void run("undo", () => api.memory.suggestions.undo(suggestion.id)),
      });
      return true;
    });
  const add = () =>
    run("add", async () => {
      await api.memory.add({ text: draft, kind: draftKind });
      setDraft("");
      setAdding(false);
      show({ text: draftKind === "fact" ? "Fact kept." : "Note kept." });
    });
  const forget = (id: string) =>
    run(`forget:${id}`, async () => {
      await api.memory.forget(id);
      show({ text: "Forgotten." });
    });
  const edit = (id: string, text: string) =>
    run(`edit:${id}`, async () => {
      await api.memory.edit(id, text);
      show({ text: "Saved." });
    });


  const review=useMemoryReview(query.data?.[0],filter,search,now);
  if (query.status !== "ready") {
    return (
      <>
        {query.status === "loading" ? (
          <LoadState>Loading memory…</LoadState>
        ) : (
          <EmptyState
            title="Memory did not load"
            description={query.error.message}
            action={
              <Button size="orbit" variant="outline" onClick={query.reload}>
                Try again
              </Button>
            }
          />
        )}
      </>
    );
  }

  const [rows, suggestions, status] = query.data;
  const {counts,kept,episodes}=review;
  const showKept = filter !== "episode";
  const showEpisodes = filter === "all" || filter === "episode";

  const strip = (
    <SuggestionStrip
      saved={rows}
      suggestions={suggestions}
      busy={busy !== null}
      onAccept={(suggestion) => decide(suggestion, true)}
      onDeny={(suggestion) => decide(suggestion, false)}
    />
  );

  return (
    <>
      <div className={macDesktop ? "grid min-w-0 grid-cols-1 gap-3" : "mx-auto grid w-full max-w-[1180px] items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(240px,28%)]"}>
        <div data-liquid-panel={macDesktop ? undefined : ""} className={macDesktop ? "flex min-w-0 flex-col gap-4" : "flex min-w-0 flex-col gap-4 rounded-(--surface-radius) border border-(--surface-border) bg-card p-(--box-padding)"}>
          {!macDesktop && strip}

          <div className="flex flex-col gap-3">
            <div className="relative">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 left-2.5 z-10 size-3.5 -translate-y-1/2 text-[var(--orbit-fg-3)]"
              />
              <TextInput
                type="search"
                aria-label="Search memory"
                placeholder="Search facts, episodes and notes"
                className="pl-8"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </div>
            <div role="group" aria-label="Filter by kind" className="flex flex-wrap gap-1.5">
              {MEMORY_FILTERS.map((item) => (
                <FilterChip
                  key={item.id}
                  label={macDesktop && item.id==="note"?"Manual notes":item.label}
                  count={counts[item.id]}
                  pressed={filter === item.id}
                  onClick={() => setFilter(item.id)}
                />
              ))}
            </div>
          </div>

          {review.tools}
          {macDesktop && strip}
          {rows.length === 0 && !adding ? (
            <EmptyState
              title={macDesktop ? "No saved facts yet" : "Orbit remembers nothing yet"}
              description={macDesktop ? "Research notes and imported sources are on the map. Save a fact here for future tasks." : "Tell Orbit a fact to keep, or keep a chat. You can forget anything later."}
              action={
                <Button size="orbit" variant="default" onClick={() => setAdding(true)}>
                  Add a fact
                </Button>
              }
            />
          ) : null}

          {showKept && (rows.length > 0 || adding) ? (
            <Section
              title={filter === "note" ? "Manual notes" : "Facts"}
              action={
                <Button size="orbit" variant="outline" onClick={() => setAdding(!adding)} aria-expanded={adding}>
                  <Plus aria-hidden="true" />
                  Add
                </Button>
              }
            >
              {macDesktop && <p className="-mt-2 text-xs text-muted-foreground">{filter === "note" ? "Notes that you wrote by hand." : "What Orbit knows about you and your work."}</p>}
              {adding ? (
                <form
                  className="orbit-page-enter flex flex-col gap-3 rounded-[var(--orbit-radius-md)] border border-[var(--orbit-border-hover)] bg-[var(--orbit-card-bg)] p-3.5 shadow-[var(--orbit-shadow-card)] sm:p-4"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void add();
                  }}
                >
                  <TextArea
                    aria-label="New fact"
                    placeholder="One thing Orbit should remember"
                    value={draft}
                    maxLength={2000}
                    onChange={(event) => setDraft(event.target.value)}
                    autoFocus
                  />
                  {macDesktop && <FactComparison text={draft} saved={rows} />}
                  <div className="flex flex-wrap items-center gap-2">
                    <FilterChip label="Fact" pressed={draftKind === "fact"} onClick={() => setDraftKind("fact")} />
                    <FilterChip label={macDesktop ? "Manual note" : "Note"} pressed={draftKind === "note"} onClick={() => setDraftKind("note")} />
                    <span className="ml-auto flex gap-2">
                      <Button size="orbit" type="submit" variant="default" disabled={busy === "add" || draft.trim() === ""}>
                        Keep
                      </Button>
                      <Button size="orbit" variant="outline" onClick={() => setAdding(false)}>Cancel</Button>
                    </span>
                  </div>
                </form>
              ) : null}
              {kept.length === 0 ? (
                <p className="text-[length:var(--orbit-text-body)] text-[var(--orbit-fg-2)]">
                  {search.trim() === "" ? "No facts or notes of this kind." : `Nothing matches "${search.trim()}".`}
                </p>
              ) : (
                <ul className="divide-y divide-border">
                  {kept.map((fact) => (
                    <FactRow
                      key={fact.id}
                      fact={fact}
                      tools={review.actions(fact)}
                      busy={busy !== null}
                      onEdit={edit}
                      onForget={(id) => void forget(id)}
                    />
                  ))}
                </ul>
              )}
              {review.moreFacts}
            </Section>
          ) : null}

          {showEpisodes && rows.length > 0 && (!macDesktop || filter === "episode" || episodes.length > 0) ? (
            <Section title="Episodes">
              {macDesktop && <p className="-mt-2 text-xs text-muted-foreground">What happened, by day. Keep a chat to add one.</p>}
              {episodes.length === 0 ? (
                <p className="text-[length:var(--orbit-text-body)] text-[var(--orbit-fg-2)]">
                  {search.trim() === "" ? "No episodes yet." : `Nothing matches "${search.trim()}".`}
                </p>
              ) : (
                <EpisodeTimeline
                  episodes={episodes}
                  oldest={review.oldest}
                  actions={review.actions}
                  now={now}
                  busy={busy !== null}
                  onForget={(id) => void forget(id)}
                />
              )}
              {review.moreEpisodes}
            </Section>
          ) : null}
        </div>
        <aside data-liquid-panel="" aria-label={macDesktop ? "Memory settings" : "Memory overview"} className="overflow-hidden rounded-(--surface-radius) border border-(--surface-border) bg-card">
          <div className="flex items-center gap-2 px-4 pt-4 font-semibold"><BookOpen className="size-4" aria-hidden="true" />{macDesktop ? "Memory settings" : "Memory overview"}</div>
          {macDesktop ? <div className="grid gap-2 px-4 py-3"><SharedMemory query={review.term}/><PlanningMemory/><RecallPreview rows={rows}/></div> : <dl className="grid grid-cols-3 gap-2 px-4 py-4">
            {(["fact", "note", "episode"] as const).map((kind) => (
              <div key={kind} className="flex flex-col-reverse">
                <dt className="text-[length:var(--text-xs)] capitalize text-muted-foreground">{kind+"s"}</dt>
                <dd className="text-xl font-semibold tabular-nums">{counts[kind]}</dd>
              </div>
            ))}
          </dl>}

          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border px-4 py-3 text-[length:var(--text-xs)] text-muted-foreground">

            <StatusDot
              tone={status.indexing ? "live" : status.lastIndexedAt ? "success" : "idle"}
              label={
                status.indexing
                  ? "Indexing"
                  : status.lastIndexedAt
                    ? `Indexed ${timeAgo(status.lastIndexedAt, now)}`
                    : "Not indexed yet"
              }
            />
            <span className="tabular-nums">{status.keptChats} chats kept</span>
          </div>

          <MemoryRecallToggle />
        </aside>
      </div>
      {toast}
    </>
  );
}
