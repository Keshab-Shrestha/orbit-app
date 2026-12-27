import type { AppKind } from "../api";

/** The file extension and MIME type of each kind of artifact (ADR-177). */
export const ARTIFACT_FILE: Readonly<Record<AppKind, { readonly ext: string; readonly mime: string }>> = {
  html: { ext: "html", mime: "text/html" },
  markdown: { ext: "md", mime: "text/markdown" },
  svg: { ext: "svg", mime: "image/svg+xml" },
};

/** The download name of an artifact: its name as a lowercase slug, plus the extension of its kind (`.html` when no kind is given). */
export function artifactFileName(name: string, kind: AppKind = "html"): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return `${slug || "artifact"}.${ARTIFACT_FILE[kind].ext}`;
}
