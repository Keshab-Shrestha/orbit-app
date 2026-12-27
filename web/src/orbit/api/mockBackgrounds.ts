// The mock of the Backgrounds area, for a plain browser tab: two fixture files, then what the page adds (in memory).
import { OrbitApiError } from "./liveHttp";
import { MAX_BACKGROUND_BYTES, MAX_BACKGROUND_FILES, type BackgroundFile, type BackgroundsApi } from "./backgroundsTypes";
import { safeSuggestedName } from "../../background/pictureFile";

const FIXTURE_ITEMS: ReadonlyArray<BackgroundFile> = [
  { name: "panorama.jpg", size: 1_170_570, modifiedAt: 1_764_000_000_000 },
  { name: "dusk.png", size: 804_212, modifiedAt: 1_763_000_000_000 },
];
const ALLOWED_TYPES: ReadonlySet<string> = new Set(["image/jpeg", "image/png", "image/webp"]);

/** `a.png` taken -> `a-2.png`, then `a-3.png`. The server uses the same suffix, because a name may not hold parentheses. */
function freeName(name: string, taken: ReadonlySet<string>): string {
  if (!taken.has(name)) return name;
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  for (let n = 2; ; n += 1) {
    const candidate = `${stem}-${n}${ext}`;
    if (!taken.has(candidate)) return candidate;
  }
}

export function createBackgroundsMock(): BackgroundsApi {
  let items: ReadonlyArray<BackgroundFile> = FIXTURE_ITEMS;
  return {
    list: async () => items.map((item) => ({ ...item })),
    add: async (file, suggestedName) => {
      if (!ALLOWED_TYPES.has(file.type)) throw new OrbitApiError(415, "unsupported_type", "Use a JPG, PNG or WebP picture.");
      if (file.size > MAX_BACKGROUND_BYTES) throw new OrbitApiError(413, "too_large", "The picture is bigger than 12 MB.");
      if (items.length >= MAX_BACKGROUND_FILES) throw new OrbitApiError(409, "too_many", "Remove a picture first.");
      const name = freeName(safeSuggestedName(suggestedName), new Set(items.map((item) => item.name)));
      const created = { name, size: file.size, modifiedAt: Date.now() };
      items = [...items, created];
      return { ...created };
    },
    remove: async (name) => {
      if (!items.some((item) => item.name === name)) throw new OrbitApiError(404, "not_found", "No such picture.");
      items = items.filter((item) => item.name !== name);
    },
  };
}
