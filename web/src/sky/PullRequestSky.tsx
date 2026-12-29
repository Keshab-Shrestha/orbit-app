import { useRef, type ReactNode } from "react";
import { useSkyAnchor } from "./skyPlace";
import "./activity.css";

/** An empty list: the planet comes to the middle of the page and the words stand below it. */
export function PullRequestSky({ children }: { readonly children: ReactNode }) {
  const stage = useRef<HTMLDivElement>(null);
  useSkyAnchor(stage, 118);
  return <div className="pr-sky"><div ref={stage} aria-hidden />{children}</div>;
}
