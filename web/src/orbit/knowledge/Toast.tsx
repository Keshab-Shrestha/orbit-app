import { toastManager } from "../../components/ui/toast";

export interface ToastMessage {
  readonly text: string;
  readonly tone?: "info" | "error";
  readonly undo?: () => void;
  /** One other button, for example a link to what was made. */
  readonly action?: { readonly label: string; readonly run: () => void };
}

const TOAST_MS = 7000;

/** Shows a message on the shared toast stack. `toast` is always null: the app mounts the stack once. */
export function showToast({ text, tone = "info", undo, action }: ToastMessage): void {
  const id = toastManager.add({
    type: tone,
    title: text,
    timeout: TOAST_MS,
    ...(undo
      ? {
          actionProps: {
            children: "Undo",
            onClick: () => {
              undo();
              toastManager.close(id);
            },
          },
        }
      : action
        ? {
            actionProps: {
              children: action.label,
              onClick: () => {
                action.run();
                toastManager.close(id);
              },
            },
          }
        : {}),
  });
}

export function useToast(): { readonly toast: null; readonly show: (message: ToastMessage) => void } {
  return { toast: null, show: showToast };
}
