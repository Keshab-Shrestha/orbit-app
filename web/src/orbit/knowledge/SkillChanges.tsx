import { macDesktop } from "../../lib/macDefaults";
import { useVoiceActions } from "../../orbit/voice/voiceActions";
import { MacReviewAction } from "../../components/chat/MacReviewAction";
import { Link } from "@tanstack/react-router";
import { useCallback, useState } from "react";
import { Button } from "../../components/ui/button";
import { useOrbitApi, useOrbitQuery, type OrbitApi, type Skill, type SkillChange } from "../api";
import { Card, ErrorLine, Section } from "../ui";
import { ConfirmButton, TextArea } from "./controls";
import { SelectInput } from "../helpers/controls";
import { Dialog } from "./Dialog";

const load = (api: OrbitApi) => api.improvements.skillChanges.list();
const titleOf = (item: SkillChange) =>
  item.targetName
    ? `Merge ${item.sourceName} into ${item.targetName}`
    : `Archive ${item.sourceName}`;
const message = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

export function SkillChangeControls({
  skill,
  choices,
}: {
  readonly skill: Skill;
  readonly choices: readonly Skill[];
}) {
  const api = useOrbitApi().improvements.skillChanges;
  const [action, setAction] = useState<"archive" | "merge" | null>(null);
  const [target, setTarget] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [submitted, setSubmitted] = useState<SkillChange | null>(null);
  const merge = skill.appliedMerge;
  const eligible = choices.filter((s) => s.id !== skill.id);
  async function propose() {
    if (
      pending ||
      !reason.trim() ||
      !action ||
      (action === "merge" && !eligible.some((s) => s.id === target))
    )
      return "Choose a destination and a reason.";
    let result = "Proposal unavailable.";
    await act(async () => {
      setSubmitted(
        await api.propose({
          sourceId: skill.id,
          targetId: action === "merge" ? target : null,
          reason,
        }),
      );
      result = "Review the proposal before approval.";
    });
    return result;
  }
  useVoiceActions(
    !macDesktop || skill.archived || pending || submitted
      ? []
      : action === null
        ? [
            ...(eligible.length
              ? [
                  {
                    phrases: ["propose skill merge"],
                    run: () => {
                      open("merge");
                      return (
                        "Choose a destination. " +
                        eligible.map((s, i) => i + 1 + " " + s.name).join(". ")
                      );
                    },
                  },
                ]
              : []),
          ]
        : [
            ...(action === "merge"
              ? eligible.map((s, i) => ({
                  phrases: ["merge into skill " + (i + 1)],
                  run: () => {
                    setTarget(s.id);
                    return "Destination " + s.name;
                  },
                }))
              : []),
            {
              phrases: ["skill change reason"],
              prefix: "skill change reason",
              run: (value: string) => {
                setReason(value.slice(0, 1000));
                return "Reason updated.";
              },
            },
            { phrases: ["send skill proposal"], run: propose },
            {
              phrases: ["cancel skill proposal"],
              run: () => {
                setAction(null);
                return "Proposal cancelled.";
              },
            },
          ],
  );

  async function act(run: () => Promise<unknown>) {
    setError(null);
    setPending(true);
    await Promise.resolve()
      .then(run)
      .catch((cause) => setError(message(cause)))
      .finally(() => setPending(false));
  }

  if (macDesktop && merge && skill.archived)
    return (
      <div className="space-y-2 rounded-lg border p-3 text-xs">
        <strong>
          {skill.name} → {merge.targetName}
        </strong>
        <p>
          Undo separates this source for future runs. Original assignments resume. Both files and
          their edit histories stay intact.
        </p>
        <MacReviewAction
          label="Undo skill merge"
          target={"Separate " + skill.name + " from " + merge.targetName}
          revision={JSON.stringify([skill.id, merge.id, merge.targetId])}
          submit={async () => {
            await api.restore(skill.id, merge.id);
            return "Skill merge undone.";
          }}
        />
      </div>
    );
  if (macDesktop && submitted)
    return (
      <SkillChangeDialog
        item={submitted}
        onClose={() => {
          setAction(null);
          setSubmitted(null);
        }}
        onDecision={() => {
          setAction(null);
          setSubmitted(null);
        }}
      />
    );
  if (skill.archived)
    return (
      <div className="space-y-2">
        <ConfirmButton
          label="Restore skill"
          confirmLabel="Restore it"
          disabled={pending}
          onConfirm={() => void act(() => api.restore(skill.id))}
        />
        {error && <ErrorLine>{error}</ErrorLine>}
      </div>
    );

  function open(next: "archive" | "merge") {
    setError(null);
    setSubmitted(null);
    setTarget("");
    setReason("");
    setAction(next);
  }

  return (
    <div className="flex flex-wrap gap-2">
      <Button size="orbit" variant="outline" onClick={() => open("archive")}>
        Propose archive
      </Button>
      {choices.length > 0 && (
        <Button size="orbit" variant="outline" onClick={() => open("merge")}>
          Propose merge
        </Button>
      )}
      <Dialog
        open={action !== null}
        title={action === "merge" ? "Propose skill merge" : "Propose skill archive"}
        onClose={() => {
          if (!pending) setAction(null);
        }}
      >
        <div className="flex flex-col gap-3">
          <p className="text-sm font-medium">{skill.name}</p>
          {error && <ErrorLine>{error}</ErrorLine>}
          {submitted ? (
            <>
              <p role="status" className="text-sm">
                Proposal queued in Improver.
              </p>
              <Button size="orbit" render={<Link to="/orbit/work" search={{ tab: "inbox" }} />}>
                Open inbox
              </Button>
            </>
          ) : (
            <>
              {action === "merge" && (
                <label className="flex flex-col gap-1 text-sm">
                  Merge into
                  <SelectInput
                    value={target}
                    onChange={(event) => setTarget(event.target.value)}
                    disabled={pending}
                  >
                    <option value="">Select an active skill</option>
                    {choices.map((item, i) => (
                      <option key={item.id} value={item.id}>
                        {macDesktop ? i + 1 + ". " : ""}
                        {item.name}
                      </option>
                    ))}
                  </SelectInput>
                </label>
              )}
              <TextArea
                aria-label="Reason"
                placeholder="Reason for this proposal"
                value={reason}
                maxLength={1000}
                disabled={pending}
                onChange={(event) => setReason(event.target.value)}
              />
              <Button
                size="orbit"
                disabled={pending || !reason.trim() || (action === "merge" && !target)}
                onClick={() => void propose()}
              >
                Send to Improver
              </Button>
            </>
          )}
        </div>
      </Dialog>
    </div>
  );
}

export function SkillChangesView() {
  const api = useOrbitApi().improvements.skillChanges;
  const query = useOrbitQuery(["improvements"], load);
  const [picked, setPicked] = useState<SkillChange | null>(null);
  const [suggesting, setSuggesting] = useState(false);
  const [result, setResult] = useState<{ text: string; error: boolean } | null>(null);
  useVoiceActions(
    macDesktop && !picked
      ? [
          {
            phrases: ["suggest skill cleanup"],
            run: async () => {
              if (!suggesting) await suggest();
              return "Check skill cleanup for results.";
            },
          },
          ...(query.data ?? []).map((item, i) => ({
            phrases: ["review skill change " + (i + 1)],
            run: () => {
              setPicked(item);
              return titleOf(item) + ". " + item.reason;
            },
          })),
        ]
      : [],
  );
  async function suggest() {
    setSuggesting(true);
    setResult(null);
    await (async () => {
      const { count } = await api.suggest();
      query.reload();
      setResult({
        text: count
          ? `${count} skill ${count === 1 ? "proposal" : "proposals"} ready for review.`
          : "No new skill proposals.",
        error: false,
      });
    })()
      .catch((cause: unknown) => {
        setResult({ text: message(cause), error: true });
      })
      .finally(() => {
        setSuggesting(false);
      });
  }
  return (
    <Section
      title="Skill cleanup"
      action={
        <Button size="orbit" variant="outline" disabled={suggesting} onClick={() => void suggest()}>
          Suggest skill cleanup
        </Button>
      }
    >
      {result &&
        (result.error ? (
          <ErrorLine>{result.text}</ErrorLine>
        ) : (
          <p role="status" className="text-sm">
            {result.text}
          </p>
        ))}
      {query.status === "error" && <ErrorLine>{query.error.message}</ErrorLine>}
      {query.data?.map((item) => (
        <Card key={item.id} className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold">{titleOf(item)}</h3>
            <p className="text-xs text-muted-foreground">{item.reason}</p>
          </div>
          <Button size="orbit" variant="outline" onClick={() => setPicked(item)}>
            Review {titleOf(item)}
          </Button>
        </Card>
      ))}
      {picked && (
        <SkillChangeDialog
          key={picked.id}
          item={picked}
          onClose={() => setPicked(null)}
          onDecision={() => {
            setPicked(null);
            query.reload();
          }}
        />
      )}
    </Section>
  );
}

function SkillChangeDialog({
  item,
  onClose,
  onDecision,
}: {
  readonly item: SkillChange;
  readonly onClose: () => void;
  readonly onDecision: () => void;
}) {
  const api = useOrbitApi().improvements.skillChanges;
  const query = useOrbitQuery(
    ["agents", "workflows", "routines", "skills", "improvements"],
    useCallback((client: OrbitApi) => client.improvements.skillChanges.review(item.id), [item.id]),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useVoiceActions(
    macDesktop
      ? [
          {
            phrases: ["read skill impact"],
            run: () =>
              query.data
                ? [
                    titleOf(item),
                    item.reason,
                    ...query.data.agents.map((a) => a.name + " " + a.change),
                    query.data.automations.length + " affected automations",
                    "Restore from Library",
                  ].join(". ")
                : "Impact unavailable",
          },
        ]
      : [],
  );
  async function decide(approve: boolean) {
    if (busy || (approve && (!query.data || error))) return "Review again";
    let result = "Decision failed. Review again.";
    setBusy(true);
    setError(null);
    await (async () => {
      if (approve && query.data) await api.approve(item.id, query.data.reviewToken);
      else await api.reject(item.id);
      result = approve ? "Skill change approved" : "Skill change rejected";
      onDecision();
    })()
      .catch((cause: unknown) => {
        setError(message(cause));
      })
      .finally(() => {
        setBusy(false);
      });
    return result;
  }
  return (
    <Dialog
      open
      wide
      title={titleOf(item)}
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <>
          {error && (
            <Button
              size="orbit"
              variant="outline"
              onClick={() => {
                setError(null);
                query.reload();
              }}
            >
              Review again
            </Button>
          )}
          {macDesktop && query.data && !error && !busy ? (
            <>
              {[false, true].map((approve) => (
                <MacReviewAction
                  key={String(approve)}
                  label={
                    approve
                      ? item.targetId
                        ? "Approve merge"
                        : "Approve archive"
                      : "Reject skill change"
                  }
                  target={
                    titleOf(item) +
                    " · " +
                    query.data!.agents.length +
                    " agents · " +
                    query.data!.automations.length +
                    " automations"
                  }
                  revision={JSON.stringify([item.id, query.data!.reviewToken])}
                  submit={() => decide(approve)}
                />
              ))}
            </>
          ) : (
            <>
              <Button
                size="orbit"
                variant="outline"
                disabled={busy}
                onClick={() => void decide(false)}
              >
                Reject
              </Button>
              <Button
                size="orbit"
                disabled={!query.data || !!error || busy}
                onClick={() => void decide(true)}
              >
                {item.targetId ? "Approve merge" : "Approve archive"}
              </Button>
            </>
          )}
        </>
      }
    >
      <div className="space-y-4 text-sm">
        <p>{item.reason}</p>
        <p className="text-muted-foreground">
          {item.targetId
            ? "Future runs resolve the source to the destination and receive the combined instructions. The source can be restored from Library."
            : "Future runs stop receiving this skill. Assignments stay in place and resume if you restore the skill."}
        </p>
        {error && <ErrorLine>{error}</ErrorLine>}
        {query.status === "loading" && <p role="status">Checking impact…</p>}
        {query.status === "error" && <ErrorLine>{query.error.message}</ErrorLine>}
        {query.data && (
          <>
            <section aria-label="Affected agents">
              <h3 className="font-semibold">Affected agents</h3>
              {query.data.agents.length ? (
                <ul className="mt-1 space-y-1">
                  {query.data.agents.map((agent) => (
                    <li key={agent.id}>
                      {agent.name} · {agent.change}
                    </li>
                  ))}
                </ul>
              ) : (
                <p>No affected agents.</p>
              )}
            </section>
            <section aria-label="Affected automations">
              <h3 className="font-semibold">Affected automations</h3>
              {query.data.automations.length ? (
                <ul className="mt-1 space-y-1">
                  {query.data.automations.map((entry) => (
                    <li key={entry.id}>
                      {entry.name} · {entry.kind}
                      {!entry.enabled && " · Paused"}
                      {entry.steps.length > 0 && (
                        <ul className="ms-3 text-muted-foreground">
                          {entry.steps.map((step) => (
                            <li key={step}>{step}</li>
                          ))}
                        </ul>
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                <p>No affected automations.</p>
              )}
            </section>
            <details open={query.data.mergedBody !== null}>
              <summary className="cursor-pointer font-medium">
                {query.data.mergedBody === null ? "Archived instructions" : "Combined instructions"}
              </summary>
              <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap rounded-md border border-border p-3 text-xs [overflow-wrap:anywhere]">
                {query.data.mergedBody ?? query.data.sourceBody}
              </pre>
            </details>
          </>
        )}
      </div>
    </Dialog>
  );
}
