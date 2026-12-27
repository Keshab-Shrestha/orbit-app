import { readFile, writeFile } from "node:fs/promises";
import { generateThirdPartyLicenseManifest } from "../tools/lib/third-party-licenses.ts";

const file = process.argv[2];
if (!file) throw new Error("Pass a third-party-licenses.json output path");
if (process.argv[3] !== "--verify") {
  const manifest = await generateThirdPartyLicenseManifest({
    configFile: new URL("../third-party-licenses.config.json", import.meta.url),
    packageManifests: ["web", "sidecar", "desktop"].map(bundle => ({
      bundle, path: new URL(`../${bundle}/package.json`, import.meta.url),
    })),
  });
  await writeFile(file, JSON.stringify(manifest));
}
const { schemaVersion, entries } = JSON.parse(await readFile(file, "utf8"));
if (schemaVersion !== 1 || !Array.isArray(entries) ||
    !entries.some(e => e.kind === "package" && e.name === "react") ||
    !entries.some(e => e.kind === "custom" && e.name === "opencode Office viewers") ||
    entries.some(e => !e.name || !e.license || !e.noticeText?.trim() || !e.bundles?.length)) {
  throw new Error("Incomplete offline notices");
}
console.log(`Verified ${entries.length} offline notices`);
