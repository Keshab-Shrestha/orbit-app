import { useState, type ReactNode } from "react";

import {
  AlertDialog,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../../components/ui/alert-dialog";
import { ErrorLine, Field, TextInput, useAction } from "./controls";
import { Button } from "../../components/ui/button";

export interface ConfirmDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  readonly description: ReactNode;
  readonly confirmLabel: string;
  /** If set, a second step asks the user to type this word before the action runs. */
  readonly typeToConfirm?: string;
  readonly onConfirm: () => Promise<unknown>;
}

/** A confirmation. With `typeToConfirm` it has two steps: read, then type the word. */
export function ConfirmDialog(props: ConfirmDialogProps) {
  const { open, onOpenChange, title, description, confirmLabel, typeToConfirm, onConfirm } = props;
  const [step, setStep] = useState<1 | 2>(1);
  const [typed, setTyped] = useState("");
  const action = useAction();

  const close = (next: boolean) => {
    if (!next) {
      setStep(1);
      setTyped("");
      action.clearError();
    }
    onOpenChange(next);
  };

  const needsTyping = typeToConfirm !== undefined && step === 2;
  const typedOk = !needsTyping || typed.trim().toLowerCase() === typeToConfirm.toLowerCase();

  const confirm = async () => {
    if (typeToConfirm !== undefined && step === 1) {
      setStep(2);
      return;
    }
    if (await action.run(onConfirm)) close(false);
  };

  return (
    <AlertDialog open={open} onOpenChange={close}>
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription render={<div />}>
            {description}
            {typeToConfirm !== undefined ? (
              <p className="mt-2 text-[length:var(--orbit-text-caption)] tabular-nums">Step {step} of 2</p>
            ) : null}
          </AlertDialogDescription>
          {needsTyping ? (
            <Field label={`Type ${typeToConfirm} to go on`}>
              {(id) => (
                <TextInput id={id} value={typed} autoComplete="off" onChange={(event) => setTyped(event.target.value)} />
              )}
            </Field>
          ) : null}
          <ErrorLine>{action.error}</ErrorLine>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Button size="orbit" variant="outline" onClick={() => close(false)}>Cancel</Button>
          <Button size="orbit" variant="destructive-outline" disabled={!typedOk || action.busy} onClick={() => void confirm()}>
            {typeToConfirm !== undefined && step === 1 ? "Continue" : confirmLabel}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
