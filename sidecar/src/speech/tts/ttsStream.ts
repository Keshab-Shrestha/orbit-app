// WebSocket route for speech out. The client sends JSON commands; the server answers with JSON
// events and binary 16-bit PCM frames. Closing the socket stops the speech.
import {
  AuthOrchestrationOperateScope,
  TTS_MAX_TEXT_CHARS,
  TTS_SAMPLE_RATE,
  TTS_STREAM_PATH,
  TtsStreamCommand,
  type TtsStreamEvent,
} from "@orbit/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as Socket from "effect/socket/Socket";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import type { SpeakEvent, SpeakHandle } from "./SpeechOutQueue.ts";
import * as TtsService from "./TtsService.ts";

const decodeCommand = Schema.decodeUnknownEffect(Schema.fromJsonString(TtsStreamCommand));
/** A command is a JSON object around at most TTS_MAX_TEXT_CHARS characters (up to 4 bytes each). */
const MAX_COMMAND_BYTES = TTS_MAX_TEXT_CHARS * 4 + 4096;

type Outgoing = string | Uint8Array;

/** The frames one speech event becomes: JSON text, and for audio a header then the PCM bytes. */
export function framesFor(id: number, event: SpeakEvent): Outgoing[] {
  const json = (value: TtsStreamEvent) => JSON.stringify(value);
  switch (event.type) {
    case "start":
      return [json({ type: "start", id, sampleRate: TTS_SAMPLE_RATE })];
    case "chunk": {
      const { pcm, sentenceIndex, sentenceCount } = event.chunk;
      return [
        json({ type: "sentence", id, index: sentenceIndex, count: sentenceCount }),
        new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength),
      ];
    }
    case "done":
      return [json({ type: "done", id })];
    case "stopped":
      return [json({ type: "stopped", id })];
    case "error":
      return [json({ type: "error", id, message: event.message })];
  }
}

const errorFrame = (message: string, id?: number): string =>
  JSON.stringify({ type: "error", ...(id === undefined ? {} : { id }), message } satisfies TtsStreamEvent);

/** Starts one speak command. A request the queue refuses becomes an error frame. */
function startSpeaking(
  tts: Pick<TtsService.TtsService["Service"], "speak">,
  command: Extract<TtsStreamCommand, { type: "speak" }>,
  send: (frame: Outgoing) => void,
  handles: Set<SpeakHandle>,
): void {
  const { id, text, voice, speed, mode } = command;
  try {
    let handle: SpeakHandle | undefined;
    handle = tts.speak({ text, voice, speed, ...(mode ? { mode } : {}) }, (event) => {
      for (const frame of framesFor(id, event)) send(frame);
      if (handle && event.type !== "chunk" && event.type !== "start") handles.delete(handle);
    });
    handles.add(handle);
  } catch (error) {
    send(errorFrame(error instanceof Error ? error.message : "Could not read aloud.", id));
  }
}

export const runTtsSocket = Effect.fn("tts.runSocket")(function* (
  socket: Socket.Socket,
  tts: Pick<TtsService.TtsService["Service"], "speak" | "stop">,
) {
  const writer = yield* socket.writer;
  const reader = yield* socket.reader;
  const outgoing = yield* Queue.unbounded<Outgoing>();
  const handles = new Set<SpeakHandle>();
  const send = (frame: Outgoing) => void Queue.offerUnsafe(outgoing, frame);

  // One writer fiber keeps frames in the order the engine produced them.
  yield* Effect.forever(Queue.take(outgoing).pipe(Effect.flatMap((frame) => writer.write(frame)))).pipe(
    Effect.forkScoped,
  );
  // Closing the socket stops the speech.
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      for (const handle of handles) handle.stop();
    }),
  );

  const handle = Effect.fn("tts.handleFrame")(function* (data: string | Uint8Array) {
    if (typeof data !== "string") return;
    if (new TextEncoder().encode(data).byteLength > MAX_COMMAND_BYTES)
      return send(errorFrame("Command is too large."));
    const command = yield* decodeCommand(data).pipe(Effect.result);
    if (command._tag === "Failure") return send(errorFrame("Invalid speech command."));
    if (command.success.type === "stop") return yield* tts.stop;
    startSpeaking(tts, command.success, send, handles);
  });

  yield* Effect.gen(function* () {
    while (true) {
      const frames = yield* reader.pull;
      for (const frame of frames) yield* handle(frame);
    }
  }).pipe(Effect.timeoutOrElse({ duration: "30 minutes", orElse: () => Effect.void }), Effect.ignore);
});

export const ttsStreamRouteLayer = Layer.unwrap(
  Effect.gen(function* () {
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const tts = yield* TtsService.TtsService;
    return HttpRouter.add(
      "GET",
      TTS_STREAM_PATH,
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const session = yield* auth
          .authenticateWebSocketUpgrade(request, "media")
          .pipe(Effect.result);
        if (session._tag === "Failure") return HttpServerResponse.empty({ status: 401 });
        if (!session.success.scopes.includes(AuthOrchestrationOperateScope))
          return HttpServerResponse.empty({ status: 403 });
        const socket = yield* request.upgrade;
        yield* runTtsSocket(socket, tts).pipe(Effect.scoped);
        return HttpServerResponse.empty();
      }),
    );
  }),
);
