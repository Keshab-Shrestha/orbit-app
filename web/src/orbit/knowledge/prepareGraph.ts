import type { BrainGraph } from "../api/types";
import { buildGraphModel, type GraphModel, type GraphNode } from "./brainModel";

type Links = { edges: GraphModel["edges"]; ghosts: GraphNode[] };

export async function prepareGraph(graph: BrainGraph, inferTopics: boolean): Promise<GraphModel> {
  if (!inferTopics || graph.nodes.length < 400 || typeof Worker === "undefined")
    return buildGraphModel(graph, inferTopics);

  let worker: Worker | undefined;
  try {
    const task = new Worker(new URL("./memoryGraph.worker.ts", import.meta.url), {
      type: "module",
    });
    worker = task;
    const { edges, ghosts } = await new Promise<Links>((resolve, reject) => {
      task.onmessage = (event: MessageEvent<Links>) => resolve(event.data);
      task.onerror = task.onmessageerror = reject;
      task.postMessage(graph);
    });
    const nodes = [...graph.nodes, ...ghosts];
    return { nodes, edges, byId: new Map(nodes.map((node) => [node.id, node])) };
  } catch {
    return buildGraphModel(graph, inferTopics);
  } finally {
    worker?.terminate();
  }
}
