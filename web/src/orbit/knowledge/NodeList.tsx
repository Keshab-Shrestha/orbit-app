import { Chip } from "../ui";
import { KIND_LABEL, type GraphModel, type GraphNode } from "./brainModel";

/** The list view of the graph: the same nodes as text. It is the version for small screens and screen readers. */
export function NodeList({
  model,
  nodes,
  selectedId,
  onSelect,
}: {
  readonly model: GraphModel;
  readonly nodes: ReadonlyArray<GraphNode>;
  readonly selectedId: string | null;
  readonly onSelect: (id: string) => void;
}) {
  const links = new Map<string, number>();
  for (const edge of model.edges) {
    links.set(edge.from, (links.get(edge.from) ?? 0) + 1);
    links.set(edge.to, (links.get(edge.to) ?? 0) + 1);
  }
  const sorted = [...nodes].sort((a, b) => a.title.localeCompare(b.title));
  if (sorted.length === 0) {
    return <p className="text-[length:var(--orbit-text-body)] text-[var(--orbit-fg-2)]">No notes of these kinds.</p>;
  }
  return (
    <ul className="divide-y divide-[var(--orbit-border)] rounded-[var(--orbit-radius-md)] border border-[var(--orbit-border)]">
      {sorted.map((node) => (
        <li key={node.id}>
          <button
            type="button"
            aria-pressed={node.id === selectedId}
            onClick={() => onSelect(node.id)}
            className={`flex w-full cursor-pointer items-center gap-3 px-3 py-2 text-left text-[length:var(--orbit-text-body)] outline-none hover:bg-[var(--orbit-surface-2)] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--orbit-fg)] ${node.id === selectedId ? "bg-[var(--orbit-surface-2)]" : ""}`}
          >
            <span className="min-w-0 flex-1 truncate">{node.title}</span>
            <Chip>{KIND_LABEL[node.kind]}</Chip>
            <span className="w-14 shrink-0 text-right text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-3)] tabular-nums">
              {links.get(node.id) ?? 0} {links.get(node.id) === 1 ? "link" : "links"}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
