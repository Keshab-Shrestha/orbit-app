import { useInbox } from "../inbox/useInbox";
import { miniOpenHref } from "./miniLogic";

export default function InboxLink() {
  const { counts, status } = useInbox();
  return status === "ready" && counts.attention > 0
    ? <a data-nav className="mt-2 text-xs underline" href={miniOpenHref("/orbit/work?tab=inbox")}>Inbox · {counts.attention} waiting</a>
    : null;
}
