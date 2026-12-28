import { openCommandPalette } from "../commandPaletteBus";
import { toastManager } from "../components/ui/toast";
import { startNewThreadFromContext } from "../lib/chatThreadActions";
import type { useHandleNewThread } from "./useHandleNewThread";

/** Starts an empty chat in the current project. With no project to use, the palette asks where to start it. */
export async function startFreshChat(
  context: Pick<
    ReturnType<typeof useHandleNewThread>,
    "activeDraftThread" | "activeThread" | "defaultProjectRef" | "handleNewThread"
  >,
): Promise<void> {
  try {
    const started = await startNewThreadFromContext({
      activeDraftThread: context.activeDraftThread,
      activeThread: context.activeThread ?? undefined,
      defaultProjectRef: context.defaultProjectRef,
      handleNewThread: (ref) => context.handleNewThread(ref, { fresh: true }),
    });
    if (!started) openCommandPalette({ open: "new-thread-in" });
  } catch (error) {
    toastManager.add({ type: "error", title: "Could not start chat", description: String(error) });
  }
}
