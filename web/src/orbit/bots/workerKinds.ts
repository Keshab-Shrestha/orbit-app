import { craftKind, type CraftKind } from "../../sky/craftKind";
import { useOrbitQuery, type OrbitApi } from "../api";

const readKinds = async (api: OrbitApi): Promise<ReadonlyMap<string, CraftKind>> =>
  new Map((await api.agents.list()).map((agent) => [agent.id, craftKind(agent.role)]));

/** The kind of work of each worker, for its face. A worker that is not in the list gets the face for other work. */
export function useWorkerKinds(): (agent: string) => CraftKind {
  const kinds = useOrbitQuery(["agents"], readKinds).data;
  return (agent) => kinds?.get(agent) ?? "rocket";
}
