import type { Plugin } from "vite-plus";

// Keep optional features split by the entries which actually use them, including workers.
const cppMacroChunk = { name: "cpp-macros", test: /@shikijs[\\/]langs[\\/]dist[\\/]cpp-macro\.mjs$/ };
export const workerChunkGroups = [
  cppMacroChunk,
  { name: "docx-engine", test: /@betteroffice[\\/]docx[\\/]dist[\\/]chunk-[^/\\]+\.mjs$/ },
];

const chatFeatures = [
  "ServerBrowserSurface", "PersistentThreadTerminals", "GitActionsControl", "ChatRightPanel",
  "ChatHeader", "ThreadDetailsPanel", "useComposerSend", "ChatComposer", "Sidebar",
  "CommandPalette", "MessagesTimeline",
];
export const webChunkGroups = [
  { name: "effect", test: /node_modules[\\/]effect[\\/]/, entriesAware: true },
  { name: "contracts", test: /packages[\\/]contracts[\\/]src[\\/]/, entriesAware: true },
  { name: "scene-core", test: /three[\\/]build[\\/]three\.core\.js$/ },
  // The project icon picker supports every Lucide icon, including older aliases.
  { name: "icons", test: /lucide-react[\\/]dist[\\/]esm[\\/]icons[\\/][a-g][^/\\]*\.js$/, entriesAware: true },
  cppMacroChunk,
  { name: "vendor", test: /node_modules[\\/]/, entriesAware: true, minSize: 150_000 },
  ...chatFeatures.map((name) => ({
    name,
    test: new RegExp(String.raw`[\\/]${name}\.tsx?$`),
    entriesAware: true,
    minSize: 80_000,
  })),
];

// These upstream modules ship their codec, grammar or WASM as one JS payload.
const lazyPayloads = [
  { modules: /\/node_modules\/heic-to\/dist\/(?:csp|next)\/heic-to\.js$/, limitKB: 3_000 },
  { modules: /\/node_modules\/@shikijs\/langs\/dist\/emacs-lisp\.mjs$/, limitKB: 800 },
  { modules: /\/node_modules\/(?:@shikijs\/engine-oniguruma\/dist\/wasm-inlined|shiki\/dist\/wasm)\.mjs$/, limitKB: 640 },
];
export const largestPayloadKB = Math.max(...lazyPayloads.map((payload) => payload.limitKB));
const defaultLimitKB = 500;

/** Apply the ordinary Vite budget to app and worker chunks. Only a separately loaded
 * chunk made entirely of a known upstream payload gets its own size limit. */
export function chunkSizePlugin(): Plugin {
  return {
    name: "orbit:chunk-sizes",
    apply: "build",
    generateBundle(_, bundle) {
      if (!this.environment.config.build.minify) return;
      const startup = new Set<string>();
      const visit = (fileName: string) => {
        const chunk = bundle[fileName];
        if (chunk?.type !== "chunk" || startup.has(fileName)) return;
        startup.add(fileName);
        chunk.imports.forEach(visit);
      };
      for (const chunk of Object.values(bundle)) {
        if (chunk.type === "chunk" && (chunk.isEntry || chunk.facadeModuleId?.endsWith("/src/main.tsx"))) {
          visit(chunk.fileName);
        }
      }
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== "chunk") continue;
        const sizeKB = Buffer.byteLength(chunk.code) / 1000;
        if (sizeKB <= defaultLimitKB) continue;
        const ids = chunk.moduleIds.map((id) => id.replaceAll("\\", "/"));
        const payload = !startup.has(chunk.fileName) && ids.length > 0
          ? lazyPayloads.find(({ modules }) => ids.every((id) => modules.test(id)))
          : undefined;
        const limitKB = payload?.limitKB ?? defaultLimitKB;
        if (sizeKB > limitKB) this.warn(`${chunk.fileName} is ${Math.ceil(sizeKB)} kB (limit ${limitKB} kB).`);
      }
    },
  };
}
