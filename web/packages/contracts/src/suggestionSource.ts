/** The Orbit chat or task run that produced a reviewable suggestion. */
export interface SuggestionSource {
  readonly threadId: string;
  readonly title?: string | null;
  readonly environmentId?: string | null;
  readonly taskRunId?: string | null;
  readonly taskId?: string | null;
}
