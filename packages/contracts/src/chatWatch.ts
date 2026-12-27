import * as Schema from "effect/Schema";
import { IsoDateTime, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const ChatWatchCondition = Schema.Literals(["checks_pass", "checks_fail", "checks_finish", "merged", "closed"]);
export type ChatWatchCondition = typeof ChatWatchCondition.Type;

export const CHAT_WATCH_CONDITIONS: Readonly<Record<ChatWatchCondition, string>> = {
  checks_pass: "CI checks pass",
  checks_fail: "A CI check fails",
  checks_finish: "CI checks finish",
  merged: "Pull request merges",
  closed: "Pull request closes or merges",
};

export const ChatWatch = Schema.Struct({
  id: Schema.String,
  threadId: ThreadId,
  url: Schema.String,
  kind: Schema.optional(Schema.Literals(["pull_request", "branch"])),
  remoteBranch: Schema.optional(Schema.String),
  commit: Schema.optional(Schema.String),
  condition: ChatWatchCondition,
  checkout: Schema.String,
  branch: Schema.String,
  deadline: IsoDateTime,
  status: Schema.Literals(["watching", "matched", "expired", "stopped", "unavailable"]),
  result: Schema.NullOr(Schema.String),
  checkedAt: Schema.NullOr(IsoDateTime),
});
export type ChatWatch = typeof ChatWatch.Type;

export const ListChatWatchesInput = Schema.Struct({ threadId: ThreadId });
export const ListChatWatchesResult = Schema.Struct({ watches: Schema.Array(ChatWatch) });
export const StartChatWatchInput = Schema.Struct({
  threadId: ThreadId,
  url: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(1_000))),
  condition: ChatWatchCondition,
  deadline: IsoDateTime,
  checkout: TrimmedNonEmptyString,
  branch: Schema.NullOr(Schema.String),
});
export type StartChatWatchInput = typeof StartChatWatchInput.Type;
export const StopChatWatchInput = Schema.Struct({ threadId: ThreadId, id: TrimmedNonEmptyString });
export type StopChatWatchInput = typeof StopChatWatchInput.Type;

export class ChatWatchError extends Schema.TaggedError<ChatWatchError>()("ChatWatchError", {
  message: Schema.String,
}) {}
