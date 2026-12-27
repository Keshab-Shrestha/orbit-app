import { Link } from "@tanstack/react-router";

/** Left in Settings > Providers where the usage sources were (ADR-101). */
export function UsageSettingsMoved() {
  return (
    <p className="px-3 text-sm text-muted-foreground sm:px-4">
      Usage settings moved to the{" "}
      <Link to="/usage" search={{ tab: "sources" }} className="underline underline-offset-2">
        Usage page
      </Link>
      .
    </p>
  );
}
