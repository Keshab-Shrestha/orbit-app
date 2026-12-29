import { sourceChunks } from "../knowledge/importChunks";
import {Inspect} from "../ui/ReviewPanel";
import {trackImport} from "../setup/operations";
import {VoiceConfirmation} from "../voice/confirmation";
import {useDiscovery} from "../../components/onboarding/macDiscovery";
import {Link as SetupLink} from "@tanstack/react-router";
import { memoryClusters } from "../knowledge/memoryClusters";
import { ProjectMemories } from "../knowledge/ProjectMemories";
import { neighborhood, memoryLayers, type MemoryLayer } from "../knowledge/graphLens";
import { Journal } from "../knowledge/Journal";
import { ChatRecallControl } from "../knowledge/ChatRecall";
import { useLocalLinks } from "../knowledge/useLocalLinks";
import { FolderImport } from "../knowledge/FolderImport";
import { macDesktop } from "../../lib/macDefaults";
import { ResearchControl } from "../knowledge/ChatResearch";
import { Orbit, Network, Square, BookOpen, FolderOpen, SlidersHorizontal, Cpu, FileUp, Plus, Search, Sparkles, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { useOrbitApi, useOrbitQuery, type RagResponse } from "../api";
import { useVoiceActions } from "../voice/voiceActions";
import type { MemoryTab } from "../knowledge/MemoryTabs";
import { MEMORY_PAGE_DESCRIPTION, MEMORY_PAGE_TITLE } from "../knowledge/memoryModel";
import {
  memoryConflicts,
  kindCounts,
  KIND_LABEL,
  searchNodes,
  snippetOf,
  type GraphKind,
} from "../knowledge/brainModel";
import { prepareGraph } from "../knowledge/prepareGraph";
import { graphSummary } from "../knowledge/graphSummary";
import { Field, FilterChip, TextArea, TextInput } from "../knowledge/controls";
import { Button } from "../../components/ui/button";
import { Dialog } from "../knowledge/Dialog";
import { UltraOrbView } from "../knowledge/UltraOrbView";
import { MemoryFolders, NoteStepper } from "../knowledge/MemoryFolders";
import { MemoryMap } from "../knowledge/MemoryMap";
import { MemoryOrb } from "../knowledge/MemoryOrb";
import { MemoryWeb } from "../knowledge/MemoryWeb";
import { useMemoryScope } from "../knowledge/useMemoryScope";
import { MemoryRailList, useMemoryBrowser } from "../knowledge/MemoryRailList";
import { CloudEmbeddingsToggle } from "../knowledge/CloudEmbeddingsToggle";
import { askRagQuestion, embedTexts, extractStudyFileContent } from "../knowledge/ragClient";
import { NotePanel } from "../knowledge/NotePanel";
import { ScreenMemoryList } from "../knowledge/ScreenMemoryList";
import { SourcesList } from "../knowledge/SourcesList";
import { useToast } from "../knowledge/Toast";
import { useRun } from "../knowledge/useRun";
import { OrbitPage, EmptyState, Section, LoadState } from "../ui";

const KINDS: ReadonlyArray<GraphKind> = ["note", "fact", "source", "ghost"];

/** The last part of the folder path of a source, for a short label. */
const folderName = (
  sources: ReadonlyArray<{ readonly id: string; readonly path: string }>,
  id: string | undefined,
): string =>
  sources
    .find((source) => source.id === id)
    ?.path.split("/")
    .filter(Boolean)
    .pop() ?? "source";

// Embeds up to 20 unembedded memory nodes and returns the message to show.
// Outside the component so its early returns need no try/finally there (React Compiler).
async function embedPendingNodes(
  api: ReturnType<typeof useOrbitApi>,
  cloudEmbeddings: boolean,
): Promise<string> {
  const pending = await api.brain.ragUnembedded(20);
  if (pending.length === 0) return "All memory nodes are already embedded.";
  if (!cloudEmbeddings) {
    return "Cloud embeddings are off, so nothing was sent. Turn on “Use cloud embeddings” to embed. Local search stays on.";
  }
  const res = await embedTexts(
    pending.map((p) => p.text),
    { cloud: cloudEmbeddings },
  );
  if (!res.available || res.vectors.length === 0) {
    return "No OpenRouter/OpenAI key configured for neural embeddings. Add one in Settings, Providers. Local 256-D hybrid RAG remains active.";
  }
  const items = pending.flatMap((node, idx) => {
    const vec = res.vectors[idx];
    return vec && vec.length > 0
      ? [{ nodeId: node.nodeId, model: res.model, vector: vec, tokenCount: node.tokenEstimate }]
      : [];
  });
  const out = await api.brain.ragEmbed(items);
  return `Embedded ${out.saved} nodes (${res.totalTokens || "~"} tokens) via ${res.model}.`;
}

const NO_KINDS: ReadonlySet<GraphKind> = new Set();
const NO_HITS: RagResponse["items"] = [];

export function MemoryGraphTab({
  facts,
  target,
  tab,
  onTab,
}: {
  readonly facts: React.ReactNode;
  readonly target?:string|undefined;
  readonly tab: MemoryTab;
  readonly onTab: (tab: MemoryTab) => void;
}) {
  const api = useOrbitApi();
  const load = useCallback(async (client: typeof api) => {
    const graph = await client.brain.graph();
    return { ...graph, model: await prepareGraph(graph, macDesktop) };
  }, []);
  const query = useOrbitQuery(["brain"], load);

  const { toast, show } = useToast();
  const { busy, run } = useRun(
    useCallback((text: string) => show({ text, tone: "error" }), [show]),
  );
  const [now] = useState(() => new Date());
  const [selectedId, setSelectedId] = useState<string | null>(()=>
    macDesktop && window.location.hash.startsWith("#note-") ? window.location.hash.slice(6).split("~")[0] ?? null : null);
  const [tools, setTools] = useState<"search" | "filters" | "sources" | null>(null);
  const [focus, setFocus] = useState<{ id: string; tick: number } | null>(null);
  useEffect(()=>{
    if(macDesktop && target?.startsWith("note-")){
      const id=target.slice(5).split("~")[0];
      if(id){setSelectedId(id);setFocus(current=>({id,tick:(current?.tick??0)+1}));setTools(null)}
    }
  },[target]);
  const [hidden, setHidden] = useState<ReadonlySet<GraphKind>>(new Set());
  const panel = tab === "facts" ? "facts" : tools;
  const needScreen = !macDesktop || panel==="sources";
  const loadScreen = useCallback(
    (client: typeof api) =>
      needScreen && client.brain.screenMemory ? client.brain.screenMemory() : Promise.resolve([]),
    [needScreen],
  );
  const screenQuery = useOrbitQuery(needScreen?["brain"]:[],loadScreen);
  const panelRef = useRef<HTMLDivElement>(null);
  function showPanel(next: "search" | "filters" | "facts" | "sources" | null) {
    setTools(next === "facts" ? null : next);
    const target = next === "facts" ? "facts" : "brain";
    if (tab !== target) onTab(target);
  }
  useEffect(() => {
    if (!macDesktop || !panel) return;
    const el = panelRef.current;
    el?.scrollTo(0,0);
    if (panel === "search") el?.querySelector<HTMLInputElement>('input[type="search"]')?.focus();
    else el?.focus();
  }, [panel, query.status]);
  const [search, updateSearch] = useState("");
  const [highlight, setHighlight] = useState(0);
  const setSearch = (value: string) => {
    updateSearch(value);
    setHighlight(0);
  };
  const [selectedSourceId, setSelectedSourceId] = useState<string>("all");
  const {data:mac,preference}=useDiscovery();
  const localModels=mac?.ollama?.models.filter(m=>m.chat)??[];
  const [choice,setChoice]=useState("");
  const selectedAnswerModel=choice||preference;
  const aiProvider=macDesktop?(
    choice.startsWith("cloud-")?choice:
    localModels.some(m=>m.name===selectedAnswerModel)?selectedAnswerModel:""
  ):"auto";
  const cloud=macDesktop&&["cloud-openai","cloud-openrouter"].includes(aiProvider);
  const [decision]=useState(()=>new VoiceConfirmation());
  const [preview,setPreview]=useState(false);
  const pending=useRef<AbortController|null>(null);
  const [ragResult, setRagResult] = useState<RagResponse | null>(null);
  const [ragBusy, setRagBusy] = useState(false);
  const [qaAnswer, setQaAnswer] = useState<{ text: string; meta: string; error?: string } | null>(
    null,
  );
  const [qaBusy, setQaBusy] = useState(false);
  const [embedBusy, setEmbedBusy] = useState(false);
  const cloudEmbeddings = useClientSettings((settings) => !macDesktop && settings.cloudEmbeddings);
  const currentImport=useRef<ReturnType<typeof trackImport> | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    const q = search.trim();
    setRagResult(null);
    if(macDesktop){setQaAnswer(null);setPreview(false);}
    if (q.length < 2) {
      setRagResult(null);
      setQaAnswer(null);
      setRagBusy(false);
      return;
    }
    let cancelled = false;
    setRagBusy(true);
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const embed = await embedTexts([q], { cloud: cloudEmbeddings });
          const queryEmbedding =
            embed.available && embed.vectors[0]?.length ? embed.vectors[0] : undefined;
          const res = await api.brain.rag({
            query: q,
            limit: 8,
            includeNeighbors: true,
            ...(selectedSourceId !== "all" ? { sourceIds: [selectedSourceId] } : {}),
            ...(queryEmbedding ? { queryEmbedding } : {}),
          });
          if (!cancelled) {
            setRagResult(res);
            setRagBusy(false);
          }
        } catch {
          if (!cancelled) {
            setRagBusy(false);
          }
        }
      })();
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [api, cloudEmbeddings, search, selectedSourceId]);
  const [newTitle, setNewTitle] = useState("");
  const [newBody, setNewBody] = useState("");

  const baseModel = query.data?.model ?? null;
  const {model,status:matching,retry} = useLocalLinks(baseModel);
  const conflicts = useMemo(()=>macDesktop && baseModel ? memoryConflicts(baseModel.nodes) : [],[baseModel]);
  const [conflictIndex,setConflictIndex]=useState(0);
  const conflictPage=Math.min(conflictIndex, Math.max(0,conflicts.length-1));
  const conflict=conflicts[conflictPage];
  const [layer,setLayer]=useState<MemoryLayer|"all">("all");
  const [depth,setDepth]=useState(0);
  const [from,setFrom]=useState("");
  const [to,setTo]=useState("");
  const [orb, setOrb] = useState(() => localStorage.getItem("orbit.memory.view") === "orb");
  function chooseView(active: boolean) {
    setOrb(active);
    localStorage.setItem("orbit.memory.view", active ? "orb" : "map");
  }
  const [list,setList]=useState(false);
  const [cluster,setCluster]=useState("");
  const [limit,setLimit]=useState(100);
  const [asOf,setAsOf]=useState(()=>Date.now());
  const {clusters,older}=useMemo(()=>memoryClusters(macDesktop?model:null,asOf),[model,asOf]);
  const active=cluster==="older"?older:clusters.find(c=>c.key===cluster)?.members;
  const filtered=useMemo(()=>{
    if(!macDesktop || !model)return null;
    const ids=neighborhood(model,selectedId,depth,from,to,layer);
    if(active)for(const node of model.nodes)if(!active.has(node.id))ids?.add(node.id);
    return ids;
  },[model,selectedId,depth,from,to,layer,active]);
  const [railTerm, setRailTerm] = useState("");
  const browser = useMemoryBrowser(model,hidden,filtered,macDesktop ? search : railTerm);
  const scope = useMemoryScope({model,hiddenKinds:hidden,filtered,selectedId,ragHits:ragResult?.items ?? NO_HITS});
  const resetLens=()=>{setCluster("");setLimit(100);setLayer("all");setDepth(0);setHidden(new Set());setFrom("");setTo("");setList(false);return "Full graph restored."};
  const detail = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (selectedId) {
      detail.current?.scrollTo({ top: 0 });

    }
  }, [selectedId]);
  const select = (id: string | null, moveView = false) => {
    if(macDesktop && panel) showPanel(null);
    if(!id)setDepth(0);
    setSelectedId(id);
    if (id && moveView) setFocus((current) => ({ id, tick: (current?.tick ?? 0) + 1 }));
    const kind = id ? model?.byId.get(id)?.kind : undefined;
    if (kind && hidden.has(kind)) setHidden(new Set([...hidden].filter((item) => item !== kind)));
  };
  /** A click on a star of the map or the orb. With an open note, it goes back to the whole folder. */
  const openStar = (id: string | null) => {
    if (selectedId !== null || !id) select(null);
    if (selectedId !== null || !id) scope?.open(id);
    else scope?.toggle(id);
  };
  const [images,setImages]=useState<File[]|null>(null);
  const cancelImages=()=>{setImages(null);if(fileInputRef.current)fileInputRef.current.value=""};
  const handleImportFiles = async (files: FileList | File[] | null,vision?:"openrouter"|"openai") => {
    if(macDesktop&&!vision&&files&&Array.from(files).some(f=>/\.(png|jpg|jpeg|webp)$/i.test(f.name))){
      setImages(Array.from(files));return;
    }
    setImages(null);
    if (!files || files.length === 0 || currentImport.current) return;
    const job = macDesktop ? trackImport("Import files", files.length, vision ? "Vision · "+vision : cloudEmbeddings ? "Cloud embeddings" : "Local · this Mac") : null;
    currentImport.current = job;
    setImportBusy(true);
    let imported = 0, failed = 0, unindexed = 0;
    for (const [index,file] of Array.from(files).entries()) {
      if (job?.stopping) break;
      job?.progress(index+1);
      try {
        const extracted = await extractStudyFileContent(file,macDesktop,vision);
        const chunks = extracted.body.length > 40000 || extracted.title.length > 180
          ? sourceChunks(file.name, extracted.title, extracted.body)
          : [{ title: extracted.title, body: extracted.body, origin: file.name }];
        for (const chunk of chunks) {
          if (job?.stopping) break;
          const saved = await api.brain.saveNote(chunk);
          imported++;
          if (job?.stopping) break;
          try {
            const emb = await embedTexts([`${chunk.title}\n${chunk.body.slice(0, 3200)}`], {cloud: cloudEmbeddings});
            if (job?.stopping) break;
            if (emb.available && emb.vectors[0]?.length) {
              await api.brain.ragEmbed([{nodeId: saved.id, model: emb.model, vector: emb.vectors[0], tokenCount: emb.totalTokens}]);
            } else unindexed++;
          } catch { unindexed++; }
        }
      } catch { failed++; }
    }
    const summary = job?.finish(imported,failed) ?? `${imported} notes saved. ${failed} files incomplete.`;
    show({ text: summary + (unindexed ? ` ${unindexed} saved without an index.` : ""), ...(failed ? {tone: "error" as const} : {}) });
    // No `finally` in this component: React Compiler cannot compile try/finally.
    currentImport.current=null;
    setImportBusy(false);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const handleEmbedAll = async () => {
    setEmbedBusy(true);
    try {
      show({ text: await embedPendingNodes(api, cloudEmbeddings) });
    } catch (err) {
      show({ text: err instanceof Error ? err.message : "Embedding failed.", tone: "error" });
    }
    setEmbedBusy(false);
  };

  useEffect(()=>{
   setPreview(false);setQaAnswer(null);setQaBusy(false);
   return ()=>{pending.current?.abort();pending.current=null};
  },[aiProvider,search,selectedSourceId]);
  const handleAskAi = async (approved=false) => {
    const q = search.trim();
    if (!q || !ragResult || ragResult.items.length === 0) return;
    if(!aiProvider||pending.current||ragBusy)return;
    const revision=JSON.stringify([aiProvider,q,ragResult.contextBlock]);
    if(cloud&&(!approved||!preview||!decision.consume(revision))){decision.request(revision);setPreview(true);return}
    setPreview(false);
    const controller=new AbortController();pending.current=controller;
    setQaBusy(true);
    setQaAnswer(null);
    try {
      const res = await askRagQuestion({
        question: q,
        contextBlock: ragResult.contextBlock,
        ...(macDesktop?(cloud?{provider:aiProvider.slice(6),approved:aiProvider.slice(6)}:{provider:"ollama",model:aiProvider}):{provider:choice||"auto"}),
      },controller.signal);
      if(controller.signal.aborted)return;
      if (!res.ok || !res.answer) {
        setQaAnswer({ text: "", meta: "", error: res.error ?? "AI answer failed." });
      } else {
        setQaAnswer({
          text: res.answer,
          meta: `${res.provider ?? aiProvider} · ${res.model ?? "model"}`,
        });
      }
    } catch (err) {
      if(controller.signal.aborted)return;
      setQaAnswer({
        text: "",
        meta: "",
        error: err instanceof Error ? err.message : "AI answer failed.",
      });
    }
    pending.current=null;setQaBusy(false);
  };
  const stopAnswer=()=>{pending.current?.abort();pending.current=null;setQaBusy(false);setPreview(false);return "Answer stopped."};

  function reviewName(index:number) {
    const group=conflicts[index];
    if (!group) return "No shared memory names.";
    showPanel("filters");
    setConflictIndex(index);
    return group[0]+". "+group[1].map((node,i)=>(i+1)+". "+node.kind+" "+node.title).join(". ");
  }
  function inspectOwner(id:string) {
    resetLens();
    select(id,true);
    return "Opened the original node. No changes made.";
  }
  const memory=selectedId?model?.byId.get(selectedId):undefined;
  const related=model?.edges.filter(e=>e.from===selectedId||e.to===selectedId).map(e=>({edge:e,node:model.byId.get(e.from===selectedId?e.to:e.from)}))??[];
  useVoiceActions([
    ...(macDesktop ? [
      ...(preview&&cloud?[{phrases:["confirm share once"],run:()=>{void handleAskAi(true);return "Check the sharing status."}}]:[]),
      ...(importBusy?[{phrases:["stop file import"],run:()=>currentImport.current?.stop() ?? "No active import."}]:[]),
      {phrases:["which model answered"],run:()=>qaAnswer?.meta||"No answer receipt yet."},
      {phrases:["stop answering","cancel sharing"],run:stopAnswer},
      {phrases:["show your sources"],run:()=>{showPanel("search");return "Memory sources open."}},
      {phrases:["use local ai for memory"],run:()=>{setChoice("");showPanel("search");return localModels.some(m=>m.name===preference)?preference:"Test a model in Setup and Health."}},
      {phrases:["ask memory"],run:()=>{showPanel("search");if(!aiProvider||!ragResult?.items.length)return "Select a model and find matching notes first.";void handleAskAi();return cloud?"Send the question and matching excerpts to "+aiProvider.slice(6)+" once? API charges may apply. Say confirm share once.":"Asking on this Mac."}},
      ...(["all",...memoryLayers] as const).map(value=>({phrases:["show "+value+" memory layer"],run:()=>{showPanel("filters");setLayer(value);return "Memory layer "+value;}})),
      {phrases:["read memory conflicts","show memory conflicts"],run:()=>reviewName(conflictPage)},
      ...(panel==="filters" && conflict ? [
        ...conflict[1].map((node,i)=>({phrases:["inspect memory owner "+(i+1)],run:()=>inspectOwner(node.id)})),
        ...(conflictPage>0?[{phrases:["previous memory conflict"],run:()=>reviewName(conflictPage-1)}]:[]),
        ...(conflictPage+1<conflicts.length?[{phrases:["next memory conflict"],run:()=>reviewName(conflictPage+1)}]:[]),
      ]:[]),
      {phrases:["show memory filters"],run:()=>{showPanel("filters");return "Graph filters"}},
      {phrases:["return to full graph"],run:resetLens},
      {phrases:["list memory nodes"],run:()=>{showPanel("filters");setList(true);return "Memory list open."}},
      {phrases:["show related notes"],run:()=>{if(!selectedId)return "Select a note first.";setDepth(1);return "Showing direct connections."}},
      {phrases:["show two hops"],run:()=>{if(!selectedId)return "Select a note first.";setDepth(2);return "Showing two hops."}},
      {phrases:["open memory sources","show source folders","show chat research"],run:openSources}] : []),
    ...(matching ? [
      {phrases:["read local matching status"],run:()=>matching},
      {phrases:["refresh memory connections"],run:()=>{retry();return "Matching locally"}}
    ]:[]),
    {phrases:["read memory overview","count my notes"],run:()=> model ? graphSummary(kindCounts(model.nodes).note,model.edges.length)+". Open Facts for kept facts and episodes." : "Graph unavailable."},
    {phrases:["read memory connections","explain this connection"],run:()=>!memory?"Select a memory first.":memory.title+". "+(related.map(({edge,node})=>(edge.similarity ? "Similar meaning to " : edge.topic ? "Shared topic "+edge.topic+" with " : edge.from===selectedId?"Links to ":"Linked from ")+node?.title+(edge.resolved?"":". Unresolved")).join(". ")||"No links.")},
    ...related.flatMap(({edge,node})=>edge.topic && node ? [node] : []).map((node,i)=>({
      phrases:["open related memory "+(i+1)],run:()=>{select(node.id,true);return node.title}
    })),
    {phrases:["read selected memory"],run:()=>memory?[memory.title,memory.path,memory.body.slice(0,2400)].filter(Boolean).join(". "):"Select a memory first."},
    ...(model?(macDesktop && panel==="search" ? browser.hits : search.trim() ? searchNodes(model.nodes,search) : model.nodes.filter(n=>!hidden.has(n.kind)&&!filtered?.has(n.id))).slice(0,8).map((n,i)=>({phrases:["focus memory "+(i+1)],run:()=>{select(n.id,true);return n.title}})):[]),
    {
      phrases: ["close node details"],
      run: () => {
        select(null);
        return "Node details closed";
      },
    },
    {
      phrases: ["show memory graph"],
      run: () => {
        showPanel(null);
        return "Memory graph";
      },
    },
    {
      phrases: ["show facts"],
      run: () => {
        showPanel("facts");
        return "Facts";
      },
    },
    {
      phrases: ["search memory"],
      prefix: "search memory",
      run: (value) => {
        if(macDesktop) showPanel("search");
        setSearch(value);
        return value ? "Searching memory for " + value : "Showing all memory";
      },
    },
  ]);
  function openSources(){
    if (macDesktop) showPanel("sources");
    return "Chat research and source folders";
  }
  const toolbar = (
    <>
      <Button size="orbit" variant="outline" aria-label={orb ? "Show map" : "Show orb"}
        title={orb ? "Show map" : "Show orb"} onClick={() => chooseView(!orb)}>
        {orb ? <Network aria-hidden/> : <Orbit aria-hidden/>}
        <span>{orb ? "Show map" : "Show orb"}</span>
      </Button>
      {macDesktop && <Button size="orbit" variant="outline" aria-label="Chats & folders" title="Chats & folders" aria-expanded={panel==="sources"} onClick={()=>showPanel(panel==="sources"?null:"sources")}><FolderOpen aria-hidden/><span>Chats & folders</span></Button>}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".pdf,.md,.markdown,.txt,.png,.jpg,.jpeg,.webp"
        className="hidden"
        onChange={(e) => void handleImportFiles(e.target.files)}
      />
      <Button
        size="orbit"
        variant="outline"
        aria-label="Import files" title="Import files" disabled={importBusy}
        onClick={() => fileInputRef.current?.click()}
      >
        <FileUp aria-hidden="true" />
        <span className="memory-import-label">{importBusy ? "Importing…" : "Import files"}</span>
      </Button>
      {macDesktop && importBusy && <Button size="orbit" variant="outline" title="Stop file import" aria-label="Stop file import" onClick={()=>currentImport.current?.stop()}><Square aria-hidden/><span>Stop file import</span></Button>}
      {(!macDesktop || cloudEmbeddings) && <Button
        size="orbit"
        variant="outline"
        disabled={embedBusy}
        onClick={() => void handleEmbedAll()}
      >
        <Cpu aria-hidden="true" />
        {embedBusy ? "Embedding…" : "Embed"}
      </Button>}
      <Button size="orbit" variant="outline" className="memory-create" aria-label="New note" title="New note" onClick={() => setCreating(true)}>
        <Plus aria-hidden="true" />
        <span>New note</span>
      </Button>
    </>
  );

  if (query.status !== "ready" || !model) {
    return (
      <OrbitPage
        title={MEMORY_PAGE_TITLE}
        description={MEMORY_PAGE_DESCRIPTION}
        toolbar={toolbar}
        pageId="memory"
        width="wide"
      >
        {query.status === "error" ? (
          <EmptyState
            title="The brain did not load"
            description={query.error.message}
            action={
              <Button size="orbit" variant="outline" onClick={query.reload}>
                Try again
              </Button>
            }
          />
        ) : (
          <LoadState>Loading notes…</LoadState>
        )}
        {facts}
      </OrbitPage>
    );
  }

  const counts = kindCounts(model.nodes);
  const selected = selectedId ? (model.byId.get(selectedId) ?? null) : null;
  const hits = macDesktop ? [] : searchNodes(model.nodes, search);
  const showHits = !!search.trim();
  const sourcesForSearch = query.data.sources;
  const memoryList = <MemoryRailList
    browser={browser} counts={counts} hidden={hidden} selectedId={selectedId}
    term={macDesktop ? search : railTerm} onSearch={macDesktop ? setSearch : setRailTerm}
    onHidden={next => { setHidden(next); setHighlight(0); }}
    onSelect={id => { select(id,true); if (macDesktop) setSearch(""); }}
    inline={macDesktop ? {
      highlight, onHighlight: setHighlight,
      fallbackId: ragResult?.items.find(item => {
        const node = model.byId.get(item.nodeId);
        return node && !hidden.has(node.kind) && !filtered?.has(node.id);
      })?.nodeId,
      folder: id => folderName(sourcesForSearch, id),
      reset: resetLens, filtered: !!filtered?.size
    } : undefined}
  />;
  const activeHit = Math.min(highlight, hits.length - 1);
  const links = model.edges.length;

  const save = async (input: { id?: string; title: string; body: string }) => {
    const saved = await run("save", () => api.brain.saveNote(input));
    if (saved) show({ text: "Saved." });
    return saved?.id;
  };
  const closeCreate = () => {
    setCreating(false);
    setNewTitle("");
    setNewBody("");
  };

  const sources = (
      <details open={macDesktop || undefined} hidden={macDesktop && panel!=="sources"} className="rounded-(--surface-radius) border bg-card p-3">
        <summary className={macDesktop ? "hidden" : "cursor-pointer font-medium"}>Sources and recall settings</summary>
        {macDesktop && <div className="divide-y divide-border rounded-(--surface-radius) border border-(--surface-border) px-3">
          <ResearchControl/>
          <ChatRecallControl/>
        </div>}
        <CloudEmbeddingsToggle />
        {macDesktop && <FolderImport />}
        <Section title="Source folders">
          <SourcesList
            sources={query.data.sources}
            now={now}
            busy={busy !== null}
            onAdd={(path, enabled) =>
              run("add-source", async () => {
                const added = await api.brain.addSource(path);
                return enabled ? api.brain.updateSource(added.id, { enabled: true }) : added;
              })
            }
            onToggle={(id, enabled) =>
              void run(`toggle:${id}`, async () => {
                await api.brain.updateSource(id, { enabled });
                show({
                  text: enabled
                    ? "Orbit is reading the folder."
                    : "Orbit stopped and removed what it learned.",
                });
              })
            }
            onSync={(id) =>
              void run(`sync:${id}`, async () => {
                const source = await api.brain.syncSource(id);
                show({
                  text:
                    source.status === "missing"
                      ? "The folder is not found."
                      : source.status === "failed"
                        ? "The sync could not run. See the folder row."
                        : source.status === "synced"
                          ? "Folder read again."
                          : "Orbit is reading the folder.",
                });
              })
            }
            onRemove={(id) => void run(`remove:${id}`, () => api.brain.removeSource(id))}
          />
        </Section>

        <Section title="Learned from screen">
          {screenQuery.error?<button className="underline" type="button" onClick={screenQuery.reload}>Screen memory unavailable · Retry</button>:!screenQuery.data?<p>Loading learned controls…</p>:<ScreenMemoryList
            entries={screenQuery.data}
            busy={busy !== null}
            onForget={(appKey) =>
              void run(`forget-screen:${appKey}`, async () => {
                await api.brain.forgetScreenMemory(appKey);
                show({ text: `Forgot learned controls for ${appKey}.` });
              })
            }
          />}
        </Section>
      </details>
  );
  /** With folders: the web of all notes, on the map or on the orb. */
  const webProps = scope && {
    model, courses: scope.courses, filtered, hiddenKinds: hidden, selectedId, onSelect: select,
    openId: scope.trail.at(-1)?.id ?? null, onOpen: openStar, ragHits: ragResult?.items ?? NO_HITS,
    grouped: scope.grouped, onGrouped: scope.setGrouped,
  };
  /** Without folders. */
  const plainProps = scope && {
    model: scope.model, colors: scope.colors, colorNames: scope.colorNames, islands: scope.islands,
    hiddenKinds: NO_KINDS, selectedId, onSelect: select, focus, ragHits: ragResult?.items ?? NO_HITS,
  };
  return (
    <OrbitPage
      title={MEMORY_PAGE_TITLE}
      description={MEMORY_PAGE_DESCRIPTION}
      fullBleed={macDesktop}
      toolbar={toolbar}
      pageId="memory"
      width="wide"
    >
      {!macDesktop && memoryList}
      {macDesktop && <div className="memory-bar" data-compact={selected || panel ? "" : undefined} role="group" aria-label="Memory tools" onKeyDown={e=>{if(e.key==="Escape") showPanel(null)}}>
        <Button size="orbit" variant="outline" className="memory-find" aria-label="Search memory" title="Search memory"
          aria-expanded={panel==="search"} onClick={()=>showPanel(panel==="search"?null:"search")}>
          <Search aria-hidden/><span>Search</span>
        </Button>
        <Button size="orbit" variant="outline" aria-label="Graph filters" title="Graph filters"
          aria-expanded={panel==="filters"} onClick={()=>showPanel(panel==="filters"?null:"filters")}>
          <SlidersHorizontal aria-hidden/><span>Filters</span>
        </Button>
        <Button size="orbit" variant="outline" aria-label="Facts and episodes" title="Facts and episodes"
          aria-expanded={panel==="facts"} onClick={()=>showPanel(panel==="facts"?null:"facts")}>
          <BookOpen aria-hidden/><span>Facts</span>
        </Button>
        <span aria-hidden className="mx-2 my-1 h-px shrink-0 bg-border"/>
        {toolbar}
      </div>}
      <div ref={panelRef} data-memory-panel={panel ?? undefined} className={macDesktop ? "memory-drawer" : "contents"} hidden={macDesktop && !panel}
        tabIndex={macDesktop ? -1 : undefined}
        onKeyDown={e=>{if(macDesktop && e.key==="Escape" && !e.defaultPrevented) showPanel(null)}}>
        {macDesktop && <div className="mb-3 flex items-center justify-between font-medium">
          {panel==="sources"?"Chats & folders":panel==="facts"?"Facts and episodes":panel==="filters"?"Graph filters":"Search memory"}
          <button type="button" aria-label="Close memory tools" className="rounded-lg p-1 hover:bg-muted" onClick={()=>showPanel(null)}><X className="size-4"/></button>
        </div>}
        {macDesktop && panel==="facts" && facts}
        <div className={macDesktop ? "memory-search space-y-3" : "contents"} hidden={macDesktop && panel!=="search" && panel!=="filters"}>
      <div className="relative z-10 flex flex-col gap-2">
        {macDesktop && panel==="search" && memoryList}
        <div hidden={macDesktop && panel!=="search"} data-liquid-panel={macDesktop ? undefined : ""}
          className={macDesktop ? "memory-answer-tools" : "flex flex-wrap items-center gap-2 rounded-(--surface-radius) border p-2"}>
          {!macDesktop && <div className="relative min-w-[min(100%,240px)] flex-1">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-2.5 z-10 size-3.5 -translate-y-1/2 text-[var(--orbit-fg-3)]"
            />
            <TextInput
              type="search"
              role="combobox"
              aria-expanded={showHits}
              aria-controls={showHits ? "brain-hits" : undefined}
              aria-autocomplete="list"
              aria-activedescendant={showHits && activeHit >= 0 ? "memory-hit-" + activeHit : undefined}
              aria-label="Search memory by title or content"
              placeholder="Search node titles and contents…"
              className="pl-8"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              onKeyDown={(event) => {
                const ragFirst = ragResult?.items[0];
                if (event.nativeEvent.isComposing) return;
                if (search.trim() && hits.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
                  event.preventDefault();
                  const next = (activeHit + (event.key === "ArrowDown" ? 1 : -1) + hits.length) % hits.length;
                  setHighlight(next);
                  document.getElementById("memory-hit-" + next)?.scrollIntoView({ block: "nearest" });
                  return;
                }
                const first = hits[activeHit];
                if (event.key === "Enter" && (ragFirst || first)) {
                  select(first?.id ?? ragFirst!.nodeId, true);
                  setSearch("");
                }
                if (event.key === "Escape") {
                  setSearch("");
                  setRagResult(null);
                  setQaAnswer(null);
                }
              }}
            />
            {showHits ? (
              <ul
                id="brain-hits"
                role="listbox"
                aria-label="Matching notes"
                className="absolute top-full right-0 left-0 z-20 mt-1 max-h-[45dvh] overflow-y-auto rounded-[var(--orbit-radius-md)] border border-[var(--orbit-border-hover)] bg-[var(--orbit-float-bg)] shadow-[var(--orbit-shadow-float)] backdrop-blur-md"
              >
                {hits.length === 0 ? (
                  <li className="px-3 py-2 text-[length:var(--orbit-text-body)] text-[var(--orbit-fg-2)]">
                    No note matches.
                  </li>
                ) : (
                  hits.map((node, index) => (
                    <li key={node.id} id={"memory-hit-" + index} role="option"
                      className="aria-selected:bg-foreground/10" aria-selected={index === activeHit}>
                      <button
                        type="button"
                        onClick={() => {
                          select(node.id, true);
                          setSearch("");
                        }}
                        className="flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-left text-[length:var(--orbit-text-body)] outline-none hover:bg-[var(--orbit-surface-2)] focus-visible:bg-[var(--orbit-surface-2)]"
                      >
                        <span className="min-w-0 flex-1">
                          <span className="block truncate">{node.title}</span>
                          {node.kind === "source" ? (
                            <span className="block truncate text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-3)]">
                              {folderName(query.data.sources, node.sourceId)} /{" "}
                              {node.path ?? node.title}
                              {" · "}
                              {snippetOf(node.body, search)}
                            </span>
                          ) : null}
                        </span>
                        <span className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-3)]">
                          {KIND_LABEL[node.kind]}
                        </span>
                      </button>
                    </li>
                  ))
                )}
              </ul>
            ) : null}
          </div>}
          {query.data.sources.length > 0 ? (
            <select
              aria-label="Scope RAG to study folder"
              value={selectedSourceId}
              onChange={(e) => setSelectedSourceId(e.target.value)}
              className="h-8.5 rounded-[var(--orbit-radius-sm)] border border-[var(--orbit-border)] bg-[var(--orbit-card-bg)] px-2.5 text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg)] outline-none"
            >
              <option value="all">All memory &amp; folders</option>
              {query.data.sources
                .filter((s) => s.enabled)
                .map((s) => (
                  <option key={s.id} value={s.id}>
                    Folder: {folderName(query.data.sources, s.id)}
                  </option>
                ))}
            </select>
          ) : null}
          {macDesktop && <Sparkles className="size-4 text-muted-foreground" aria-hidden/>}
          <select
            aria-label="AI provider for Q&A"
            value={macDesktop?aiProvider:choice||"auto"}
            onChange={(e) => setChoice(e.target.value)}
            className="h-8.5 rounded-[var(--orbit-radius-sm)] border border-[var(--orbit-border)] bg-[var(--orbit-card-bg)] px-2.5 text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg)] outline-none"
          >
            {macDesktop?<><option value="" disabled>Choose AI model</option>
            {localModels.map(m=><option key={m.name} value={m.name}>Local · {m.name}</option>)}
            <option value="cloud-openai">Cloud · OpenAI</option><option value="cloud-openrouter">Cloud · OpenRouter</option></>:<>
            <option value="auto">Auto (OpenRouter / Active)</option>
            <option value="claude">Claude</option>
            <option value="codex">Codex</option>
            <option value="gemini">Gemini</option>
            <option value="openrouter">OpenRouter</option></>}
          </select>
          {macDesktop && !aiProvider ?
            <SetupLink className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground" to="/settings/about">Set up local answers</SetupLink> :
          <Button
            size="orbit"
            variant="default"
            disabled={!aiProvider || qaBusy || ragBusy || !ragResult || ragResult.items.length === 0}
            onClick={() => void handleAskAi()}
          >
            {!macDesktop && <Sparkles aria-hidden="true" />}
            {qaBusy ? "Answering…" : cloud?"Review sharing":"Ask AI"}
          </Button>}
        </div>
        {macDesktop&&ragBusy&&<span role="status">Matching local notes…</span>}
        {macDesktop&&qaBusy&&<Button onClick={stopAnswer}>Stop answering</Button>}
        {preview&&cloud&&ragResult&&<section className="grid gap-2 text-sm"><p>Send this question and these excerpts to {aiProvider.slice(6)} once? API charges may apply.</p>
        <pre className="max-h-48 overflow-auto whitespace-pre-wrap text-xs">{search.trim()}{"\n"}{ragResult.contextBlock}</pre>
        <Button onClick={()=>void handleAskAi(true)}>Share once</Button><Button variant="outline" onClick={stopAnswer}>Cancel</Button></section>}
        <div hidden={macDesktop && panel!=="filters"} role="group" aria-label="Show kinds" className="flex flex-wrap items-center gap-2">
          {KINDS.filter((kind) => counts[kind] > 0).map((kind) => (
            <FilterChip
              key={kind}
              label={
                kind === "source"
                  ? "Source files"
                  : kind === "ghost"
                    ? "Not written"
                    : `${KIND_LABEL[kind]}s`
              }
              count={counts[kind]}
              pressed={!hidden.has(kind)}
              onClick={() =>
                setHidden(
                  hidden.has(kind)
                    ? new Set([...hidden].filter((item) => item !== kind))
                    : new Set([...hidden, kind]),
                )
              }
            />
          ))}
          <span className="ml-auto flex items-center gap-3 text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-3)] tabular-nums">
            {matching && <button type="button" className="hover:underline" onClick={retry}
              disabled={matching.endsWith("…")} title="Refresh meaning links using nomic-embed-text in Ollama on this Mac">
              {matching}
            </button>}
            {macDesktop ? graphSummary(counts.note, links) : <>{query.data.nodes.length+(query.data.nodes.length===1?" note":" notes")} · {links} {links === 1 ? "link" : "links"}</>}
          </span>
        </div>
      </div>

      {macDesktop && panel==="filters" && <div className="grid gap-3 text-sm">
        <ProjectMemories/>
        <details className="min-w-0 border-b pb-2 text-xs" onToggle={event=>{if(event.currentTarget.open)setAsOf(Date.now())}}>
          <summary className="cursor-pointer font-medium">Related groups · {clusters.length} · {older.size} older</summary>
          <p className="py-2 text-muted-foreground">Built from links, shared topics and tags like #project/orbit, #agent/echo and #decision/theme. Tags never grant access.</p>
          <div className="grid max-h-48 overflow-auto">
            <button type="button" className="rounded-md p-1 text-left hover:bg-muted aria-pressed:bg-muted" aria-pressed={!active} onClick={()=>setCluster("")}>All groups</button>
            <button type="button" className="rounded-md p-1 text-left hover:bg-muted aria-pressed:bg-muted" aria-pressed={cluster==="older"} onClick={()=>setCluster(cluster==="older"?"":"older")}>Unchanged for 90 days · {older.size}</button>
            {clusters.slice(0,limit).map(group=><button type="button" key={group.key} title={group.title}
              className="flex min-w-0 gap-2 rounded-md p-1 text-left hover:bg-muted aria-pressed:bg-muted" aria-pressed={group.key===cluster}
              onClick={()=>setCluster(cluster===group.key?"":group.key)}><span className="flex-1 truncate">{group.title}</span>{group.members.size}</button>)}
            {limit<clusters.length && <button type="button" onClick={()=>setLimit(n=>n+100)}>Show more groups</button>}
          </div>
        </details>
        <div role="group" aria-label="Memory layers" className="flex flex-wrap gap-1">
          {(["all",...memoryLayers] as const).map(value=><button type="button" key={value} aria-pressed={layer===value}
            className="rounded-md px-2 py-1 capitalize hover:bg-muted aria-pressed:bg-muted" onClick={()=>setLayer(value)}>{value}</button>)}
        </div>
        <p className="text-xs text-muted-foreground">Grouped by type and title. Add #memory/project or another layer tag to a note to override. Add “Alias: RAG” on its own line to resolve links to that name.</p>
        {conflict && <section className="grid gap-1 rounded-lg border p-2 text-xs">
          <strong className="break-words">Shared name · {conflict[0]}</strong>
          {conflict[1][0]&&conflict[1][1]&&<Inspect area="brain" id={conflict[1][0].id} second={conflict[1][1].id}/>}
          <p>Inspect the originals before changing a title or alias.</p>
          <div className="grid max-h-36 overflow-auto">
            {conflict[1].map((node,i)=><button key={node.id} title={"Inspect memory owner "+(i+1)}
              className="truncate rounded-md p-1 text-left hover:bg-muted" onClick={()=>inspectOwner(node.id)}>
              {i+1}. {node.kind} · {node.title} {node.path ? "· "+node.path : ""}
            </button>)}
          </div>
          {conflicts.length>1 && <div className="flex justify-between">
            <button disabled={!conflictPage} onClick={()=>reviewName(conflictPage-1)}>Previous memory conflict</button>
            {conflictPage+1} / {conflicts.length}
            <button disabled={conflictPage+1===conflicts.length} onClick={()=>reviewName(conflictPage+1)}>Next memory conflict</button>
          </div>}
        </section>}
        <select aria-label="Connection depth" value={depth} onChange={e=>setDepth(Number(e.target.value))}>
         <option value={0}>Whole graph</option><option disabled={!selectedId} value={1}>Direct links</option><option disabled={!selectedId} value={2}>Two hops</option>
        </select>
        <div className="grid grid-cols-2 gap-2">
          <label className="grid min-w-0 gap-1">Updated from<input className="min-w-0" type="date" value={from} max={to} onChange={e=>setFrom(e.target.value)}/></label>
          <label className="grid min-w-0 gap-1">Updated through<input className="min-w-0" type="date" value={to} min={from} onChange={e=>setTo(e.target.value)}/></label>
        </div>
        <button type="button" aria-expanded={list} onClick={()=>setList(!list)}>List · {model.nodes.filter(n=>!filtered?.has(n.id)&&!hidden.has(n.kind)).length}</button>
        {(cluster||layer!=="all"||depth>0||from||to||list||hidden.size>0)&&<button onClick={resetLens}>Reset</button>}
        {list&&<div className="grid max-h-44 w-full overflow-auto rounded-lg border p-2">{model.nodes.filter(n=>!filtered?.has(n.id)&&!hidden.has(n.kind)).map(n=><button className="truncate p-1 text-left hover:bg-muted" key={n.id} onClick={()=>select(n.id,true)}>{n.title}</button>)}</div>}
      </div>}
      {(!macDesktop || panel==="search") && ragResult && search.trim().length >= 2 ? (
        <div className={macDesktop ? "memory-retrieval" : "rounded-[var(--orbit-radius-md)] border border-sky-500/35 bg-[var(--orbit-card-bg)] p-3 shadow-[var(--orbit-shadow-card)] backdrop-blur-sm"}>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[length:var(--orbit-text-caption)]">
            <span className="inline-flex items-center gap-1.5 font-medium text-[var(--orbit-fg)]">
              <Sparkles className="size-3.5 text-sky-600 dark:text-sky-400" />
              {macDesktop ? "Related passages" : "Graph-RAG retrieval"} · {ragResult.items.length} hits
              {ragBusy ? " · updating…" : ""}
            </span>
            <div className="flex items-center gap-2 text-[var(--orbit-fg-3)] tabular-nums">
              <span>
                {ragResult.stats.totalChunks} chunks
                {ragResult.stats.embeddingCount > 0
                  ? ` · ${ragResult.stats.embeddingCount} embedded (${ragResult.stats.indexedTokens} tok)`
                  : ""}
                {` · ${ragResult.stats.elapsedMs} ms`}
              </span>
              <button
                type="button"
                aria-label="Clear RAG query"
                onClick={() => {
                  setSearch("");
                  setRagResult(null);
                }}
                className="inline-flex cursor-pointer items-center rounded p-0.5 hover:text-[var(--orbit-fg)]"
              >
                <X className="size-3.5" />
              </button>
            </div>
          </div>
          {qaAnswer ? (
            <div className="mb-2.5 rounded-[var(--orbit-radius-sm)] border border-sky-400/35 bg-sky-500/10 p-2.5 text-[length:var(--orbit-text-body)]">
              {qaAnswer.error ? (
                <p className="text-[var(--orbit-warn)]">{qaAnswer.error}</p>
              ) : (
                <>
                  <p className="whitespace-pre-wrap text-[var(--orbit-fg)]">{qaAnswer.text}</p>
                  {macDesktop&&<p className="mt-2">{ragResult.items.length} supplied · {ragResult.items.filter((_,i)=>qaAnswer.text.includes("["+(i+1)+"]")).length} cited
                  {Array.from(qaAnswer.text.matchAll(/\[(\d+)\]/g)).some(m=>Number(m[1])<1||Number(m[1])>ragResult.items.length)&&" · Warning — the answer cites a missing source."}</p>}
                  <p className="mt-1 text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-3)]">
                    Answered via {qaAnswer.meta}
                  </p>
                </>
              )}
            </div>
          ) : null}
          <details open={!macDesktop || !!qaAnswer || !browser.total}>
          <summary className={macDesktop ? "cursor-pointer text-xs text-muted-foreground mb-2" : "hidden"}>View matching excerpts</summary>
          {ragResult.items.length === 0 ? (
            <p className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]">
              No matching memory chunks found for this query.
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
              {ragResult.items.slice(0, macDesktop?8:4).map((hit, idx) => (
                <button
                  key={hit.id}
                  type="button"
                  onClick={() => select(hit.nodeId, true)}
                  className="flex cursor-pointer flex-col gap-1 rounded-[var(--orbit-radius-sm)] border border-[var(--orbit-border)] bg-[var(--orbit-inset-bg)] p-2.5 text-left transition-colors hover:border-sky-400/50 hover:bg-[var(--orbit-inset-bg-hover)]"
                >
                  <div className="flex items-center justify-between gap-2 text-[length:var(--orbit-text-caption)]">
                    <span className="truncate font-semibold text-[var(--orbit-fg)]">
                      #{idx + 1} {hit.title} {macDesktop&&qaAnswer?.text.includes("["+(idx+1)+"]")?" · Cited":""}
                    </span>
                    <span className="shrink-0 rounded bg-sky-500/15 px-1.5 py-0.5 font-medium text-sky-700 tabular-nums dark:text-sky-300">
                      {Math.round(hit.score * 100)}%
                    </span>
                  </div>
                  <p className="line-clamp-2 text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]">
                    {hit.chunk}
                  </p>
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--orbit-fg-3)] tabular-nums">
                    <span>{hit.kind}</span>
                    <span>· BM25 {hit.bm25Score.toFixed(1)}</span>
                    <span>· Vec {Math.round(hit.semanticScore * 100)}%</span>
                    {hit.graphBoost > 0 ? <span>· +Graph</span> : null}
                  </div>
                </button>
              ))}
            </div>
          )}
          </details>
        </div>
      ) : null}

        </div>
        {macDesktop && sources}
      </div>
      <div
        className={
          macDesktop ? "memory-world" : selected ? "orbit-memory-selection grid min-w-0 grid-cols-1 gap-2 lg:grid-cols-[minmax(0,1fr)_320px] lg:gap-4" : "min-w-0"
        }
      >
        {scope && webProps && plainProps && <MemoryFolders model={model} scope={scope} selectedId={selectedId} onSelect={(id) => select(id, true)}>
          {scope.tree ? orb ? <MemoryOrb {...webProps} tree={scope.tree} panelOpen={macDesktop && !!panel} onUnavailable={() => chooseView(false)} />
            : <MemoryWeb {...webProps} tree={scope.tree} />
          : orb ? <UltraOrbView {...plainProps} panelOpen={macDesktop && !!panel} center={scope.center} onUnavailable={() => chooseView(false)} />
          : <MemoryMap {...plainProps} scope={scope.key} grouped={scope.grouped} onGrouped={scope.setGrouped} />}
        </MemoryFolders>}
        {selected && (
          <div
            hidden={macDesktop && !!panel}
            ref={detail}
            data-liquid-panel=""
            role="region"
            aria-label="Memory details"
            className="min-w-0 rounded-[var(--orbit-radius-md)] border border-[var(--orbit-border)] bg-[var(--orbit-card-bg)] p-4 shadow-[var(--orbit-shadow-card)] max-h-[38dvh] overflow-y-auto overscroll-contain lg:sticky lg:top-0 lg:max-h-[68dvh] lg:self-start"
          >
            <div className="mb-2 flex items-center">
              {scope?.place && (!macDesktop || !panel) && <NoteStepper place={scope.place} onSelect={(id) => select(id, true)} />}
              <button
                type="button"
                className="ml-auto block shrink-0 rounded-lg p-1 hover:bg-muted"
                aria-label="Close node details"
                onClick={() => select(null)}
              >
                <X className="size-4" />
              </button>
            </div>
{macDesktop&&selected.kind!=="ghost"&&<Inspect area="brain" id={selected.id}/>}
            <NotePanel
              key={selected.id}
              node={selected}
              model={model}
              busy={busy !== null}
              onSelect={(id) => select(id, true)}
              onSave={save}
              onDelete={(id) =>
                void run("delete", async () => {
                  await api.brain.deleteNote(id);
                  setSelectedId(null);
                  show({ text: "Note deleted. Links to it are now dashed." });
                })
              }
            />
            {related.some(({edge}) => edge.topic) && (
              <div className="mt-4 grid gap-1 border-t border-border pt-3">
                <span className="text-xs font-medium">Related notes</span>
                {related.map(({edge,node}) => edge.topic && node && (
                  <button key={node.id} className="grid min-w-0 gap-1 rounded-md px-2 py-1 text-left text-xs hover:bg-muted"
                    onClick={() => select(node.id,true)} title={node.title+" · "+edge.topic}>
                    <span className="line-clamp-2 break-words">{node.title}</span>
                    {edge.similarity !== undefined && (
                      <span className="text-teal-700 dark:text-teal-300" title="Cosine similarity from local embeddings">
                        Similar meaning · {edge.similarity.toFixed(3)}
                      </span>
                    )}
                    {edge.topic !== "Similar meaning" && (
                      <span className="truncate text-violet-700 dark:text-violet-300">Shared topic · {edge.topic}</span>
                    )}
                  </button>
                ))}
              </div>
            )}
            {macDesktop && selected.kind==="note" && <Journal key={selected.id+selected.updatedAt} node={selected} reload={query.reload}/>}
          </div>
        )}
      </div>
      {!macDesktop && <>{facts}{sources}</>}
      {images&&<Dialog open title="Share images for text extraction?" onClose={cancelImages}
       footer={<><Button variant="outline" onClick={cancelImages}>Cancel</Button>
       <Button onClick={()=>void handleImportFiles(images,"openai")}>Share with OpenAI once</Button>
       <Button onClick={()=>void handleImportFiles(images,"openrouter")}>Share with OpenRouter once</Button></>}>
       <p>The full images below will go to the selected cloud provider. API charges may apply. Text files and PDFs stay local.</p>
       <ul>{images.filter(f=>/\.(png|jpg|jpeg|webp)$/i.test(f.name)).map((f,i)=><li key={i}>{f.name}</li>)}</ul>
      </Dialog>}
      <Dialog
        open={creating}
        title="New note"
        onClose={closeCreate}
        footer={
          <>
            <Button size="orbit" variant="outline" onClick={closeCreate}>
              Cancel
            </Button>
            <Button
              size="orbit"
              variant="default"
              disabled={busy !== null || newTitle.trim() === ""}
              onClick={async () => {
                const saved = await run("create", () =>
                  api.brain.saveNote({ title: newTitle.trim(), body: newBody }),
                );
                if (!saved) return;
                closeCreate();
                select(saved.id, true);
                show({ text: model.byId.has(saved.id) ? "Merged into the original note." : "Note saved." });
              }}
            >
              Save note
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <Field label="Title">
            {(id) => (
              <TextInput
                id={id}
                value={newTitle}
                onChange={(event) => setNewTitle(event.target.value)}
                autoFocus
              />
            )}
          </Field>
          <Field label="Text" hint="Write [[Another note]] to link to it.">
            {(id) => (
              <TextArea
                id={id}
                value={newBody}
                onChange={(event) => setNewBody(event.target.value)}
              />
            )}
          </Field>
        </div>
      </Dialog>
      {toast}
    </OrbitPage>
  );
}
