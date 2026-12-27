export { ErrorLine } from "../ui";
export { Field } from "../knowledge/controls";
export { SelectBox as SelectInput, TextArea, TextInput } from "../ui/fields";

/** Shimmering placeholder cards shown while a page loads. */
export function Skeleton({ lines = 3 }: { readonly lines?: number }) {
  return (
    <div aria-busy="true" aria-label="Loading" className="flex flex-col gap-3">
      {Array.from({ length: lines }, (_, index) => (
        <div
          key={index}
          className="orbit-shimmer h-14 rounded-[var(--orbit-radius-md)] border border-[var(--orbit-border-subtle)]"
        />
      ))}
    </div>
  );
}
