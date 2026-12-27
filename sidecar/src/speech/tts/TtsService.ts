// @effect-diagnostics nodeBuiltinImport:off - joins the state directory path.
import * as NodePath from "node:path";

import type { TtsStatus } from "@orbit/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../../config.ts";
import { KokoroEngine } from "./KokoroEngine.ts";
import { SpeechOutController } from "./SpeechOutController.ts";
import type { SpeakEvent, SpeakHandle, SpeakRequest } from "./SpeechOutQueue.ts";
import { TtsModelStore } from "./TtsModelStore.ts";

export class TtsService extends Context.Service<
  TtsService,
  {
    readonly status: Effect.Effect<TtsStatus>;
    readonly startDownload: Effect.Effect<TtsStatus>;
    readonly cancelDownload: Effect.Effect<TtsStatus>;
    /** Throws TtsRequestError synchronously for an invalid request. */
    readonly speak: (request: SpeakRequest, onEvent: (event: SpeakEvent) => void) => SpeakHandle;
    readonly stop: Effect.Effect<void>;
  }
>()("orbit/speech/tts/TtsService") {}

export const layer = Layer.effect(
  TtsService,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const store = new TtsModelStore({
      directory: NodePath.join(config.stateDir, "speech", "tts", "kokoro"),
    });
    const controller = new SpeechOutController({ engine: new KokoroEngine({ store }), store });
    yield* Effect.addFinalizer(() => Effect.promise(() => controller.dispose()));
    return TtsService.of({
      status: Effect.promise(() => controller.status()),
      startDownload: Effect.promise(() => controller.startDownload()),
      cancelDownload: Effect.promise(() => controller.cancelDownload()),
      speak: (request, onEvent) => controller.speak(request, onEvent),
      stop: Effect.sync(() => controller.stop()),
    });
  }),
);
