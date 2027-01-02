import {managers} from "./ManagerBoot.ts";
export function handleLeadChat(projectId:string){return managers().leadChat(projectId);}
export function handleSummon(projectId:string,name:string){return managers().summon(projectId,name);}
export function handleNewProjectManager(projectId:string,input:{newManagerName?:string;grownManagerId?:string}){if(input.grownManagerId)return managers().assignGrownManager(projectId,input.grownManagerId);return managers().assignNewProject(projectId,input.newManagerName||"Manager");}
export function handleAssignSpecialist(projectId:string,managerId:string){return managers().registry.assign(managerId,projectId,false);}
