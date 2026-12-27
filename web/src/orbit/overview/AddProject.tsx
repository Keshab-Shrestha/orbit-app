import { openCommandPalette } from "../../commandPaletteBus";
import { useState } from "react";

import { ErrorLine, Field, TextInput, useAction } from "./controls";
import { Button } from "../../components/ui/button";
import { projectFromInput, type ProjectInput } from "./format";

/** One field: a folder path or a clone URL. */
export function AddProject({ onAdd }: { readonly onAdd: (input: ProjectInput) => Promise<unknown> }) {
  const [value, setValue] = useState("");
  const action = useAction();
  const parsed = projectFromInput(value);

  const submit = async () => {
    if (!parsed) return;
    if (parsed.remoteUrl) {
      openCommandPalette({ open: "add-project", cloneUrl: parsed.remoteUrl });
      return;
    }
    if (await action.run(() => onAdd(parsed))) setValue("");
  };

  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <Field
        label="Folder path or clone URL"
        hint={
          parsed?.remoteUrl
            ? "Choose the environment and destination in the clone dialog."
            : parsed
              ? `Add the folder as "${parsed.name}"`
              : "For example ~/Developer/my-site or https://example.com/me/my-site.git"
        }
      >
        {(id) => (
          <div className="flex gap-2">
            <TextInput
              id={id}
              value={value}
              placeholder="~/Developer/my-site"
              className="font-[family-name:var(--orbit-font-mono)]"
              onChange={(event) => setValue(event.target.value)}
            />
            <Button size="orbit" type="submit" variant="default" disabled={!parsed || action.busy}>
              {parsed?.remoteUrl ? "Clone" : "Add"}
            </Button>
          </div>
        )}
      </Field>
      <ErrorLine>{action.error}</ErrorLine>
    </form>
  );
}
