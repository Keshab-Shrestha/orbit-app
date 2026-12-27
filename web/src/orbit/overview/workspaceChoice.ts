// Only a mounted, readable workspace can supply the scope of a rail jump.
let current: {machine:string;path:string;id:string} | undefined;
export function registerWorkspace(machine:string,path:string,id:string) {
  const value = {machine,path,id};
  current=value;
  return ()=>{ if(current===value) current=undefined; };
}
export function activeWorkspace(){return current;}

const KEY = "orbit:workspace-project";

/** The project the Workspace page opens. Kept in session storage; any failure gives null. */
export function readWorkspaceChoice(): string | null {
  try {
    return window.sessionStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function writeWorkspaceChoice(projectId: string | null): void {
  try {
    if (projectId === null) window.sessionStorage.removeItem(KEY);
    else window.sessionStorage.setItem(KEY, projectId);
  } catch {
    // Storage can be blocked. The page then opens the first project.
  }
}
