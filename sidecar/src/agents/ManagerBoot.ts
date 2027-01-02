import {createManagerRuntime} from "./ManagerRuntime.ts";
let runtime:ReturnType<typeof createManagerRuntime>|null=null;
export function bootManagers(dataDir:string,existingBots:{projectId:string;name:string;rules?:string}[]=[]){runtime=createManagerRuntime(dataDir);runtime.migrate(existingBots);return runtime;}
export function managers(){if(!runtime)throw new Error("Manager runtime not booted");return runtime;}
