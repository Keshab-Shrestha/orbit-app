import type { EnvironmentId } from "@orbit/contracts";
import { Link } from "@tanstack/react-router";
import { Columns2, FileDiff, FileText, GitBranch, Globe, MessageSquare, PanelLeft, Pin, Search, SlidersHorizontal, SquareTerminal } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { referenceProps } from "../components/chat/orbitReferences";
import type { FileChange, FileNode, Project } from "../orbit/api";
import { ball, projectHue } from "./hues";
import { MoreMenu } from "./MoreMenu";

type Projects = {
  readonly project: Project;
  readonly projects: ReadonlyArray<{ readonly id: string; readonly label: string; readonly detail: string | undefined }>;
  readonly onProject: (id: string) => void;
};

/** What the page gives to the editor. The editor owns the open files and the side panel. */
export interface Desk extends Projects {
  /** The open view: "files", or the id of one panel. */
  readonly view: string;
  readonly onView: (view: string) => void;
  /** "?" when Git gives no answer. */
  readonly changeCount: string;
  readonly changes: ReadonlyArray<FileChange>;
  readonly tree: ReadonlyArray<FileNode>;
  readonly panels: ReadonlyArray<{ readonly id: string; readonly label: string; readonly node: ReactNode }>;
  readonly tools: ReactNode;
}

type Pane = "Compare" | "Chat" | "Terminal" | "Preview";

const hueIn = ({ project, projects }: Projects) => projectHue(projects.findIndex((other) => other.id === project.id));

/** The name of the project. It opens the list of the other projects. */
export function DeskProjects(props: Projects) {
  const { project, projects, onProject } = props;
  return (
    <MoreMenu
      name={`Project: ${project.name}. Choose another project`}
      label={<><span className="sky-ball" aria-hidden style={ball(hueIn(props), 15)} /><strong>{project.name}</strong></>}
    >
      {projects.map(({ id, label, detail }, index) => (
        <button key={id} type="button" aria-current={id === project.id || undefined} onClick={() => onProject(id)}>
          <span className="sky-ball" aria-hidden style={ball(projectHue(index), 13)} />{label}<small>{detail}</small>
        </button>
      ))}
      <hr />
      <Link to="/orbit/workspace" search={{ manage: true }}>Manage projects</Link>
    </MoreMenu>
  );
}

/** The files at the top of the project, then the files one folder down. */
function filesIn(tree: ReadonlyArray<FileNode>): string[] {
  return [...tree, ...tree.flatMap((node) => node.children ?? [])].filter((node) => node.kind === "file").map((node) => node.path);
}

function FileList({ title, paths, onOpen, detail }: { title: string; paths: ReadonlyArray<string>; onOpen: (path: string) => void; detail?: (path: string) => ReactNode }) {
  return (
    <section aria-label={title}>
      <h3>{title}</h3>
      <ul>
        {paths.map((path) => (
          <li key={path}>
            <button type="button" title={path} onClick={() => onOpen(path)}>
              <FileText size={15} aria-hidden />
              <strong>{path.split("/").pop()}</strong>
              <span>{path.split("/").slice(0, -1).join(" / ")}</span>
              {detail?.(path)}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

const SHOWN = 6;

export function WorkspaceDesk({ desk, path, environmentId, pins, recent, isListOpen, onList, isSearching, onSearch, pane, onPane, onPin, isLayoutOpen, onLayout, open, style, search, sizes, activity, files, editor, side }: {
  readonly desk: Desk;
  readonly path: string | null;
  readonly environmentId: EnvironmentId;
  readonly pins: ReadonlyArray<string>;
  readonly recent: ReadonlyArray<string>;
  readonly isListOpen: boolean;
  readonly onList: () => void;
  readonly isSearching: boolean;
  readonly onSearch: () => void;
  readonly pane: Pane | null;
  readonly onPane: (pane: Pane) => void;
  readonly onPin: () => void;
  readonly isLayoutOpen: boolean;
  readonly onLayout: () => void;
  readonly open: (path: string) => void;
  readonly style: CSSProperties;
  readonly search: ReactNode;
  readonly sizes: ReactNode;
  readonly activity: ReactNode;
  readonly files: ReactNode;
  readonly editor: ReactNode;
  readonly side: ReactNode;
}) {
  const { project, view, onView, changeCount, changes } = desk;
  const isFiles = view === "files";
  const panel = desk.panels.find(({ id }) => id === view);
  const kept = [...new Set([...pins, ...recent])];
  const start = filesIn(desk.tree).toSorted((a, b) => Number(/readme/i.test(b)) - Number(/readme/i.test(a)));
  const counts = new Map(changes.map((change) => [change.path, change]));
  const showChanges = () => onView(view === "changes" ? "files" : "changes");
  const openFile = (file: string) => {
    onView("files");
    open(file);
  };
  return (
    <div className="desk" style={style}>
      <div className="desk-bar" role="group" aria-label="Workspace tools">
        <button className="bt-action" type="button" aria-label="Show file tree" title="File list" aria-pressed={isListOpen} onClick={onList}><PanelLeft size={15} aria-hidden /></button>
        <DeskProjects {...desk} />
        {project.branch && <span className="desk-branch" title="Git branch"><GitBranch size={13} aria-hidden /><span>{project.branch}</span></span>}
        {panel ? <span className="desk-path"><button type="button" onClick={() => onView("files")}>Files</button> / <b>{panel.label}</b></span> : path && (
          <button type="button" className="desk-path" title={"Drag to chat · " + path}
            {...referenceProps({ kind: "file", path: project.path.replace(/\/$/, "") + "/" + path, environmentId })}>
            {path.split("/").slice(0, -1).map((part, index) => <span key={index}>{part} / </span>)}<b>{path.split("/").pop()}</b>
          </button>
        )}
        <div className="desk-tools">
          <button type="button" className="bt-action" aria-pressed={isSearching} onClick={onSearch}><Search size={14} aria-hidden />Search</button>
          <button type="button" className="bt-action" aria-pressed={view === "changes"} aria-label={`Changes (${changeCount})`} onClick={showChanges}>
            <FileDiff size={14} aria-hidden />Changes{changeCount !== "0" && <b className="desk-count">{changeCount}</b>}
          </button>
          <button type="button" className="bt-action" aria-pressed={pane === "Terminal"} onClick={() => onPane("Terminal")}><SquareTerminal size={14} aria-hidden />Terminal</button>
          <button type="button" className="bt-action" aria-pressed={pane === "Chat"} onClick={() => onPane("Chat")}><MessageSquare size={14} aria-hidden />Chat</button>
          <MoreMenu label="More" name="More workspace tools" end>
            <button type="button" disabled={!path} onClick={onPin}><Pin size={14} aria-hidden />{path && pins.includes(path) ? "Unpin this file" : "Pin this file"}</button>
            <button type="button" aria-pressed={pane === "Compare"} onClick={() => onPane("Compare")}><Columns2 size={14} aria-hidden />Compare files</button>
            <button type="button" aria-pressed={pane === "Preview"} onClick={() => onPane("Preview")}><Globe size={14} aria-hidden />Preview</button>
            <button type="button" aria-pressed={isLayoutOpen} onClick={onLayout}><SlidersHorizontal size={14} aria-hidden />Layout</button>
            {desk.panels.filter(({ id }) => id !== "changes").map(({ id, label }) => (
              <button key={id} type="button" aria-pressed={view === id} onClick={() => onView(view === id ? "files" : id)}>{label}</button>
            ))}
            {kept.length > 0 && <>
              <hr />
              <p>Pinned and recent</p>
              <div className="desk-kept">
                {kept.map((file) => <button key={file} type="button" title={file} onClick={() => openFile(file)}>{pins.includes(file) ? <Pin size={13} aria-label="Pinned" /> : <FileText size={13} aria-hidden />}{file.split("/").pop()}</button>)}
              </div>
            </>}
            <hr />
            {desk.tools}
            <Link to="/orbit/workspace" search={{ manage: true }}>Manage projects</Link>
          </MoreMenu>
        </div>
      </div>
      {(search || sizes) && <div className="desk-float">{search}{sizes}</div>}
      <div className="desk-body" data-list={isListOpen || undefined} data-start={(isFiles && !path) || undefined}>
        <div className="desk-files" hidden={!isListOpen}>{files}</div>
        <div className="desk-main" data-side={side ? true : undefined}>
          {desk.panels.map(({ id, node }) => <div key={id} className="desk-panel" hidden={view !== id}>{node}</div>)}
          <div className="desk-edit" hidden={!isFiles}>
            {path ? editor : (
              <div className="desk-start">
                <header>
                  <span className="sky-ball" aria-hidden style={ball(hueIn(desk), 64)} />
                  <div>
                    <h2>{project.name}</h2>
                    <p>{project.branch ? `On ${project.branch}` : "No git"}{changeCount !== "?" && ` · ${changeCount === "0" ? "no" : changeCount} changed ${changeCount === "1" ? "file" : "files"}`}</p>
                  </div>
                </header>
                <div className="desk-actions">
                  <button type="button" onClick={onSearch}><Search aria-hidden /><strong>Search</strong><span>Find text in all files</span></button>
                  <button type="button" onClick={showChanges}><FileDiff aria-hidden /><strong>Review changes</strong><span>{changeCount === "0" ? "Nothing changed" : changeCount === "?" ? "Git gives no answer" : `${changeCount} to read`}</span></button>
                  <button type="button" onClick={() => onPane("Chat")}><MessageSquare aria-hidden /><strong>Chat</strong><span>Work on this project</span></button>
                  <button type="button" onClick={() => onPane("Terminal")}><SquareTerminal aria-hidden /><strong>Terminal</strong><span>Run a command here</span></button>
                </div>
                <div className="desk-lists">
                  {changes.length > 0 && (
                    <FileList title="Changed files" paths={changes.slice(0, SHOWN).map((change) => change.path)}
                      onOpen={(file) => (counts.get(file)?.status === "deleted" ? onView("changes") : openFile(file))}
                      detail={(file) => <small><ins>+{counts.get(file)?.additions}</ins> <del>-{counts.get(file)?.deletions}</del></small>} />
                  )}
                  {kept.length > 0
                    ? <FileList title="Pinned and recent" paths={kept.slice(0, SHOWN)} onOpen={openFile} detail={(file) => pins.includes(file) && <Pin size={13} aria-label="Pinned" />} />
                    : start.length > 0 && <FileList title="Start here" paths={start.slice(0, SHOWN)} onOpen={openFile} />}
                </div>
              </div>
            )}
          </div>
          {side}
        </div>
      </div>
      <div className="desk-foot">{activity}</div>
    </div>
  );
}
