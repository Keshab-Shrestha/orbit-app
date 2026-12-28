import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";

/**
 * ADR-091. The local OmniRoute gateway. Orbit starts and stops the server only when the owner asks.
 * The status never holds the API key. The key goes in and never comes back.
 */
export const OmniRouteState = Schema.Literals(["stopped", "starting", "running", "error"]);
export type OmniRouteState = typeof OmniRouteState.Type;

export const OmniRouteStatus = Schema.Struct({
  state: OmniRouteState,
  port: Schema.NullOr(Schema.Int),
  pid: Schema.NullOr(Schema.Int),
  /** A text for the owner: why the state is `error`, or a hint. */
  message: Schema.NullOr(Schema.String),
  hasApiKey: Schema.Boolean,
  /** True when the chat provider instance `omniroute` exists. */
  connected: Schema.Boolean,
});
export type OmniRouteStatus = typeof OmniRouteStatus.Type;

export const OmniRouteActionInput = Schema.Union([
  Schema.Struct({ action: Schema.Literals(["start", "stop", "clearApiKey", "connectClaude", "disconnectClaude"]) }),
  Schema.Struct({
    action: Schema.Literal("setApiKey"),
    apiKey: TrimmedNonEmptyString.check(Schema.isMaxLength(512)),
  }),
]);
export type OmniRouteActionInput = typeof OmniRouteActionInput.Type;

export class OmniRouteError extends Schema.TaggedError<OmniRouteError>()("OmniRouteError", {
  message: Schema.String,
}) {}
