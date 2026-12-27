const ITEMS = [
  { label: "Note", shape: <circle cx="6" cy="6" r="4" fill="var(--orbit-fg-2)" /> },
  { label: "Fact", shape: <polygon points="6,1 11,6 6,11 1,6" fill="var(--orbit-live)" /> },
  { label: "Source file", shape: <rect x="2" y="2" width="8" height="8" fill="var(--orbit-warn)" /> },
  {
    label: "Not written yet (dashed link)",
    shape: <circle cx="6" cy="6" r="4" fill="none" stroke="var(--orbit-fg-3)" strokeDasharray="2 1.5" />,
  },
] as const;

/** The shapes of the graph with their names. A shape and a word, never colour alone. */
export function Legend() {
  return (
    <ul aria-label="Legend" className="flex flex-wrap gap-x-4 gap-y-1 text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]">
      {ITEMS.map((item) => (
        <li key={item.label} className="flex items-center gap-1.5">
          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
            {item.shape}
          </svg>
          {item.label}
        </li>
      ))}
    </ul>
  );
}
