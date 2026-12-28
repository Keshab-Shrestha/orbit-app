import { LibraryItems, useLibraryRail } from "../nav/LibraryItems";
import { useVoiceActions } from "../voice/voiceActions";
import { FileText, ImageIcon, PanelsTopLeft } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { useCallback, useState } from "react";

import { useOrbitApi, useOrbitQuery, type AppProposal, type OrbitApp, type OrbitAppPage } from "../api";
import { ArtifactPanel, KIND_LABELS } from "../apps/ArtifactPanel";
import { ProposalCard } from "../apps/ProposalCard";
import { useToast } from "../knowledge/Toast";
import { useRun } from "../knowledge/useRun";
import { orbitPageMeta } from "../orbitPages";
import { Chip, EmptyState, OrbitPage, Section, LoadState } from "../ui";
import { Button } from "../../components/ui/button";

const meta = orbitPageMeta("library");
const artifactIcons = { html: PanelsTopLeft, markdown: FileText, svg: ImageIcon };
const DESCRIPTION = "Small pages that an agent builds for you. Each runs in a locked box: no network, no files, only its own notes.";

/** The Artifacts page (ADR-076, ADR-078). An agent creates and changes an artifact at once; the owner can go back to an older version. The owner approves a removal here. An artifact opens in a right panel with Preview and Code. */
export function AppsPage({ tabs,match }: {match?:string|undefined; readonly tabs?: ReactNode } = {}) {
  const rail=useLibraryRail();
  const api = useOrbitApi();
  const load = useCallback((client: typeof api) => Promise.all([client.apps.list(), client.apps.proposals.list()]), []);
  const query = useOrbitQuery(["apps"], load);
  const { toast, show } = useToast();
  const { busy, run } = useRun(useCallback((text: string) => show({ text, tone: "error" }), [show]));
  const [open, setOpen] = useState<OrbitAppPage | null>(null);

  useVoiceActions((query.data?.[0] ?? []).filter(a=>!match||a.id===match).map(app => ({
    phrases: ["open artifact " + app.name, "preview " + app.name],
    run: async () => {
      const page = await api.apps.page(app.id);
      setOpen(page);
      return app.name;
    },
  })));
  if (query.status !== "ready") {
    return (
      <OrbitPage title={meta.label} description={DESCRIPTION} pageId={meta.id} tabs={tabs}>
        {query.status === "loading" ? (
          <LoadState>Loading artifacts…</LoadState>
        ) : (
          <EmptyState
            title="Artifacts did not load"
            description={query.error.message}
            action={
              <Button size="orbit" variant="outline" onClick={query.reload}>
                Try again
              </Button>
            }
          />
        )}
      </OrbitPage>
    );
  }

  const [allApps, proposals] = query.data;const apps=allApps.filter(a=>!match||a.id===match);
  const openApp = (app: OrbitApp) => void run(`open:${app.id}`, async () => {
      setOpen(await api.apps.page(app.id));
    });
  const decide = (proposal: AppProposal, approve: boolean) =>
    run(`decide:${proposal.id}`, async () => {
      if (approve) {
        const made = await api.apps.proposals.approve(proposal.id);
        show({ text: made ? `${made.name} is ready.` : "The artifact was removed." });
      } else {
        await api.apps.proposals.reject(proposal.id);
        show({ text: "Rejected. Nothing changed." });
      }
    });

  return (
    <OrbitPage title={meta.label} description={DESCRIPTION} pageId={meta.id} tabs={tabs}>
      {rail&&<LibraryItems label="Artifacts" items={apps} active={open?.id} pick={openApp}
        disabled={busy!==null} detail={app=>"v"+app.version}
        icon={app=>{const Icon=artifactIcons[app.kind];return <Icon aria-hidden/>}}/>}
      {open ? (
        <ArtifactPanel
          key={open.id}
          inline={rail}
          app={open}
          api={api}
          onClose={() => setOpen(null)}
          onChanged={query.reload}
          onRemoved={(removed) => {
            setOpen(null);
            show({ text: `${removed.name} was removed.` });
          }}
        />
      ) : null}
      {proposals.length > 0 ? (
        <Section title={`Waiting for you (${proposals.length})`}>
          <ul className="flex flex-col gap-3">
            {proposals.map((proposal) => (
              <li key={proposal.id}>
                <ProposalCard
                  proposal={proposal}
                  busy={busy !== null}
                  loadPage={api.apps.proposals.get}
                  onApprove={(item) => void decide(item, true)}
                  onReject={(item) => void decide(item, false)}
                />
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
      {(!rail || !open) && <Section title={`Artifacts (${apps.length})`}>
        {apps.length === 0 ? (
          <EmptyState title="No artifacts yet" description="Try a weekly habit tracker with a daily checklist and a progress chart. Review the prompt before sending."
            action={
              <Button size="orbit" render={<Link to="/new" search={{prompt:"Build a weekly habit tracker artifact with a daily checklist and a progress chart."}} />}>
                Draft habit tracker
              </Button>
            }
          />
        ) : (
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,284px),1fr))] gap-4">
            {apps.map((app) => {
              const Icon = artifactIcons[app.kind];
              return (
                <li key={app.id}>
                  <article data-liquid-panel="" className="group relative flex h-full flex-col rounded-lg border border-border bg-card p-1">
                    <div className="flex min-h-36 flex-1 flex-col justify-between gap-3 orbit-artifact-preview rounded-lg p-3">
                      <Icon aria-hidden className="size-5 text-muted-foreground" />
                      <p className="break-words text-ui-sm text-muted-foreground">{app.description}</p>
                    </div>
                    <div className="mt-1 flex items-center gap-2 rounded-md px-2 py-1.5 transition-colors group-hover:bg-[var(--color-background-button-secondary-hover)]">
                      <h3 className="min-w-0 flex-1 truncate text-ui font-medium" title={app.name}>
                        <button type="button" aria-label={`Open ${app.name}`} disabled={busy !== null} onClick={() => openApp(app)}
                          className="max-w-full cursor-pointer truncate text-start outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-ring">
                          {app.name}
                        </button>
                      </h3>
                      {app.kind !== "html" && <Chip>{KIND_LABELS[app.kind]}</Chip>}
                      <Chip>{`v${app.version}`}</Chip>
                    </div>
                  </article>
                </li>
              );
            })}
          </ul>
        )}
      </Section>}
      {toast}
    </OrbitPage>
  );
}
