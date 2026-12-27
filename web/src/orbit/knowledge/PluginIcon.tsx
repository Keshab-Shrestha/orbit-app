import { Clapperboard, Drama, Puzzle } from "lucide-react";
import { cn } from "../../lib/utils";

const assets = import.meta.glob<string>("./plugin-icons/*.svg", {
  query: "?url&no-inline",
  import: "default",
  eager: true,
});

const fullBleed = new Set([
  "composio",
  "figma",
  "canva",
  "vercel",
  "clickhouse",
  "firecrawl",
  "neon",
  "resend",
  "supabase",
  "dynatrace",
  "aikido",
  "datadog",
  "workos",
  "langfuse",
  "sentry",
]);

const aliases = new Map([
  ["teams", "microsoft_teams"],
  ["outlook-calendar", "outlook"],
  ["outlook-email", "outlook"],
  ["monday-com", "monday"],
]);

export function PluginIcon({
  service = "mcp",
  size = "medium",
}: {
  service?: string | undefined;
  size?: "small" | "medium" | "large";
}) {
  const slug = aliases.get(service) ?? service.replaceAll("-", "");
  const image = assets["./plugin-icons/" + slug + ".svg"];
  const coversTile = fullBleed.has(slug);
  const Icon =
    service === "viral-explainers" ? Clapperboard : service === "playwright" ? Drama : Puzzle;
  return (
    <span
      aria-hidden="true"
      data-plugin-icon={service}
      className={cn(
        "inline-grid shrink-0 place-items-center overflow-hidden border",
        size === "large"
          ? "size-10 rounded-xl"
          : size === "small"
            ? "size-6 rounded-md"
            : "size-8 rounded-lg",
        image
          ? coversTile
            ? "border-border bg-transparent"
            : "border-black/10 bg-white"
          : "border-[var(--orbit-chat-gold,var(--orbit-accent))]/20 bg-[var(--orbit-chat-gold,var(--orbit-accent))]/10 text-[var(--orbit-chat-gold,var(--orbit-accent))]",
      )}
    >
      {image ? (
        <img
          alt=""
          src={image}
          draggable={false}
          className={coversTile ? "size-full object-cover" : "size-[72%] object-contain"}
        />
      ) : (
        <Icon className="size-[58%]" />
      )}
    </span>
  );
}
