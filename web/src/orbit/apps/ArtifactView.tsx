import type { AppKind, AppsApi, OrbitAppPage } from "../api";
import { cn } from "../../lib/utils";
import { Markdown } from "../knowledge/Markdown";
import { AppRunner } from "./AppRunner";

// ADR-177. Shows an artifact by its kind. A page runs in its locked box (`AppRunner`). Markdown and SVG are only shown:
// - Markdown goes through the small Orbit parser, which never parses raw HTML: a `<script>` in it is plain text.
// - An SVG is an image from a `data:` address. In an image no script runs and no outside file loads, whatever the SVG says.

/** The `data:` address of an SVG text. */
export const svgDataUrl = (svg: string): string => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

export interface ArtifactViewProps {
  readonly app: Pick<OrbitAppPage, "id" | "name" | "canAsk" | "html"> & { readonly kind: AppKind };
  readonly api: AppsApi;
  /** The frame classes. A page keeps its white frame. A Markdown text takes the colours of the window. */
  readonly className?: string;
}

export function ArtifactView({ app, api, className }: ArtifactViewProps) {
  if (app.kind === "markdown") {
    return (
      <article aria-label={`Artifact: ${app.name}`} className={cn(className, "overflow-auto bg-transparent p-4")}>
        <Markdown source={app.html} />
      </article>
    );
  }
  if (app.kind === "svg") {
    return (
      <div className={cn(className, "flex items-center justify-center overflow-auto p-4")}>
        <img src={svgDataUrl(app.html)} alt={app.name} className="max-h-full max-w-full" />
      </div>
    );
  }
  return <AppRunner app={app} api={api} {...(className === undefined ? {} : { className })} />;
}
