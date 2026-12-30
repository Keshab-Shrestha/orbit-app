import type { GoalPortion } from "@orbit/contracts";

export type Proof = NonNullable<GoalPortion["proof"]>;
type Proved = NonNullable<GoalPortion["proved"]>;
export type Picture = NonNullable<Proved["pictures"]>[number];
export interface ProofPart {
  readonly title: string;
  readonly name: string;
  readonly done: boolean;
  readonly proof: Proof | null;
  readonly proved: Proved | null;
  readonly reviewed: boolean;
}

export const lacksProof = (part: Pick<ProofPart, "done" | "proved">): boolean => part.done && part.proved?.state === "missing";

/** The state of a finished part in a few words. It never says only "Done" when a promised proof is absent. */
export function proofWord(part: ProofPart): string {
  if (part.reviewed) return "Review passed";
  if (lacksProof(part)) return "No proof";
  if (part.proof?.kind === "answer") return "Answer only";
  if (part.proved?.checks) return "Check passed";
  if (part.proved?.pictures) return part.proved.pictures.length === 1 ? "1 picture" : `${part.proved.pictures.length} pictures`;
  if (part.proved?.files) return part.proved.files.length === 1 ? "1 file" : `${part.proved.files.length} files`;
  return "Done";
}
