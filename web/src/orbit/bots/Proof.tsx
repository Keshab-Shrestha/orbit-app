import { computerName } from "../../lib/macDefaults";
import type { EnvironmentId, GoalPortion, MessageId } from "@orbit/contracts";
import { FileText, Image, ListChecks, MessageSquareText } from "lucide-react";
import { useState, type ReactNode } from "react";

import { useAssetUrlState } from "../../assets/assetUrls";
import { ExpandedImageDialog } from "../../components/chat/ExpandedImageDialog";
import type { ExpandedImagePreview } from "../../components/chat/ExpandedImagePreview";
import { useGoals } from "../helpers/useGoals";
import { lacksProof, proofWord, type Picture, type Proof, type ProofPart } from "./proofModel";
import { JobRating } from "./JobRating";
import { useBotOfChat } from "./useBots";

// ADR-186. The plan says how each part will be proved. Orbit looks for the proof itself and shows it with the result.

const ICONS = { pictures: Image, check: ListChecks, file: FileText, answer: MessageSquareText } as const;
const WHEN = { before: "Before", during: "During the work", after: "After", now: "Now" } as const;

/** The promise in a plan, before any work. */
export function PromisedProof({ proof }: { readonly proof: Proof }) {
  const Icon = ICONS[proof.kind];
  return <small className="proof-promise"><Icon aria-hidden size={13} /><span className="sr-only">Proof:</span> {proof.how}</small>;
}

function Thumbnail({ environmentId, picture, onOpen }: { readonly environmentId: EnvironmentId; readonly picture: Picture; readonly onOpen: (src: string) => void }) {
  const asset = useAssetUrlState(environmentId, { _tag: "media-file", threadId: picture.thread, path: picture.path });
  const label = WHEN[picture.when];
  return (
    <figure>
      {asset._tag === "Success" ? (
        <button type="button" onClick={() => onOpen(asset.url)} title={picture.url} aria-label={`Open the picture: ${label}, ${picture.url}`}><img src={asset.url} alt="" loading="lazy" /></button>
      ) : <span>{asset._tag === "Failure" ? `This picture is no longer on your ${computerName}.` : "Loading…"}</span>}
      <figcaption>{label}</figcaption>
    </figure>
  );
}

/** The pictures of one part. A click opens a picture large. */
export function ProofPictures({ environmentId, title, pictures }: { readonly environmentId: EnvironmentId; readonly title: string; readonly pictures: ReadonlyArray<Picture> }) {
  const [preview, setPreview] = useState<ExpandedImagePreview | null>(null);
  return (
    <div className="proof-pictures">
      {pictures.map((picture) => (
        <Thumbnail key={picture.path} environmentId={environmentId} picture={picture}
          onOpen={(src) => setPreview({ images: [{ src, name: `${title}. ${WHEN[picture.when]}`, mimeType: "image/png" }], index: 0 })} />
      ))}
      {preview && <ExpandedImageDialog preview={preview} onClose={() => setPreview(null)} />}
    </div>
  );
}

/** What Orbit found for one part: pictures, checks or files, and one line when something is missing. */
export function PartProof({ environmentId, part, isTextOnly = false }: {
  readonly environmentId: EnvironmentId; readonly part: ProofPart;
  /** The pictures stand somewhere else in the same view. */
  readonly isTextOnly?: boolean;
}) {
  const { proved } = part;
  if (!part.done || !proved) return null;
  return (
    <div className="proof">
      {proved.pictures && !isTextOnly && <ProofPictures environmentId={environmentId} title={part.title} pictures={proved.pictures} />}
      {proved.checks?.map((check) => <code key={check}>{check}</code>)}
      {proved.files?.map((file) => <code key={file}>{file}</code>)}
      {proved.state === "missing" ? <p>{proved.note} The plan promised: {part.proof?.how}</p> : proved.checks && proved.note && <p>{proved.note}</p>}
    </div>
  );
}

const partOf = (portion: GoalPortion): ProofPart => ({
  title: portion.title, name: portion.agentName, done: portion.dispatchState === "completed",
  proof: portion.proof ?? null, proved: portion.proved ?? null, reviewed: portion.execution?.evidence === "reviewed",
});

const FINAL = "goal-final:";
/** True for the message that brings the results of a job back to its chat. */
export const isJobResult = (messageId: MessageId): boolean => messageId.startsWith(FINAL);

/** The results of a job in the chat of its bot. The bot gets the full report. The owner sees the parts and their proof. */
export function JobResult({ environmentId, messageId, threadId, fallback }: {
  readonly environmentId: EnvironmentId; readonly messageId: MessageId; readonly threadId: string | undefined; readonly fallback: ReactNode;
}) {
  const { goals } = useGoals(environmentId);
  const bot = useBotOfChat(threadId);
  const goal = goals.find((row) => row.portions[0]?.assignmentId === messageId.slice(FINAL.length));
  if (!goal || !bot) return fallback;
  const parts = goal.portions.map(partOf);
  const open = parts.filter(lacksProof).length;
  const job = bot.jobs.find((row) => row.id === goal.goalTaskId);
  return (
    <section className="job-result" aria-label="Results of the job">
      <h3>{job?.title ?? "Results"}
        <small data-missing={open > 0 || undefined}>{open ? `${open} of ${parts.length} parts without proof` : parts.length === 1 ? "1 part returned" : `${parts.length} parts returned`}</small></h3>
      <ul>{parts.map((part, index) => (
        <li key={index}>
          <p><b>{part.title}</b><small>{part.name}</small><em data-missing={lacksProof(part) || undefined}>{proofWord(part)}</em></p>
          <PartProof environmentId={environmentId} part={part} />
        </li>
      ))}</ul>
      {job && <JobRating bot={bot} job={job} environmentId={environmentId} />}
    </section>
  );
}
