import { cn } from "~/lib/utils";

function Skeleton({ className, shape = "block", ...props }: React.ComponentProps<"div"> & { shape?: "block" | "card" | "pill" }) {
  return (
    <div
      className={cn(
        "motion-safe:animate-skeleton rounded-sm [--skeleton-highlight:--alpha(var(--color-white)/64%)] [background:linear-gradient(120deg,transparent_40%,var(--skeleton-highlight),transparent_60%)_var(--color-muted)_0_0/200%_100%_fixed] dark:[--skeleton-highlight:--alpha(var(--color-white)/4%)]",
        shape === "card" && "rounded-lg",
        shape === "pill" && "rounded-full",
        className,
      )}
      data-slot="skeleton"
      {...props}
    />
  );
}

export { Skeleton };
