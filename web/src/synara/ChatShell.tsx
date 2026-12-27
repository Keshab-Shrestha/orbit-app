// Adapted from Synara apps/web/src/components/ChatShell.tsx.
import type { ComponentProps } from "react";
import { SidebarProvider } from "../components/ui/sidebar";
import { cn } from "../lib/utils";
import "./shell.css";

export function ChatShell({ className, ...props }: ComponentProps<typeof SidebarProvider>) {
  return (
    <SidebarProvider
      {...props}
      data-sidebar-side="left"
      data-sidebar-layout="rail"
      className={cn("h-svh overflow-hidden bg-[var(--app-rail-shell-background)]", className)}
    />
  );
}
