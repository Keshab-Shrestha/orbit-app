import {macDesktop} from "../../lib/macDefaults";
import { useStatusLabel } from "../voice/visibleStatus";
import { useSyncExternalStore, useRef } from "react";
import {
  readRequests,
  subscribeRequests,
  clearRequests,
  describeRequests,
} from "../api/requestActivity";
import { useVoiceActions } from "../voice/voiceActions";
import { Button } from "../../components/ui/button";

export function RequestActivity() {
  const rows = useSyncExternalStore(subscribeRequests, readRequests, readRequests);
  const ref = useRef<HTMLDetailsElement>(null);
  const active = rows.filter((row) => row.state === "Waiting").length;
  const statusRef = useStatusLabel(active ? active + " service requests waiting" : "");
  useVoiceActions([
    ...(macDesktop?[{phrases:["read the import failures","read import failures"],run:()=>{
      const issues=rows.filter(r=>r.title.includes("Import")&&(r.state==="Refused"||r.state==="Uncertain"));
      return issues.map(r=>r.title+". "+r.state).join(". ")||"No failed import requests in this window’s recent history.";
    }}]:[]),
    {
      phrases: ["show service requests", "show request history"],
      run: () => {
        if (ref.current) {
          ref.current.open = true;
          ref.current.scrollIntoView({ block: "nearest" });
        }
        return describeRequests();
      },
    },
    {
      phrases: ["hide service requests", "close request history"],
      run: () => {
        if (ref.current) ref.current.open = false;
        return "Request history closed.";
      },
    },
  ]);
  return (
    <details data-service-history="" ref={ref} className="border-b text-xs">
      <summary ref={statusRef} className="cursor-pointer py-3 font-medium">
        Service requests · This window{" "}
        <span className="ms-2 text-muted-foreground">
          {active ? active + " waiting" : rows.length + " recent"}
        </span>
      </summary>
      <p className="mb-2 text-muted-foreground">
        An answer confirms a response from Orbit. Check the owning page for job progress. If the
        result is uncertain, check before retrying.
      </p>
      <ol className="max-h-56 divide-y overflow-auto tabular-nums">
        {rows.map((r) => (
          <li className="flex flex-wrap gap-2 py-2" key={r.id}>
            <time className="text-muted-foreground">{new Date(r.at).toLocaleTimeString()}</time>
            <strong className="font-medium">{r.title}</strong>
            <span
              className={
                "ms-auto " +
                (r.state === "Refused" || r.state === "Uncertain" ? "text-destructive" : "")
              }
            >
              {r.state} {r.duration !== undefined && r.duration + " ms"}
            </span>
          </li>
        ))}
      </ol>
      <Button
        className="mb-2"
        size="xs"
        variant="ghost"
        disabled={rows.length === active}
        onClick={() => clearRequests()}
      >
        Clear past requests
      </Button>
    </details>
  );
}
