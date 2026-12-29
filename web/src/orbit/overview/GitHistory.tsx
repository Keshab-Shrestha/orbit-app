import {macDesktop} from "../../lib/macDefaults";
import {useVoiceActions} from "../voice/voiceActions";
import type { Workspace } from "../api";
import { commitGraph } from "./commitGraph";
import { formatDateTime } from "./format";

const colors = ["var(--primary)", "#31aa88", "#ba83ed", "#da8b42"];
const x = (lane: number) => 8 + lane * 14;
const describe=(commit:Workspace["log"][number])=>commit.subject+". "+commit.author+". "+formatDateTime(commit.at);
/** Reads commits aloud, also while the history is not on screen. */
export function useGitHistoryVoice(log: Workspace["log"] | undefined) {
  useVoiceActions(!log ? [] : [{phrases:["read recent commits"],run:()=>log.slice(0,5).map(describe).join(". ")||"No commits."},
   {phrases:["read last merge"],run:()=>{const merge=log.find(c=>(c.parents?.length??0)>1);return merge?describe(merge):"No merge in this history."}}]);
}
export function GitHistory({ log }: { log: Workspace["log"] }) {
  const rows = commitGraph(log);
  const width =
    x(Math.max(0, ...rows.flatMap((row) => [row.column, ...row.edges.map((edge) => edge.to)]))) + 8;
  return (
    <>
      <h2 className="mb-2 font-semibold">Git history</h2>
      {!rows.length ? (
        <p>No commits found.</p>
      ) : (
        <div role="region" aria-label="Commit history" tabIndex={0} className="max-h-[54dvh] overflow-auto rounded-lg focus-visible:outline-ring">
          <ol data-testid="git-log" className="min-w-full" style={{ minWidth: width + 200 }}>
            {rows.map(({ commit, column, edges, incoming }) => (
              <li key={commit.hash} className="relative flex h-[max(3.25rem,calc(var(--text-sm)*3.6))] items-center gap-3 hover:bg-foreground/3" style={macDesktop?{height:"calc(var(--text-sm)*5)"}:undefined}>
                <svg
                  aria-hidden
                  width={width}
                  height="100%"
                  viewBox={`0 0 ${width} 60`}
                  preserveAspectRatio="none"
                  className="shrink-0 overflow-visible"
                >
                  {Array.from({ length: incoming }, (_, lane) => (
                    <path
                      key={"in" + lane}
                      d={`M${x(lane)} 0 V30`}
                      stroke={colors[lane % colors.length]}
                      strokeWidth="2"
                    />
                  ))}
                  {edges.map(({ from, to }, index) => (
                    <path
                      key={index}
                      d={`M${x(from)} 30 C${x(from)} 48 ${x(to)} 42 ${x(to)} 60`}
                      fill="none"
                      stroke={colors[to % colors.length]}
                      strokeWidth="2"
                    />
                  ))}
                  <circle
                    cx={x(column)}
                    cy="30"
                    r="4.5"
                    fill={colors[column % colors.length]}
                    stroke="var(--card)"
                    strokeWidth="1.5"
                  />
                </svg>
                <div className="min-w-0 flex-1 border-b py-1">
                  <div className="flex items-center gap-2">
                    {commit.refs && (
                      <span
                        title={commit.refs}
                        className="max-w-[45%] truncate rounded bg-primary/10 px-2 text-xs text-primary"
                      >
                        {commit.refs}
                      </span>
                    )}
                    <span className={macDesktop ? "line-clamp-2 break-words font-medium" : "truncate font-medium"} title={commit.subject}>
                      {commit.subject}
                    </span>
                  </div>
                  <p className="truncate text-xs text-muted-foreground">
                    <code>{commit.hash}</code> · {commit.author} · {formatDateTime(commit.at)}
                  </p>
                </div>
              </li>
            ))}
          </ol>
        </div>
      )}
    </>
  );
}
