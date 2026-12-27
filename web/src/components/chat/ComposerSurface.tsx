import { COMPOSER_SURFACE_SHADOW_CLASS_NAME } from "../../synara/surfaceStyles";
import type { ComponentProps } from "react";

import { cn } from "~/lib/utils";

function Shell({
  contextRow = false,
  className,
  ...props
}: ComponentProps<"div"> & { contextRow?: boolean }) {
  return (
    <div
      data-slot="composer-shell"
      data-context-row={contextRow || undefined}
      className={cn(
        "@container/composer-surface group/composer-surface relative isolate mx-auto w-full max-w-(--chat-content-max-width)",
        "[--chat-composer-drawer-inset:1.375rem] [--chat-composer-glass-surface:var(--popover)] [--chat-composer-outline:var(--surface-border)]",
        "dark:[--chat-composer-highlight:rgb(255_255_255/3%)]",
        "dark:[html[data-theme-id]:not([data-theme-id=orbit-chat])_&]:[--chat-composer-highlight:color-mix(in_srgb,var(--app-theme-input)_12%,transparent)]",
        "dark:[html[data-theme-id=orbit-chat]_&]:[--chat-composer-highlight:color-mix(in_srgb,#432d48_12%,transparent)]",
        "before:pointer-events-none before:absolute before:inset-0 before:z-0 before:rounded-(--composer-radius) before:bg-(--chat-composer-glass-surface)/(--composer-glass-alpha) before:backdrop-blur-(--composer-glass-blur) before:backdrop-saturate-(--composer-glass-saturation)",
        "not-supports-[((backdrop-filter:blur(1px))_or_(-webkit-backdrop-filter:blur(1px)))]:before:bg-(--chat-composer-glass-surface)",
        "has-data-[composer-banner-surface=attached]:before:hidden",
        // With a context row below, the card paints its own glass (see Host) so the row stays bare.
        "data-context-row:before:hidden",
        className,
      )}
      {...props}
    />
  );
}

const outlineClasses =
  "after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:border after:border-(--chat-composer-outline) dark:after:inset-shadow-2xs dark:after:inset-shadow-(color:--chat-composer-highlight)";

function Host({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="composer-host"
      className={cn(
        COMPOSER_SURFACE_SHADOW_CLASS_NAME,
        "relative z-10 w-full rounded-(--composer-radius) after:z-1",
        "motion-safe:transition-shadow focus-within:shadow-[0_0_0_2px_color-mix(in_srgb,var(--ring)_14%,transparent)] focus-within:[--chat-composer-outline:color-mix(in_srgb,var(--ring)_60%,var(--surface-border))] group-data-context-row/composer-surface:before:pointer-events-none group-data-context-row/composer-surface:before:absolute group-data-context-row/composer-surface:before:inset-0 group-data-context-row/composer-surface:before:-z-1 group-data-context-row/composer-surface:before:rounded-(--composer-radius) group-data-context-row/composer-surface:before:bg-(--chat-composer-glass-surface)/(--composer-glass-alpha) group-data-context-row/composer-surface:before:backdrop-blur-(--composer-glass-blur) group-data-context-row/composer-surface:before:backdrop-saturate-(--composer-glass-saturation)",
        outlineClasses,
        "group-has-data-[composer-banner-surface=attached]/composer-surface:shadow-none group-has-data-[composer-banner-surface=attached]/composer-surface:before:hidden group-has-data-[composer-banner-surface=attached]/composer-surface:after:hidden",
        className,
      )}
      {...props}
    />
  );
}

function Main({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-chat-composer-main-surface="true"
      className={cn(
        "group relative z-10 rounded-(--composer-radius) p-px",
        outlineClasses,
        "after:z-20 after:hidden group-has-data-[composer-banner-surface=attached]/composer-surface:after:block",
        "group-has-data-[composer-banner-surface=attached]/composer-surface:bg-(--chat-composer-glass-surface)/(--composer-glass-alpha) group-has-data-[composer-banner-surface=attached]/composer-surface:backdrop-blur-(--composer-glass-blur) group-has-data-[composer-banner-surface=attached]/composer-surface:backdrop-saturate-(--composer-glass-saturation)",
        "group-has-data-[composer-banner-surface=attached]/composer-surface:shadow-composer dark:group-has-data-[composer-banner-surface=attached]/composer-surface:shadow-none",
        "not-supports-[((backdrop-filter:blur(1px))_or_(-webkit-backdrop-filter:blur(1px)))]:group-has-data-[composer-banner-surface=attached]/composer-surface:bg-(--chat-composer-glass-surface)",
        "group-has-data-[composer-banner-surface=attached]/composer-surface:**:data-[chat-composer-mobile-collapsed=true]:min-h-[calc(1rem+1px)]",
        className,
      )}
      {...props}
    />
  );
}

/** A row under the card (environment, worktree, branch); page-coloured glass hides the timeline scrolling behind it. */
function ContextStrip({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="composer-context-strip"
      className={cn(
        "group/composer-context surface-glass relative flex w-full items-center gap-2 overflow-x-clip px-2 pt-2 text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
}

export const ComposerSurface = { Shell, Host, Main, ContextStrip };
