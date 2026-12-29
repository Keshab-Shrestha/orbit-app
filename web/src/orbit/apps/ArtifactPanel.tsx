import { useVoiceActions } from "../voice/voiceActions";
import { useCallback, useState } from "react";

import type { OrbitApi, OrbitAppPage } from "../api";
import { Modal } from "../helpers/Modal";
import { ConfirmButton } from "../knowledge/controls";
import { useToast } from "../knowledge/Toast";
import { useRun } from "../knowledge/useRun";
import { Chip } from "../ui";
import { Button } from "../../components/ui/button";
import { Tabs } from "../../components/ui/tabs";
import { ArtifactVersions } from "./ArtifactVersions";
import { ArtifactView } from "./ArtifactView";
import { ARTIFACT_FILE, artifactFileName } from "./artifactFileName";

/** The label of a kind that is not a page. */
export const KIND_LABELS = { html: "Page", markdown: "Markdown", svg: "SVG" } as const;

export interface ArtifactPanelProps {
  readonly app: OrbitAppPage;
  readonly inline?: boolean;
  readonly api: Pick<OrbitApi, "apps">;
  readonly onClose: () => void;
  /** The owner removed the artifact from the panel. */
  readonly onRemoved: (app: OrbitAppPage) => void;
  /** The owner restored an older version, so the artifact changed. */
  readonly onChanged?: () => void;
}

/** One artifact in the right panel with Preview and Code (ADR-151). The Artifacts page and the chat card both open it. */
export function ArtifactPanel({
  app: opened,
  api,
  onClose,
  onRemoved,
  onChanged,
  inline = false,
}: ArtifactPanelProps) {
  const { show } = useToast();
  const { busy, run } = useRun(
    useCallback((text: string) => show({ text, tone: "error" }), [show]),
  );
  const [view, setView] = useState<"preview" | "code" | "versions">("preview");
  // The panel shows the current page. A restore replaces it with the new version.
  const [app, setApp] = useState(opened);

  useVoiceActions([
    {
      phrases: ["artifact status", "read artifact version"],
      run: () => app.name + ". Version " + app.version + ". " + view,
    },
    ...(["preview", "code", "versions"] as const).map((mode) => ({
      phrases: ["show artifact " + mode],
      run: () => {
        setView(mode);
        return app.name + ". " + mode;
      },
    })),
    {
      phrases: ["close artifact"],
      run: () => {
        onClose();
        return "Artifact closed.";
      },
    },
  ]);
  const copy = async (html: string) => {
    try {
      await navigator.clipboard.writeText(html);
      show({ text: "Copied" });
    } catch {
      show({ text: "Could not copy. Select the code and copy it by hand.", tone: "error" });
    }
  };
  const download = () => {
    const url = URL.createObjectURL(new Blob([app.html], { type: ARTIFACT_FILE[app.kind].mime }));
    const link = document.createElement("a");
    link.href = url;
    link.download = artifactFileName(app.name, app.kind);
    link.click();
    URL.revokeObjectURL(url);
  };

  const content = (
    <div className="flex min-w-0 flex-1 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Chip>{`Version ${app.version}`}</Chip>
        {app.kind === "html" ? null : <Chip>{KIND_LABELS[app.kind]}</Chip>}
        <Button
          size="orbit"
          variant="outline"
          className="ml-auto"
          onClick={() => void copy(app.html)}
        >
          Copy
        </Button>
        <Button size="orbit" variant="outline" onClick={download}>
          Download
        </Button>
        <ConfirmButton
          label="Remove artifact"
          confirmLabel="Remove for good"
          disabled={busy !== null}
          onConfirm={() =>
            void run(`remove:${app.id}`, async () => {
              await api.apps.remove(app.id);
              onRemoved(app);
            })
          }
        />
      </div>
      <Tabs
        label="Artifact views"
        value={view}
        onChange={setView}
        items={[
          { id: "preview", label: "Preview" },
          { id: "code", label: "Code" },
          { id: "versions", label: "Versions" },
        ]}
      />
      {view === "versions" ? (
        <ArtifactVersions
          key={app.id}
          app={app}
          api={api.apps}
          onRestored={(page) => {
            setApp(page);
            onChanged?.();
          }}
        />
      ) : view === "preview" ? (
        <ArtifactView
          app={app}
          api={api.apps}
          className="min-h-[60vh] w-full flex-1 rounded-[var(--orbit-radius-md)] border border-[var(--orbit-border)] bg-white"
        />
      ) : (
        <pre className="min-h-[60vh] flex-1 overflow-auto rounded-md border p-3 font-mono text-xs whitespace-pre">
          {app.html}
        </pre>
      )}
    </div>
  );
  if (inline)
    return (
      <section className="min-w-0 space-y-3" aria-label={app.name}>
        <div className="flex items-center justify-between gap-3">
          <h2 className="truncate text-base font-semibold" title={app.name}>
            {app.name}
          </h2>
          <Button size="orbit" variant="outline" onClick={onClose}>
            All artifacts
          </Button>
        </div>
        {content}
      </section>
    );
  return (
    <Modal title={app.name} variant="drawer" wide onClose={onClose}>
      {content}
    </Modal>
  );
}
