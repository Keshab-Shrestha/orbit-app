import type { GraphEdge, GraphNode } from "./brainModel";

const ignore = new Set(("the and for are this that these those can could with from what when why where which how into " +
  "about have your their they will would should does using use used work works get more some also like such than " +
  "explain find please show give compare help make example research chat notes note new file source document " +
  "guide introduction overview basics part first step pdf txt markdown https http www com org html").split(" "));

function terms(node: GraphNode) {
  const words = new Map<string, {label: string; title: boolean; acronym: boolean}>();
  function add(text: string, title: boolean) {
    const normalized = text.normalize("NFKC").replace(/https?:\/\/\S+/gi, " ")
      .replace(/retrieval[ -]augmented generation/gi, "RAG");
    for (const label of normalized.match(/[\p{L}][\p{L}\p{N}]{2,}/gu) ?? []) {
      const key = label.toLowerCase();
      if (ignore.has(key) || words.has(key) || key.length > 36) continue;
      words.set(key, {label: key === "rag" ? "RAG" : label, title,
        acronym: key === "rag" || /^[A-Z]{3,8}$/.test(label)});
      if (words.size >= 96) break;
    }
  }
  add(node.title, true);
  add(node.body.slice(0, 5000).replace(/^(Chat research|Source) · .*\n/, "").split("\nSearch references\n")[0]!, false);
  return words;
}

// Bounded postings keep large imported libraries from becoming an all-pairs graph.
// Suggestions are undirected and never written back into the user's notes.
export function topicLinks(nodes: readonly GraphNode[], explicit: ReadonlyMap<string, GraphEdge>) {
  const index = new Map<string, {id:string; title:boolean; acronym:boolean}[]>();
  const degree = new Map<string, number>();
  const edges: GraphEdge[] = [];
  for (const node of nodes) {
    const matches = new Map<string, {score:number; labels:string[]}>();
    for (const [key, word] of terms(node)) {
      const bucket = index.get(key) ?? [];
      for (const prior of bucket) {
        const headline = prior.title && word.title;
        const acronym = prior.acronym || word.acronym;
        if (bucket.length >= 12 && !headline && !acronym) continue;
        const match = matches.get(prior.id) ?? {score:0, labels:[]};
        const strong = (headline && key.length >= 4) || (acronym && (word.title || prior.title || key === "rag"));
        match.score += strong ? 4 : 1;
        if (strong) match.labels.unshift(word.label);
        else match.labels.push(word.label);
        matches.set(prior.id, match);
      }
      bucket.push({id:node.id, title:word.title, acronym:word.acronym});
      if (bucket.length > 12) bucket.shift();
      index.set(key, bucket);
    }
    const from = node.id;
    for (const [to, match] of [...matches].sort((a,b) => b[1].score-a[1].score)) {
      if (match.score < 2 || (degree.get(from) ?? 0) >= 4) break;
      if ((degree.get(to) ?? 0) >= 6 || explicit.has(from+">"+to) || explicit.has(to+">"+from)) continue;
      edges.push({from, to, resolved:true, topic:match.labels.slice(0,2).join(" · ")});
      for (const id of [from,to]) degree.set(id,(degree.get(id) ?? 0)+1);
    }
  }
  return edges;
}
