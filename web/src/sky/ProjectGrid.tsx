import { ArrowRight, GitBranch } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { Button } from "../components/ui/button";
import type { Project } from "../orbit/api";
import { formatAgo } from "../orbit/overview/format";
import { Chip } from "../orbit/ui";
import { Craft } from "./Craft";
import { nameHue } from "./hues";

/** Each project is a card with its own base. The last card adds a project. */
export function ProjectGrid({ projects, now, onDetails, onFiles, menu, filter, children }: {
  readonly projects: ReadonlyArray<Project>;
  readonly now: Date;
  readonly onDetails: (id: string) => void;
  readonly onFiles: (id: string) => void;
  readonly menu: (project: Project) => ReactNode;
  readonly filter: ReactNode;
  /** The form that adds a project. */
  readonly children: ReactNode;
}) {
  return (
    <section aria-label="Projects" className="planets">
      <header><h2>Your projects <span>{projects.length}</span></h2>{filter}</header>
      <ul>
        {projects.map((project) => {
          const isClosed = project.missing === true || project.archived;
          return (
            <li key={project.id} className="planet-card" data-testid="project-card" style={{ "--hue": nameHue(project.name) } as CSSProperties}>
              <div className="planet-sky"><Craft kind="base" size={128} name={project.name} /></div>
              <div className="planet-menu">{menu(project)}</div>
              <h3 title={project.name}>{project.name}</h3>
              <p className="planet-path" title={project.path}>{project.path.replace(/^\/(?:Users|home)\/[^/]+/, "~")}</p>
              <dl>
                <div><dt>Branch</dt><dd>{project.missing ? <Chip>Folder missing</Chip> : project.branch ? <><GitBranch size={12} aria-hidden />{project.branch}</> : "No git"}</dd></div>
                <div><dt>Last used</dt><dd>{project.lastOpenedAt ? formatAgo(project.lastOpenedAt, now) : "Not yet"}</dd></div>
                {project.threadCount != null && <div><dt>Chats</dt><dd>{project.threadCount}</dd></div>}
                {project.agent && <div><dt>Agent</dt><dd>{project.agent}</dd></div>}
              </dl>
              <footer>
                {project.archived && <Chip>Archived</Chip>}
                <Button size="orbit" variant="outline" disabled={isClosed} onClick={() => onFiles(project.id)}>Open files<ArrowRight aria-hidden /></Button>
                <Button size="orbit" variant="ghost" aria-label={"Details of " + project.name} onClick={() => onDetails(project.id)}>Details</Button>
              </footer>
            </li>
          );
        })}
        <li className="planet-card planet-new">
          <div className="planet-sky" aria-hidden><span>+</span></div>
          <h3>{projects.length ? "Add a project" : "Add your first project"}</h3>
          <p className="planet-path">Chats can then work in its folder.</p>
          {children}
        </li>
      </ul>
    </section>
  );
}
