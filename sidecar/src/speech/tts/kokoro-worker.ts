// @effect-diagnostics nodeBuiltinImport:off - child process entry; plain Node.
// Runs Kokoro in its own process. The ONNX runtime must never run on a thread the host can stop,
// so the host forks this file and kills the process if it must stop. Nothing here reaches the
// network: the model loads from the verified folder only (local_files_only).
import * as NodeFs from "node:fs";
import * as NodePath from "node:path";

export type WorkerInit = { type: "init"; directory: string };
export type WorkerRequest = {
  type: "synthesize";
  id: number;
  text: string;
  voice: string;
  speed: number;
};
export type WorkerReply =
  | { type: "ready" }
  | { type: "load-error"; message: string }
  | { type: "audio"; id: number; pcm: Int16Array; sampleRate: number }
  | { type: "error"; id: number; message: string };

const SAMPLE_RATE = 24_000;
const STYLE_SIZE = 256;
const MAX_STYLE_ROWS = 509;
const send = (message: WorkerReply) => process.send?.(message);

// If the host goes away, leave too.
process.on("disconnect", () => process.exit(0));

type Loaded = {
  generate(text: string, options: { voice: string; speed: number }): Promise<{ audio: Float32Array }>;
  generate_from_ids(
    ids: unknown,
    options: { voice: string; speed: number },
  ): Promise<{ audio: Float32Array; sampling_rate: number }>;
};

let directory = "";
let loaded: Promise<Loaded> | null = null;
const voiceCache = new Map<string, Float32Array>();

const readVoice = (voice: string) => {
  const cached = voiceCache.get(voice);
  if (cached) return cached;
  const bytes = NodeFs.readFileSync(NodePath.join(directory, "voices", `${voice}.bin`));
  const data = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  voiceCache.set(voice, data);
  return data;
};

async function load(init: WorkerInit) {
  directory = init.directory;
  const transformers = await import("@huggingface/transformers");
  // No remote host is ever contacted: only the verified folder is read.
  transformers.env.allowRemoteModels = false;
  transformers.env.allowLocalModels = true;
  transformers.env.localModelPath = NodePath.dirname(directory);
  const { KokoroTTS } = await import("kokoro-js");
  const name = NodePath.basename(directory);
  const model = await transformers.StyleTextToSpeech2Model.from_pretrained(name, {
    dtype: "q8",
    device: "cpu",
    local_files_only: true,
  });
  // The verified tokenizer.json is the only tokenizer file; no tokenizer_config.json is needed.
  const tokenizerJson = JSON.parse(NodeFs.readFileSync(NodePath.join(directory, "tokenizer.json"), "utf8"));
  const tokenizer = new transformers.PreTrainedTokenizer(tokenizerJson, {});
  const tts = new KokoroTTS(model as never, tokenizer as never) as unknown as Loaded & {
    _validate_voice: (voice: string) => string;
  };
  // kokoro-js knows English voices only and reads its own bundled voice files. Use ours instead.
  tts._validate_voice = (voice) => voice.charAt(0);
  tts.generate_from_ids = async (ids, { voice, speed }) => {
    const rows = (ids as { dims: number[] }).dims.at(-1) ?? 0;
    const offset = STYLE_SIZE * Math.min(Math.max(rows - 2, 0), MAX_STYLE_ROWS);
    const style = readVoice(voice).slice(offset, offset + STYLE_SIZE);
    const output = await (model as never as (inputs: object) => Promise<{ waveform: { data: Float32Array } }>)({
      input_ids: ids,
      style: new transformers.Tensor("float32", style, [1, STYLE_SIZE]),
      speed: new transformers.Tensor("float32", [speed], [1]),
    });
    return { audio: output.waveform.data, sampling_rate: SAMPLE_RATE };
  };
  return tts as Loaded;
}

const toPcm16 = (samples: Float32Array) => {
  const pcm = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]!));
    pcm[i] = Math.round(clamped * 32767);
  }
  return pcm;
};

async function synthesize(request: WorkerRequest) {
  const tts = await loaded!;
  // kokoro-js phonemizes with English rules: US English for "a" voices, UK English for the rest.
  return (await tts.generate(request.text, { voice: request.voice, speed: request.speed })).audio;
}

process.on("message", async (message: WorkerInit | WorkerRequest) => {
  if (message.type === "init") {
    loaded = load(message);
    loaded.then(
      () => send({ type: "ready" }),
      (error: Error) => send({ type: "load-error", message: error.message }),
    );
    return;
  }
  try {
    if (!loaded) throw new Error("Worker is not initialised.");
    send({ type: "audio", id: message.id, pcm: toPcm16(await synthesize(message)), sampleRate: SAMPLE_RATE });
  } catch (error) {
    send({ type: "error", id: message.id, message: error instanceof Error ? error.message : String(error) });
  }
});
