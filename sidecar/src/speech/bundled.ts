// @effect-diagnostics nodeBuiltinImport:off - macOS filesystem and process boundary.
import { createHash } from "node:crypto";
import { mkdir, readFile, stat, writeFile, mkdtemp, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { getSpeechModel } from "./model.ts";
import { SILERO_VAD } from "./silero.ts";

export async function installStarterSpeech(state: string, source: string) {
  const model = getSpeechModel("handy-computer/moonshine-tiny-gguf");
  if (!model) return;
  const dest = join(state, "speech", "models");
  if (
    await stat(dest).then(
      () => true,
      () => false,
    )
  )
    return;
  const files = await Promise.all(
    [model, SILERO_VAD].map(async (m) => {
      const file = join(source, m.filename);
      if ((await stat(file)).size !== m.size) throw Error("Wrong voice asset size");
      const bytes = await readFile(file);
      if (createHash("sha256").update(bytes).digest("hex") !== m.sha256)
        throw Error("Invalid voice asset");
      return { name: m.filename, bytes };
    }),
  );
  await mkdir(dirname(dest), { recursive: true });
  const staged = await mkdtemp(join(dirname(dest), ".starter-"));
  try {
    for (const { name, bytes } of files)
      await writeFile(join(staged, name), bytes, { flag: "wx", mode: 0o600 });
    await rename(staged, dest);
  } finally {
    await rm(staged, { recursive: true, force: true });
  }
  return model.id;
}

export function starterSpeech(state: string) {
  if (process.platform !== "darwin" || process.env.ORBIT_MODE !== "desktop" || !process.argv[1])
    return;
  return installStarterSpeech(state, join(dirname(process.argv[1]), "voice"));
}
