import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SILERO_VAD } from "../sidecar/src/speech/silero.ts";

export async function stageVoice(root, out) {
  const catalog = JSON.parse(readFileSync(join(root, "sidecar/src/speech/catalog.json"), "utf8"));
  const cache = join(root, ".orbit-build-cache/voice");
  mkdirSync(cache, { recursive: true });
  mkdirSync(out, { recursive: true });
  const models = [
    catalog.models.find((m) => m.id === "handy-computer/moonshine-tiny-gguf"),
    SILERO_VAD,
  ];
  for (const m of models) {
    const file = join(cache, m.filename);
    const url = "https://huggingface.co/" + m.id + "/resolve/" + m.revision + "/" + m.filename;
    const bytes = existsSync(file)
      ? readFileSync(file)
      : Buffer.from(
          await (await fetch(url, { signal: AbortSignal.timeout(120000) })).arrayBuffer(),
        );
    if (bytes.length !== m.size || createHash("sha256").update(bytes).digest("hex") !== m.sha256)
      throw Error("Invalid offline speech asset " + file);
    writeFileSync(file, bytes);
    writeFileSync(join(out, m.filename), bytes);
  }
  for (const name of ["Moonshine.txt", "Silero.txt"])
    writeFileSync(join(out, name), readFileSync(join(root, "scripts", "voice-notices", name)));
  writeFileSync(join(out, "sources.json"), JSON.stringify(models, null, 2));
}
