// Offline round trip through both speech engines and the real command resolver.
// Run from the repository root with both English models installed.
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

const root = mkdtempSync(join(tmpdir(), "orbit-commands-"));
const corpus = join(root, "commands.txt");
const output = join(root, "report.json");
const check = stage => execFileSync("pnpm", [
  "--filter", "@orbit/web", "exec", "vp", "test", "run", "--project", "unit",
  "src/orbit/voice/shortcutActions.test.ts",
], { env: { ...process.env, TEST_SPEECH_DIR: root, TEST_SPEECH_STAGE: stage }, stdio: "inherit" });

check("prepare");
execFileSync("sh", ["scripts/tts-smoke.sh"], {
  env: { ...process.env, TEST_SPEECH_CORPUS_PATH: corpus }, stdio: "inherit",
});
check("resolve");
const { hits, positives, negative, wrong } = JSON.parse(readFileSync(output, "utf8"));
console.log("Synthetic phrase report", output);
console.log(hits, "of", positives, "matched,", wrong, "wrong targets,", negative, "negative samples");
if (wrong || hits / positives < 0.95) process.exitCode = 1;
