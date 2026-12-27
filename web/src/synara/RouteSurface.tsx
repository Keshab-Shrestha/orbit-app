import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import { isElectron } from "../env";
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

/** The route's column: header on top, its content filling the rest. */
export function RouteSurface({ children }: { children: ReactNode }) {
  return (
    <div className="app-content-surface flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      {children}
    </div>
  );
}

/** Synara's compact route bar, with Orbit's native window controls and drag region. */
export function RouteSurfaceHeader({ children }: { children: ReactNode }) {
  return (
    <WorkspacePageHeader
      electron={isElectron}
      className="z-10 h-auto! max-h-none! bg-transparent px-(--workspace-gutter)!"
    >
      <div data-slot="route-bar" className="mx-auto flex w-full max-w-[1480px] flex-wrap items-center gap-x-2 sm:gap-x-3">
        {children}
      </div>
    </WorkspacePageHeader>
  );
}

export function RouteTitle({
  title,
  icon: Icon,
  description,
}: {
  title: string;
  icon?: LucideIcon | undefined;
  description?: string | undefined;
}) {
  return (
    <div
      data-slot="route-title"
      className="flex min-h-[calc(var(--workspace-topbar-height)-1px)] min-w-0 flex-[1_0_min(100%,8rem)] items-center gap-2 py-1"
    >
      {Icon && (
        <span className="orbit-page-emblem">
          <Icon aria-hidden className="size-4.5" />
        </span>
      )}
      <div className="min-w-0">
        <h1 className="orbit-page-title truncate" title={description || title}>{title}</h1>
        {description && (
          <p className="sr-only" title={description}>
            {description}
          </p>
        )}
      </div>
    </div>
  );
}

export function RouteToolbar({ children }: { children: ReactNode }) {
  return (
    <div data-slot="route-toolbar" className="my-0.5 flex max-w-full flex-wrap items-center gap-2">
      {children}
    </div>
  );
}
