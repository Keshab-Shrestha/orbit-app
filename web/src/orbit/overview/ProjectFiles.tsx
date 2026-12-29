import {macDesktop} from "../../lib/macDefaults";
import {EditorTools,WorkspaceStudio} from "./WorkspaceStudio";
import {referenceProps} from "~/components/chat/orbitReferences";
import { AudioPreview } from "~/components/files/AudioPreview";
import { LoadState } from "../ui/LoadState";
import { useConfirmedAction } from "../voice/useConfirmedShortcut";
import { readEnvironmentScope } from "~/state/session";
import { useVoiceActions, useVoiceTarget } from "../voice/voiceActions";
import { useLayoutEffect,useEffect } from "react";
import {appAtomRegistry} from "~/rpc/atomRegistry";
import {executeAtomQuery} from "@orbit/client-runtime/state/runtime";
import { lazy, Suspense, useCallback, useRef, useState } from "react";
import { getFiletypeFromFileName } from "@pierre/diffs";
import { HighlightedTokens } from "~/components/chat/HighlightedTokens";
import { RenderErrorBoundary } from "~/components/RenderErrorBoundary";
import { useTheme } from "~/hooks/useTheme";
import { AuthFilesystemWriteScope, type EnvironmentId } from "@orbit/contracts";
import { useEnvironmentScope } from "~/state/session";
import { useAssetUrlState } from "~/assets/assetUrls";
import { PreviewImage } from "~/components/files/PreviewImage";
import {
  getProjectFileQueryAtom,
  useProjectFileQuery,
  setProjectFileQueryData,
} from "~/components/files/projectFilesQueryState";
import {
  protectDraft,
  changeFileSaveSession,
  useFileSaveSession,
  type FileSaveTarget,
} from "~/components/files/fileSaveSessions";
import type { Project } from "../api";
import type { Desk } from "../../sky/WorkspaceDesk";

import { ReadingTools } from "~/components/files/ReadingTools";
import { OfficeFilePreview } from "~/components/files/OfficeFilePreview";
const Markdown = lazy(() => import("react-markdown"));
const openFiles = new Map<string, { tabs: string[]; path: string | null }>();
const PdfViewer = lazy(() => import("~/components/files/PdfViewer"));
const FileBrowserPanel = lazy(() => import("~/components/files/FileBrowserPanel"));

function Media({ target, pdf }: { target: FileSaveTarget; pdf: boolean }) {
  const { cwd, environmentId, relativePath } = target;
  const asset = useAssetUrlState(environmentId, {
    _tag: "draft-workspace-file",
    cwd,
    path: cwd.replace(/[\\/]$/, "") + "/" + relativePath,
  });
  if (asset._tag === "Failure")
    return <p role="alert">Could not open this file. Check folder permissions.</p>;
  if (asset._tag !== "Success") return <LoadState>Loading preview…</LoadState>;
  if (/\.(mp3|m4a|ogg|wav|flac)$/i.test(relativePath))
    return <AudioPreview src={asset.url} name={relativePath} />;
  if (/\.(mp4|mov|webm)$/i.test(relativePath))
    return <video className="m-auto max-h-full max-w-full" controls playsInline src={asset.url} />;
  if (/\.epub$/i.test(relativePath)) return <OfficeFilePreview src={asset.url} name={relativePath} kind="epub" />;
  return pdf ? (
    <PdfViewer src={asset.url} title={relativePath} positionKey={JSON.stringify([environmentId,cwd,relativePath])} />
  ) : (
    <PreviewImage src={asset.url} name={relativePath} />
  );
}

function DraftReview({target,draft,retry}:{target:FileSaveTarget;draft:string;retry:()=>void}){
  const [slow,show]=useState(false);
  const [disk,compare]=useState<string>();
  const [error,report]=useState(false);
  useEffect(()=>{const id=setTimeout(()=>show(true),2500);return ()=>clearTimeout(id);},[]);
  if(!slow)return null;
  async function check(){
    const atom=getProjectFileQueryAtom(target.environmentId,target.cwd,target.relativePath);
    appAtomRegistry.refresh(atom);
    const result=await executeAtomQuery(appAtomRegistry,atom,{reportDefect:false,reportFailure:false});
    if(result._tag!=="Success"||result.value.truncated||result.value.exists===false){report(true);compare(undefined);return;}
    report(false);compare(result.value.contents);
  }
  return <section className="border-b p-2 text-xs">
    Save unconfirmed. Your draft is retained. Check for an active writer or newer changes.{" "}
    <button className="underline" onClick={()=>void check()}>Compare with disk</button>
    {error&&<p>Current file unavailable. Check access and retry.</p>}
    {disk!==undefined&&<>
      <div className="grid grid-cols-2 gap-2">{[disk,draft].map((s,i)=><div key={i} className="min-w-0"><strong>{i?"Draft":"Disk"}</strong><pre className="max-h-40 overflow-auto">{s}</pre></div>)}</div>
      <button className="bt-action" onClick={()=>{protectDraft(target,disk,true);compare(undefined);retry();}}>Save reviewed draft over this version</button>
    </>}
  </section>;
}
function TextFile({ target }: { target: FileSaveTarget }) {
  const { environmentId, cwd, relativePath } = target;
  const { resolvedTheme } = useTheme();
  const preview = useRef<HTMLPreElement>(null);
  const file = useProjectFileQuery(environmentId, cwd, relativePath);
  const writable = useEnvironmentScope(environmentId, AuthFilesystemWriteScope);
  const [pending, setPending] = useState(false);
  const [edited, setEdited] = useState(false);
  const onPending = useCallback((_path: string, value: boolean) => {
    if (value) setEdited(true);
    setPending(value);
  }, []);
  useFileSaveSession(target, onPending);
  const [render, setRender] = useState(false);
  const markdown = /\.(md|markdown)$/i.test(relativePath);
  const editor = useRef<HTMLTextAreaElement>(null);
  const gutter = useRef<HTMLPreElement>(null);
  const [edit, stage] = useState<{
    before: string;
    start: number;
    end: number;
    text: string;
  } | null>(null);
  const editable = !!file.data && writable && !file.data.truncated && !file.error && !render;
  const save = (contents: string) => {
    if(file.data)protectDraft(target,file.data.exists===false?null:file.data.contents);
    setProjectFileQueryData(environmentId, cwd, relativePath, contents);
    changeFileSaveSession(target, contents);
  };
  useLayoutEffect(() => {
    stage(null);
  }, [file.data?.contents, render, editable]);
  useConfirmedAction(
    "workspace.edit",
    ["apply file edit"],
    edit && editable && edit.before === file.data?.contents
      ? {
          revision: JSON.stringify([
            environmentId,
            cwd,
            relativePath,
            edit.start,
            edit.end,
            edit.text,
          ]),
          preview: "Autosave the reviewed edit to " + relativePath + "? " + edit.text,
          confirm: "file edit",
          execute: () => {
            if (
              !readEnvironmentScope(environmentId, AuthFilesystemWriteScope) ||
              !editor.current ||
              editor.current.value !== edit.before.replace(/\r\n?/g, "\n")
            )
              return "File or permission changed. Review again.";
            const text = editor.current.value;
            const changed = text.slice(0, edit.start) + edit.text + text.slice(edit.end);
            save(edit.before.includes("\r\n") ? changed.replace(/\n/g, "\r\n") : changed);
            stage(null);
            return "Edit submitted to autosave. Check file status.";
          },
        }
      : null,
  );
  useVoiceActions(
    !file.data
      ? []
      : [
          {
            phrases: ["read file status"],
            run: () =>
              relativePath +
              ". " +
              (file.error ?? (pending ? "Saving" : editable ? "Autosave on" : "Read only")),
          },
          ...(editable
            ? [
                {
                  phrases: ["stage file text"],
                  prefix: "stage file text",
                  run: (text: string) => {
                    const el = editor.current;
                    if (!el || !file.data || !text)
                      return "Select a position and dictate text first.";
                    stage({
                      before: file.data.contents,
                      start: el.selectionStart,
                      end: el.selectionEnd,
                      text,
                    });
                    return (
                      "Edit staged in " +
                      relativePath +
                      ". Replacing " +
                      (el.selectionEnd - el.selectionStart) +
                      " characters. Say apply file edit to review."
                    );
                  },
                },
              ]
            : []),
          ...(edit
            ? [
                {
                  phrases: ["discard file edit"],
                  run: () => {
                    stage(null);
                    return "Edit discarded.";
                  },
                },
              ]
            : []),
          {
            phrases: ["read selected code", "read selection"],
            run: () => {
              const el = editor.current;
              return (
                el?.value.slice(el.selectionStart, el.selectionEnd).slice(0, 3000) ||
                "Select text in the editor first."
              );
            },
          },
          {
            phrases: ["go to line"],
            prefix: "go to line",
            run: (value) => {
              const el = editor.current,
                n = Number(value);
              if (!el || !Number.isInteger(n) || n < 1) return "Choose a line in the editor.";
              const lines = el.value.split("\n");
              if (n > lines.length) return "Only " + lines.length + " lines.";
              const start = n === 1 ? 0 : lines.slice(0, n - 1).join("\n").length + 1;
              el.focus();
              el.setSelectionRange(start, start + lines[n - 1]!.length);
              el.scrollTop = (n - 1) * parseFloat(getComputedStyle(el).lineHeight);
              return "Line " + n;
            },
          },
          ...(markdown
            ? [
                {
                  phrases: ["preview markdown"],
                  run: () => {
                    setRender(true);
                    return "Markdown preview";
                  },
                },
                {
                  phrases: ["edit markdown"],
                  run: () => {
                    setRender(false);
                    return "Markdown source";
                  },
                },
              ]
            : []),
        ],
  );
  if (!file.data) return file.error ? <p role="alert">{file.error}</p> : <LoadState>Loading file…</LoadState>;
  const readOnly = !writable || file.data.truncated || !!file.error;
  const language = getFiletypeFromFileName(relativePath);
  const code = file.data.contents.replace(/\r\n?/g, "\n");
  const highlight = language !== "text" && code.length <= 150_000;
  return (
    <>
      {edit && (
        <div className="max-h-36 overflow-auto border-b p-2 text-xs" role="status">
          <strong>
            Proposed edit · line{" "}
            {edit.before.replace(/\r\n?/g, "\n").slice(0, edit.start).split("\n").length}
          </strong>
          <del className="block whitespace-pre-wrap text-destructive">
            {edit.before.replace(/\r\n?/g, "\n").slice(edit.start, edit.end)}
          </del>
          <ins className="block whitespace-pre-wrap text-primary">{edit.text}</ins>
          Say “apply file edit” to review or{" "}
          <button className="underline" onClick={() => stage(null)}>
            Discard
          </button>
        </div>
      )}
      {macDesktop&&pending&&editable&&<DraftReview key={relativePath} target={target} draft={file.data.contents} retry={()=>save(file.data!.contents)}/>}
      <div className="flex flex-wrap items-center gap-x-3 border-b px-3 py-1">
        {macDesktop&&!render?<div className="min-w-0 grow"><EditorTools path={relativePath} {...{environmentId,cwd,editor,code,editable}} save={value=>save(file.data?.contents.includes("\r\n")?value.replace(/\n/g,"\r\n"):value)}/></div>:<strong className="min-w-0 flex-1 truncate text-xs" title={relativePath}>{relativePath.split("/").join(" › ")}</strong>}
      <p className="py-1 text-xs text-muted-foreground" role="status">
        {file.error ??
          (file.data.truncated
            ? "Partial preview · Read only"
            : !writable
              ? "Read only"
              : pending
                ? "Saving…"
                : edited ? "Saved" : "Autosave on")}
      </p>
      {markdown && (
        <button
          className="self-end px-3 py-1 text-xs text-primary"
          onClick={() => setRender(!render)}
        >
          {render ? "Source" : "Preview"}
        </button>
      )}
      </div>
      {render ? (
        <ReadingTools identity={JSON.stringify([environmentId,cwd,relativePath])}><article className="p-4 text-sm [&_h1]:text-xl [&_h2]:text-lg [&_p]:my-3 [&_ul]:list-inside [&_ul]:list-disc [&_pre]:overflow-auto">
          <Markdown
            skipHtml
            components={{
              img: ({ alt }) => <span>{alt}</span>,
              a: ({ children }) => <span className="text-primary">{children}</span>,
            }}
          >
            {code}
          </Markdown>
        </article></ReadingTools>
      ) : (
        <div className="flex min-h-0 flex-1">
          {code.length <= 150000 && (
            <pre
              ref={gutter}
              aria-hidden
              className="pointer-events-none shrink-0 overflow-hidden border-r text-right text-muted-foreground select-none"
              style={{
                padding: 12,
                font: "max(13px, var(--font-size-code, 1rem))/1.6 var(--font-mono)",
              }}
            >
              {code
                .split("\n")
                .map((_, i) => i + 1)
                .join("\n")}
            </pre>
          )}
          <div className="orbit-file-editor relative min-h-0 flex-1 bg-background">
            {highlight && (
              <pre
                ref={preview}
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 overflow-hidden"
              >
                <RenderErrorBoundary fallback={code}>
                  <Suspense fallback={code}>
                    <HighlightedTokens code={code} language={language} theme={resolvedTheme} />
                  </Suspense>
                </RenderErrorBoundary>
                {"\n"}
              </pre>
            )}
            <textarea
              ref={editor}
              wrap="off"
              onScroll={(event) => {
                if (gutter.current) gutter.current.scrollTop = event.currentTarget.scrollTop;
                if (preview.current) {
                  preview.current.scrollTop = event.currentTarget.scrollTop;
                  preview.current.scrollLeft = event.currentTarget.scrollLeft;
                }
              }}
              spellCheck={false}
              aria-label={relativePath}
              readOnly={readOnly}
              className="absolute inset-0 h-full w-full resize-none overflow-auto bg-transparent"
              value={file.data.contents}
              onChange={(event) => {
                if (readOnly) return;
                const contents = event.currentTarget.value;
                save(contents);
              }}
            />
          </div>
        </div>
      )}
    </>
  );
}

export function ProjectFiles({
  project,
  environmentId,
  desk,
}: {
  project: Project;
  environmentId: EnvironmentId;
  desk?: Desk | undefined;
}) {
  const scope = JSON.stringify([environmentId, project.id, project.path]);
  const [browsing, setBrowsing] = useState(false);
  const [{ tabs, path }, update] = useState(
    () => openFiles.get(scope) ?? { tabs: [] as string[], path: null as string | null },
  );
  useLayoutEffect(() => {
    openFiles.set(scope, { tabs, path });
  }, [scope, tabs, path]);
  const open = (file: string) => {
    setBrowsing(false);
    desk?.onView("files");
    update((prev) => ({
      tabs: prev.tabs.includes(file) ? prev.tabs : [...prev.tabs, file],
      path: file,
    }));
  };
  const close = (file: string) =>
    update((prev) => {
      const tabs = prev.tabs.filter((t) => t !== file);
      return { tabs, path: prev.path === file ? (tabs.at(-1) ?? null) : prev.path };
    });
  useVoiceTarget(JSON.stringify([scope, path, tabs]));
  useVoiceActions([
    { phrases: ["read open files"], run: () => tabs.join(". ") || "No open files." },
    ...tabs.map((file, i) => ({
      phrases: ["open file tab " + (i + 1), "switch to " + file],
      run: () => {
        open(file);
        return file;
      },
    })),
    ...(path
      ? [
          {
            phrases: ["close file tab"],
            run: () => {
              close(path);
              return "Closed " + path;
            },
          },
        ]
      : []),
  ]);
  const target = path ? { environmentId, cwd: project.path, relativePath: path } : null;
  const files=(
      <Suspense fallback={<LoadState>Loading files…</LoadState>}>
        <div className={`h-[64dvh] min-w-0 flex-col overflow-hidden border-b md:flex md:border-r md:border-b-0 ${path && !browsing ? "hidden" : "flex"}`}>
          <FileBrowserPanel
            environmentId={environmentId}
            cwd={project.path}
            projectName={project.name}
            selectedPath={path}
            selectedPathRevealId={0}
            onOpenFile={open}
            workspaceMutationId={null}
          />
        </div>
      </Suspense>);
  const editor=(<div className={`h-[64dvh] min-w-0 flex-col overflow-hidden md:flex ${!path || browsing ? "hidden" : "flex"}`}>
        <button type="button" className="self-start px-3 py-2 text-sm underline md:hidden" onClick={() => setBrowsing(true)}>← Files</button>
        {tabs.length > 0 && (
          <div className={tabs.length > 1 ? "flex shrink-0 overflow-x-auto border-b" : "flex shrink-0 justify-end border-b md:justify-start"}>
            {tabs.map((file, i) => (
              <div
                key={file}
                className={
                  "flex shrink-0 items-center gap-2 border-r px-3 py-2 text-xs " +
                  (file === path ? "border-b-2 border-b-primary bg-muted" : "text-muted-foreground")
                }
              >
                <button {...referenceProps({kind:"file",environmentId,path:project.path.replace(/\/$/,"")+"/"+file})} title={file} aria-pressed={file === path} onClick={() => open(file)}>
                  {i + 1}　{file.split("/").pop()}
                </button>
                <button aria-label={"Close " + file} onClick={() => close(file)}>
                  ×
                </button>
              </div>
            ))}
          </div>
        )}
        {target ? (
          <>
            <Suspense key={target.relativePath} fallback={<p>Opening file…</p>}>
              {/\.(png|jpe?g|webp|svg|avif|gif|bmp|ico|heic|heif|tiff?|epub|pdf|mp3|wav|ogg|flac|m4a|mp4|mov|webm)$/i.test(
                target.relativePath,
              ) ? (
                <Media target={target} pdf={/\.pdf$/i.test(target.relativePath)} />
              ) : (
                <TextFile target={target} />
              )}
            </Suspense>
          </>
        ) : (
          <p className="m-auto text-muted-foreground">Select a file to open it.</p>
        )}
      </div>);
  if(macDesktop&&desk)return <WorkspaceStudio key={scope} {...{project,environmentId,path,tabs,open,files,editor,desk}} preview={file=><SecondFile key={file} target={{environmentId,cwd:project.path,relativePath:file}}/>}/>;
  return <div data-slot="project-files" className="grid grid-cols-1 overflow-hidden rounded-(--surface-radius) border md:grid-cols-[minmax(220px,26%)_minmax(0,1fr)]">{files}{editor}</div>;
}
function SecondFile({target}:{target:FileSaveTarget}){
 const {environmentId,cwd,relativePath}=target;
 const media=/\.(png|jpe?g|webp|svg|avif|gif|bmp|ico|heic|heif|tiff?|epub|pdf|mp3|wav|ogg|flac|m4a|mp4|mov|webm)$/i.test(relativePath);
 const file=useProjectFileQuery(environmentId,cwd,relativePath,!media);
 if(media)return <Suspense fallback="Opening preview…"><Media target={target} pdf={/\.pdf$/i.test(relativePath)}/></Suspense>;
 return <pre className="min-h-0 flex-1 overflow-auto p-3 text-xs">{file.error??file.data?.contents??"Loading preview…"}</pre>
}
