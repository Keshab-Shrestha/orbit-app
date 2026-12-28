import type { BrainGraph } from "../api/types";
import { buildGraphModel } from "./brainModel";

self.onmessage = ({ data }: MessageEvent<BrainGraph>) => {
  const model = buildGraphModel(data, true);
  self.postMessage({ edges: model.edges, ghosts: model.nodes.slice(data.nodes.length) });
};
