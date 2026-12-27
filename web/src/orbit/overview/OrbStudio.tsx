import { useState, useRef, useEffect } from "react";
import { Button } from "../../components/ui/button";
import { UltraOrbView } from "../knowledge/UltraOrbView";
import { type GraphModel, type GraphKind } from "../knowledge/brainModel";
import { compatible, orbEdits, quietOrbShader, originalOrbShader } from "../knowledge/orbShader";
import { useVoiceActions } from "../voice/voiceActions";

const nodes = Array.from({ length: 18 }, (_, i) => ({
  id: String(i),
  title: "Sample " + (i + 1),
  kind: i % 3 === 0 ? ("fact" as const) : ("note" as const),
  body: "",
  updatedAt: null,
}));
const model: GraphModel = {
  nodes,
  byId: new Map(nodes.map((n) => [n.id, n])),
  edges: nodes
    .slice(1)
    .map((n, i) => ({ from: String(Math.floor(i / 2)), to: n.id, resolved: true })),
};
const hidden = new Set<GraphKind>();
const changes = orbEdits.map(([a, b]) => a + " → " + b).join("\n");
const goal = "Calmer Memory orb. Halve pigment motion, soften highlights and shift pink to violet.";
type Stage = "Proposal" | "Building" | "Paused" | "Comparing" | "Unavailable";
export function OrbStudio({ requested }: { requested: boolean }) {
  const [stage, setStage] = useState<Stage>("Proposal");
  const [selected, select] = useState<string | null>(null);
  const [revision, setRevision] = useState("");
  const [elapsed, time] = useState<number | null>(null);
  const start = useRef(0);
  const frames = useRef(new Set<string>());
  const panel = useRef<HTMLDetailsElement>(null);
  const details = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (requested && panel.current) {
      panel.current.open = true;
      panel.current.scrollIntoView({ block: "nearest" });
    }
  }, [requested]);
  useEffect(() => {
    if (stage !== "Building") return;
    let alive = true;
    const timer = setTimeout(() => setStage("Unavailable"), 15000);
    void Promise.all(
      [originalOrbShader, quietOrbShader].map(async (shader) => {
        const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(shader));
        return Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, "0")).join("");
      }),
    )
      .then((ids) => {
        if (alive) setRevision(ids.join(" → "));
      })
      .catch(() => {
        if (alive) setStage("Unavailable");
      });
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [stage]);
  useEffect(() => {
    if (revision && elapsed !== null && stage === "Building") setStage("Comparing");
  }, [elapsed, revision, stage]);
  function build() {
    if (!compatible) return "Source changed. Preview unavailable.";
    if (panel.current) panel.current.open = true;
    frames.current.clear();
    setRevision("");
    time(null);
    start.current = performance.now();
    setStage("Building");
    return "Building two local shaders against the same sample graph.";
  }
  function exportProposal() {
    if (stage !== "Comparing" || !revision) return "Finish the comparison first.";
    const url = URL.createObjectURL(
      new Blob([JSON.stringify({ recipe: "memory.quiet.v1", revision })], {
        type: "application/json",
      }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = "orbit-preview.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    return "Export requested. Only recipe and shader hashes are included.";
  }
  function pause() {
    setStage("Paused");
    return "Rendering paused. Resume recompiles the sample.";
  }
  function discard() {
    setStage("Proposal");
    select(null);
    setRevision("");
    time(null);
    return "Preview discarded. Memory unchanged.";
  }
  const live = stage === "Comparing" || stage === "Building";
  const status =
    stage === "Unavailable"
      ? "Preview unavailable. Check WebGL and secure context."
      : stage + (elapsed === null ? "" : " · Both first frames in " + elapsed + " ms");
  useVoiceActions([
    { phrases: ["export preview request"], run: exportProposal },
    {
      phrases: ["review orb proposal"],
      run: () => {
        if (panel.current) panel.current.open = true;
        return goal;
      },
    },
    { phrases: ["which stage is running", "read orb preview"], run: () => status },
    {
      phrases: ["show what changed"],
      run: () => {
        if (panel.current) panel.current.open = true;
        if (details.current) details.current.open = true;
        return goal + " Only the Memory fragment shader changes.";
      },
    },
    ...(live
      ? [{ phrases: ["pause orb preview", "pause after this step"], run: pause }]
      : [{ phrases: ["build orb preview", "resume orb preview"], run: build }]),
    { phrases: ["cancel this preview", "discard orb preview"], run: discard },
    {
      phrases: ["activate orb preview"],
      run: () => "Preview only. Use the independent Mac installer to review a compatible signed build and its rollback copy.",
    },
    ...(stage === "Comparing"
      ? nodes.map((n, i) => ({
          phrases: ["select sample " + (i + 1)],
          run: () => {
            select(n.id);
            return n.title + " selected in both views.";
          },
        }))
      : []),
  ]);
  return (
    <details
      ref={panel}
      open={requested || live || stage === "Paused" || stage === "Unavailable"}
      onToggle={(e) => {
        if (!e.currentTarget.open && live) pause();
      }}
      className="rounded-(--surface-radius) border bg-card p-3 text-xs"
    >
      <summary className="cursor-pointer font-semibold">Improve Memory · Shader preview</summary>
      <div className="mt-3 space-y-3">
        <p>{goal} Compare node selection and readability while rotating each orb.</p>
        <p className="text-muted-foreground">
          Two local WebGL canvases · 18 sample nodes · 15 second startup limit · No memory access,
          new dependencies or installation. GPU cost unknown.
        </p>
        <details ref={details}>
          <summary>Changes · knowledge/orbShader.ts</summary>
          <pre className="whitespace-pre-wrap">{changes}</pre>
          <p className="break-all">Source hashes · {revision || "Pending"}</p>
        </details>
        <p role="status">{status}</p>
        <div className="flex flex-wrap gap-2">
          {live ? (
            <Button size="xs" variant="outline" onClick={pause}>
              Pause orb preview
            </Button>
          ) : (
            <Button size="xs" disabled={!compatible} onClick={build}>
              {stage === "Paused" ? "Resume orb preview" : "Build orb preview"}
            </Button>
          )}
          {stage === "Comparing" && (
            <Button size="xs" variant="outline" onClick={exportProposal}>
              Export preview request
            </Button>
          )}
          {stage !== "Proposal" && (
            <Button size="xs" variant="ghost" onClick={discard}>
              Discard orb preview
            </Button>
          )}
        </div>
        {live && (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {(["original", "quiet"] as const).map((variant) => (
              <div className="min-w-0 [&>div]:h-60" key={variant}>
                <h4>{variant === "original" ? "Current" : "Proposed"}</h4>
                <UltraOrbView
                  studioVariant={variant}
                  model={model}
                  selectedId={selected}
                  onSelect={select}
                  hiddenKinds={hidden}
                  focus={null}
                  onUnavailable={() => setStage("Unavailable")}
                  onFirstFrame={() => {
                    frames.current.add(variant);
                    if (frames.current.size === 2)
                      time(Math.round(performance.now() - start.current));
                  }}
                />
              </div>
            ))}
          </div>
        )}
        {selected && <p>{model.byId.get(selected)?.title} selected in both views</p>}
        <p>
          Preview only · Installation and rollback require the independent Mac launcher.
        </p>
      </div>
    </details>
  );
}
