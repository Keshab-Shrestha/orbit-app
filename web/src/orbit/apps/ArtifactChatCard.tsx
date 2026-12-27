import type { EnvironmentId } from "@orbit/contracts";
import { PackageIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { useOrbitApi, type AppProposal, type OrbitApi, type OrbitAppPage } from "../api";
import { liveApps } from "../api/liveApps";
import { createLiveHttp } from "../api/liveHttp";
import { useEnvironment, usePrimaryEnvironmentId } from "../../state/environments";
import { usePreparedConnection } from "../../state/session";
import { Modal } from "../helpers/Modal";
import { useToast } from "../knowledge/Toast";
import { useRun } from "../knowledge/useRun";
import { Button } from "../../components/ui/button";
import { artifactStatusText, resolveArtifactState, type ArtifactCardModel, type ArtifactCardState } from "./artifactCard";
import { ArtifactPanel } from "./ArtifactPanel";
import { ProposalCard } from "./ProposalCard";

/** An artifact tool result belongs to the environment that produced the thread. */
export function ArtifactChatCard({ model, environmentId }: {
  readonly model: ArtifactCardModel;
  readonly environmentId: EnvironmentId;
}) {
  const primaryId = usePrimaryEnvironmentId();
  const local = useOrbitApi();
  const environment = useEnvironment(environmentId);
  const remote = environmentId !== primaryId;
  const connection = usePreparedConnection(remote ? environmentId : null);
  const prepared = connection._tag === "Some" ? connection.value : null;
  const origin = prepared?.httpBaseUrl;
  const token = prepared?.httpAuthorization?._tag === "Bearer" ? prepared.httpAuthorization.token : null;
  const remoteApi = useMemo(() => origin && token ? {
    apps: liveApps(createLiveHttp({
      baseUrl: origin.replace(/\/$/, ""),
      fetch: (input, init) => {
        const headers = new Headers(init?.headers);
        headers.set("Authorization", `Bearer ${token}`);
        return fetch(input, { ...init, headers, credentials: "omit", redirect: "error" });
      },
    })),
  } : null, [origin, token]);

  const api = remote ? (environment?.connection.phase === "connected" ? remoteApi : null) : local;
  if (!api) {
    return <div data-artifact-card="unknown" className="rounded-lg border border-border bg-card px-3 py-2 text-sm">
      <p className="font-medium">{model.name ?? "Artifact"}</p>
      <p className="text-xs text-muted-foreground">Artifact access unavailable on {environment?.label ?? "the source environment"}.</p>
    </div>;
  }

  return <ArtifactCard key={environmentId} model={model} api={api} subscribe={remote ? null : local.subscribe} />;
}

function ArtifactCard({ model, api, subscribe }: {
  readonly model: ArtifactCardModel;
  readonly api: Pick<OrbitApi, "apps">;
  readonly subscribe: OrbitApi["subscribe"] | null;
}) {
  const { show } = useToast();
  const { busy, run } = useRun(useCallback((text: string) => show({ text, tone: "error" }), [show]));
  const [state, setState] = useState<ArtifactCardState | null>(null);
  const [proposal, setProposal] = useState<AppProposal | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [page, setPage] = useState<OrbitAppPage | null>(null);

  const [unavailable, setUnavailable] = useState(false);
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((value) => value + 1), []);
  useEffect(() => {
    let current = true;
    void Promise.all([api.apps.proposals.list(), api.apps.list()]).then(([proposals, apps]) => {
      if (!current) return;
      setUnavailable(false);
      setState(resolveArtifactState(model, proposals, apps));
      setProposal(proposals.find((item) => item.id === model.proposalId) ?? null);
    }, () => {
      if (!current) return;
      setUnavailable(true);
      setState({ status: "unknown", appId: null });
      setProposal(null);
    });
    return () => { current = false; };
  }, [api, model, revision]);
  useEffect(() => {
    if (subscribe) return subscribe("apps", refresh);
    const onVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    const interval = window.setInterval(onVisible, 10_000);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh, subscribe]);

  const decide = (approve: boolean) =>
    run("decide", async () => {
      if (proposal === null) return;
      if (approve) await api.apps.proposals.approve(proposal.id);
      else await api.apps.proposals.reject(proposal.id);
      setReviewing(false);
      refresh();
    });

  const status = state?.status ?? "unknown";
  const title = model.name ?? proposal?.appName ?? proposal?.name ?? "Artifact";
  const appId = state?.appId ?? null;
  return (
    <div
      data-artifact-card={status}
      className="flex items-center gap-3 rounded-lg border border-border bg-card px-3 py-2 text-sm"
    >
      <PackageIcon aria-hidden className="size-4 shrink-0 text-icon-muted" />
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium">{title}</p>
        <p className="truncate text-xs text-muted-foreground">{unavailable ? "Could not load from the source environment" : state === null ? "Checking…" : artifactStatusText(state)}</p>
      </div>
      {status === "pending" && proposal !== null ? (
        <Button size="xs" variant="default" onClick={() => setReviewing(true)}>
          Review
        </Button>
      ) : null}
      {appId !== null ? (
        <Button
          size="xs"
          variant="outline"
          disabled={busy !== null}
          onClick={() => void run("open", async () => setPage(await api.apps.page(appId)))}
        >
          Open
        </Button>
      ) : null}
      {reviewing && proposal !== null ? (
        <Modal title="Review artifact" variant="drawer" wide onClose={() => setReviewing(false)}>
          <ProposalCard
            proposal={proposal}
            busy={busy !== null}
            loadPage={api.apps.proposals.get}
            onApprove={() => void decide(true)}
            onReject={() => void decide(false)}
          />
        </Modal>
      ) : null}
      {page !== null ? (
        <ArtifactPanel
          app={page}
          api={api}
          onClose={() => setPage(null)}
          onChanged={refresh}
          onRemoved={() => {
            setPage(null);
            refresh();
          }}
        />
      ) : null}
    </div>
  );
}
