// The shapes match the Improver contract (REST /improvements). Times are epoch milliseconds.
import type { SuggestionSource } from "@orbit/contracts";
import type { Id } from "./types";

export type ImprovementKind = "soul" | "skill";
export type ImprovementState = "applied" | "proposed" | "rejected" | "reverted";

export interface Improvement {
  readonly id: Id;
  readonly kind: ImprovementKind;
  /** An agent id (soul) or `own:<folder>` (skill). */
  readonly target: string;
  readonly targetName: string | null;
  readonly oldText: string;
  readonly newText: string;
  readonly why: string;
  /** Task ids or short notes. */
  readonly evidence: ReadonlyArray<string>;
  readonly state: ImprovementState;
  readonly sourceAgent: string | null;
  readonly sourceRef?: SuggestionSource | undefined;
  readonly appliedVersion: number | null;
  readonly createdAt: number;
  readonly decidedAt: number | null;
}

export interface ImprovementDraft {
  readonly kind: ImprovementKind;
  readonly target: string;
  readonly text: string;
  readonly expectedText: string;
  readonly why: string;
  readonly sourceRef?: SuggestionSource;
  readonly evidence?: readonly string[];
}

/** The native proposal and review flow. A stale target rejects with `changed_since`. */
export interface ImprovementsApi {
  readonly skillChanges: SkillChangesApi;
  /** Newest first. */
  list(state?: ImprovementState): Promise<ReadonlyArray<Improvement>>;
  /** Applies a proposed improvement. */
  propose(input: ImprovementDraft): Promise<Improvement>;
  approve(id: Id): Promise<Improvement>;
  reject(id: Id): Promise<Improvement>;
  /** Puts the old text back. Only while the current text still equals the improved text. */
  revert(id: Id): Promise<Improvement>;
}

export interface SkillChangeDraft {
  readonly sourceId: string;
  readonly targetId: string | null;
  readonly reason: string;
}

export interface SkillChange extends SkillChangeDraft {
  readonly id: string;
  readonly sourceName: string;
  readonly targetName: string | null;
  readonly state: "proposed" | "applied" | "rejected" | "restored";
}

export interface SkillChangeReview {
  readonly reviewToken: string;
  readonly sourceBody: string;
  readonly mergedBody: string | null;
  readonly agents: ReadonlyArray<{ readonly id: string; readonly name: string; readonly change: string }>;
  readonly automations: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly kind: "Workflow" | "Routine";
    readonly enabled: boolean;
    readonly steps: readonly string[];
  }>;
}

export interface SkillChangesApi {
  list(): Promise<readonly SkillChange[]>;
  propose(input: SkillChangeDraft): Promise<SkillChange>;
  suggest(): Promise<{ readonly count: number }>;
  review(id: string): Promise<SkillChangeReview>;
  approve(id: string, reviewToken: string): Promise<SkillChange>;
  reject(id: string): Promise<void>;
  restore(skillId: string, mergeId?: string): Promise<void>;
}
