// Pure helpers for a picture the owner adds as a background. No browser API here, so the tests run in node.

export const MAX_PICTURE_SIDE = 3840;
const ALLOWED_TYPES: ReadonlySet<string> = new Set(["image/jpeg", "image/png", "image/webp"]);
const EXTENSION_TYPES: Readonly<Record<string, string>> = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };
const FALLBACK_NAME = "picture";

const extensionOf = (name: string): string => {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
};

/** The type to trust for a file: its own type, else the one its extension names. Empty when neither is a picture type. */
export function pictureType(file: { readonly name: string; readonly type: string }): string {
  if (file.type !== "") return ALLOWED_TYPES.has(file.type) ? file.type : "";
  return EXTENSION_TYPES[extensionOf(file.name)] ?? "";
}

/** True for a JPG, PNG or WebP file, judged by type and extension. */
export const isAllowedPicture = (file: { readonly name: string; readonly type: string }): boolean => pictureType(file) !== "";

/** The size to draw at: the same one when the longer side fits, else the longer side becomes `max`. */
export function pickTargetSize(width: number, height: number, max: number): { width: number; height: number } {
  const longer = Math.max(width, height);
  if (longer <= max) return { width, height };
  const scale = max / longer;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** A file name the service accepts: no path, no control characters, not empty. The service sanitises again. */
export function safeSuggestedName(name: string): string {
  // eslint-disable-next-line no-control-regex -- control characters are exactly what is removed
  const base = (name.split(/[\\/]/).pop() ?? "").replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "").trim().replace(/^\.+/, "");
  return (base === "" ? FALLBACK_NAME : base).slice(0, 120);
}
