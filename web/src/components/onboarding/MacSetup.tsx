import { Mic } from "lucide-react";
import { PracticeProject } from "./PracticeProject";
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@orbit/contracts";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { VoiceConfirmation } from "../../orbit/voice/confirmation";
import { useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { OrbitPortrait } from "../../motion/OrbitPortrait";
import { useVoiceActions } from "../../orbit/voice/voiceActions";
import { useVoiceRuntime, useVoiceState } from "../../orbit/voice/voiceRuntime";
import { setCommandsEnabled, useCommandsEnabled } from "../../orbit/voice/commandPreferences";
import { askRagQuestion } from "../../orbit/knowledge/ragClient";
import { Button } from "../ui/button";
import {
  chooseLocal,
  scanMac,
  setupRequest,
  stopScan,
  useDiscovery,
  transfer,
} from "./macDiscovery";

const intro = "orbit.mac.welcome.v1";
const lessonKey = "orbit.mac.lesson.v1";
const lessons = [
  [
    "Start a conversation",
    "Open Conversations and choose New chat beside Search. Pick a project or start without one. Quick Chat keeps its own thread.",
  ],
  [
    "Choose a model",
    "Use the model name beside the microphone for this chat. Settings → Models sets defaults. Decision models help Orbit choose what to do next and can be left unset.",
  ],
  [
    "Give Orbit context",
    "Use + to attach a file. Check the destination model before sharing. Use $ for skills and @ for project files.",
  ],
  [
    "Follow your team",
    "Send a request normally. Orbit can answer directly or delegate. Team activity → Board shows the coordinator, assignments and skill evidence. Select Chat to read replies.",
  ],
  [
    "Stay in control",
    "Review the target and scope before approving a tool. Open Activity to inspect a paused worker. Check external results before retrying.",
  ],
  [
    "Build Memory",
    "Open Memory → Chats & folders to choose what to save. Local search stays on this Mac. Normal chat recall can share matching excerpts with your chat provider.",
  ],
  [
    "Schedule work",
    "Open Automations and select a date in the calendar. Review the project and next run before enabling a schedule.",
  ],
  [
    "Check usage",
    "Usage shows model consumption. The chat gauge tracks context capacity. Provider billing and context remaining are separate.",
  ],
] as const;
export function MacWelcome({ onPractice }: { onPractice?: (active: boolean) => void } = {}) {
  const [step, setStep] = useState(() =>
    window.location.hash.startsWith("#agents:")
      ? "setup"
      : (localStorage.getItem(intro) ?? "intro"),
  );
  const [lesson, setLesson] = useState(() =>
    Math.min(
      lessons.length - 1,
      Math.max(0, Number.parseInt(localStorage.getItem(lessonKey) ?? "0") || 0),
    ),
  );
  const runtime = useVoiceRuntime();
  const voice = useVoiceState();
  const enabled = useCommandsEnabled();
  const target = useRef<HTMLHeadingElement>(null);
  const move = (next: string) => {
    setStep(next);
    onPractice?.(next !== "setup");
    localStorage.setItem(intro, next);
    return next === "setup" ? "Setup ready." : "Welcome to Orbit.";
  };
  const next = (index: number) => {
    if (index === lessons.length) {
      localStorage.removeItem(lessonKey);
      localStorage.removeItem("orbit.mac.practice.v1");
      setLesson(0);
      return move("setup");
    }
    const n = Math.max(0, index);
    setLesson(n);
    localStorage.setItem(lessonKey, String(n));
    return lessons[n]![1];
  };
  useEffect(() => {
    if (step === "tour") target.current?.focus();
  }, [step, lesson]);
  useVoiceActions([
    { phrases: ["skip introduction", "leave tutorial"], run: () => move("setup") },
    {
      phrases: ["start tutorial", "resume tutorial"],
      run: () => {
        move("tour");
        return lessons[lesson]![1];
      },
    },
    {
      phrases: ["what can i do"],
      run: () => "Say start tutorial, find my providers or skip introduction.",
    },
    ...(step === "tour"
      ? [
          { phrases: ["next lesson", "continue"], run: () => next(lesson + 1) },
          ...lessons.map(([title], i) => ({
            phrases: ["practice lesson " + (i + 1), "go to lesson " + title],
            run: () => next(i),
          })),
          { phrases: ["previous lesson"], run: () => next(lesson - 1) },
          { phrases: ["repeat that"], run: () => lessons[lesson]![1] },
        ]
      : [{ phrases: ["continue", "get started"], run: () => move("setup") }]),
  ]);
  return (
    <section className={step === "intro" ? "my-auto grid gap-2 rounded-3xl border bg-card/90 p-3 backdrop-blur-xl" : "mb-6 grid gap-4"}>
      {step === "intro" && (
        <div className="grid justify-items-center gap-3 px-7 pt-8 pb-3 text-center">
          <div className="motion-reduce:hidden">
            <OrbitPortrait compact />
          </div>
          <h1 className="text-2xl font-semibold">Meet Orbit</h1>
          <p className="max-w-md text-sm text-muted-foreground">
            Ask in your own words. Follow every handoff. Keep the discoveries that matter on this
            Mac.
          </p>
          <div className="flex flex-wrap justify-center gap-2">
            <Button onClick={() => move("setup")}>Get started</Button>
            <Button variant="outline" onClick={() => move("tour")}>
              Take a tour
            </Button>
          </div>
        </div>
      )}
      {step === "tour" && (
        <div className="grid gap-3 rounded-2xl border bg-card/60 p-5" aria-live="polite">
          <small>
            Guide · {lesson + 1} of {lessons.length} · No requests sent
          </small>
          <h2 ref={target} tabIndex={-1} className="text-lg font-semibold">
            {lessons[lesson]![0]}
          </h2>
          <p>{lessons[lesson]![1]}</p>
          <PracticeProject key={lesson} index={lesson} next={() => next(lesson + 1)} />
          <div className="flex flex-wrap gap-2">
            <select
              className="w-full min-w-0 rounded-md border bg-background p-2 text-sm"
              value={lesson}
              aria-label="Jump to lesson"
              onChange={(e) => next(Number(e.target.value))}
            >
              {lessons.map(([title], i) => (
                <option key={title} value={i}>
                  {i + 1} · {title}
                </option>
              ))}
            </select>
            <Button disabled={!lesson} variant="outline" onClick={() => next(lesson - 1)}>
              Back
            </Button>
            <Button onClick={() => next(lesson + 1)}>
              {lesson === lessons.length - 1 ? "Finish" : "Skip lesson"}
            </Button>
            <Button variant="ghost" onClick={() => move("setup")}>
              Leave tutorial
            </Button>
          </div>
        </div>
      )}
      <div className="mx-auto flex w-fit flex-wrap items-center gap-2 rounded-xl bg-background/90 px-2 py-1 text-sm backdrop-blur-md">
        {step === "setup" && (
          <>
            <Button variant="outline" onClick={() => move("tour")}>
              {lesson ? "Resume guide" : "Take a tour"}
            </Button>
            <Button variant="ghost" onClick={() => move("intro")}>
              Replay introduction
            </Button>
          </>
        )}
        {!enabled ? (
          <Button variant="outline" onClick={() => setCommandsEnabled(true)}>Enable voice commands</Button>
        ) : (
          <Button
            disabled={!runtime}
            variant="ghost"
            title="Hold Space while focused to speak"
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              runtime?.controller.holdDown("command");
            }}
            onPointerUp={() => runtime?.controller.holdUp()}
            onPointerCancel={() => runtime?.controller.holdCancel()}
            onKeyDown={(e) => {
              if (e.key === "Escape") runtime?.controller.abort();
              if (e.key === " " && !e.repeat) runtime?.controller.holdDown("command");
            }}
            onKeyUp={(e) => {
              if (e.key === " ") runtime?.controller.holdUp();
            }}
          >
            <Mic aria-hidden="true" /> Hold to speak <kbd className="text-xs text-muted-foreground">Space</kbd>
          </Button>
        )}
        {voice.phase === "listening" && (
          <meter aria-label="Microphone level" min={0} max={1} value={voice.level} />
        )}
        {(!runtime || voice.error || voice.phase === "listening") && <span role="status" className="text-xs text-muted-foreground">
          {voice.error ??
            voice.caption ??
            (runtime ? voice.phase : "Voice unavailable · use keyboard")}
        </span>}
      </div>
      {step === "setup" && <details className="rounded-xl border bg-card p-3"><summary className="cursor-pointer text-sm font-medium">Mac scan and model inventory</summary><MacHealth /></details>}
    </section>
  );
}
const gb = (n: number) => (n / 1073741824).toFixed(1) + " GB";
function Accounts({ id }: { id: EnvironmentId }) {
  const providers = useAtomValue(serverEnvironment.providersValueAtom(id)) ?? [];
  const refresh = useAtomCommand(serverEnvironment.refreshProviders, { reportFailure: false });
  const [open, setOpen] = useState(false);
  const check = () => {
    setOpen(true);
    void refresh({ environmentId: id, input: {} });
    return "Checking configured providers.";
  };
  useVoiceActions([
    {
      phrases: ["show provider accounts", "show model center"],
      run: () => {
        setOpen(true);
        return providers.length + " provider instances.";
      },
    },
    { phrases: ["check provider accounts"], run: check },
  ]);
  return (
    <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Accounts &amp; models · {providers.length}</summary>
      <div className="mt-2 grid gap-2">
        <Button variant="outline" size="sm" onClick={check}>
          Check provider accounts
        </Button>
        {providers.map((p) => (
          <div key={p.instanceId} className="grid gap-1 border-t pt-2 text-xs">
            <Link
              className="font-semibold underline"
              to="/settings/providers"
              search={{ environmentId: id, instanceId: p.instanceId }}
            >
              {p.displayName || p.driver} · {p.instanceId}
            </Link>
            <p>
              {!p.enabled ? "Disabled" : p.installed ? "Installed" : "Installation not detected"} ·{" "}
              {p.auth.status} · {p.status} · {new Date(p.checkedAt).toLocaleTimeString()}
            </p>
            {p.models.length > 0 && (
              <details>
                <summary>{p.models.length} listed models</summary>
                {p.models.map((m) => (
                  <p key={m.slug}>
                    {m.name} {m.isDefault ? "· Default" : ""}
                  </p>
                ))}
              </details>
            )}
          </div>
        ))}
        <p>Sign-in and API billing are separate. A listed model may still require access.</p>
      </div>
    </details>
  );
}
export function MacHealth() {
  const id = usePrimaryEnvironmentId();
  const [decision] = useState(() => new VoiceConfirmation());
  const { data: d, status, busy, checked, preference } = useDiscovery();
  const models = d?.ollama?.models.filter((m) => m.chat) ?? [];
  const [message, setMessage] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [testing, setTesting] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const explain = () =>
    !d
      ? "Run a Mac check."
      : !d.ollama
        ? d.apps.includes("Ollama")
          ? "Ollama is installed. Start it and scan again."
          : "Ollama did not respond. Check installation and service."
        : !models.length
          ? "Ollama is running. Install a local chat model."
          : models.map((m) => m.name).join(", ");
  const preview = () => {
    decision.request(String(checked));
    setConfirm(true);
    return "Open Ollama on this Mac? It runs independently of Orbit.";
  };
  const start = async () => {
    if (!confirm || !d?.apps.includes("Ollama") || !decision.consume(String(checked))) {
      setConfirm(false);
      setMessage("Launch expired. Review and try again.");
      return "Launch expired.";
    }
    setConfirm(false);
    const result = await setupRequest("start-ollama").catch(() => null);
    if (result?.started) window.setTimeout(() => void scanMac(), 2500);
    const text = result?.started
      ? "Launch requested. Checking for Ollama shortly."
      : "Could not launch Ollama.";
    setMessage(text);
    return text;
  };
  const test = async (name: string) => {
    if (request.current) return "A check is already running.";
    const controller = new AbortController();
    request.current = controller;
    setTesting(true);
    setMessage("Checking " + name + " on this Mac…");
    const result = await askRagQuestion(
      { provider: "ollama", model: name, question: "Reply with OK", contextBlock: "" },
      controller.signal,
    ).catch(() => null);
    const ok = result?.ok && result.answer && result.model === name;
    const text = controller.signal.aborted
      ? "Check stopped."
      : ok
        ? "Verified " + name + " for Memory on this Mac."
        : "Could not verify " + name + ". Selection unchanged.";
    if (!controller.signal.aborted && ok) chooseLocal(name);
    request.current = null;
    setTesting(false);
    setMessage(text);
    return text;
  };
  useVoiceActions([
    {
      phrases: [
        "check this mac",
        "scan again",
        "retry that check",
        "find my ai providers",
        "find my providers",
      ],
      run: scanMac,
    },
    { phrases: ["stop scan", "stop scanning"], run: stopScan },
    {
      phrases: ["why is ollama unavailable", "which models are ready", "explain the failure"],
      run: explain,
    },
    ...(d?.apps.includes("Ollama") && !d.ollama
      ? [{ phrases: ["start ollama"], run: preview }]
      : []),
    ...(confirm
      ? [
          { phrases: ["confirm start ollama"], run: start },
          {
            phrases: ["cancel launch"],
            run: () => {
              setConfirm(false);
              return "Cancelled";
            },
          },
        ]
      : []),
    {
      phrases: ["test the local model", "use local ai for memory"],
      run: () => (models.length === 1 ? test(models[0]!.name) : "Choose a specific local model."),
    },
    {
      phrases: ["stop model check"],
      run: () => {
        request.current?.abort();
        return "Stopping check.";
      },
    },
    ...models.map((m) => ({
      phrases: [
        "use " + m.name + " for memory",
        ...(models.filter((x) => x.name.toLowerCase().startsWith("qwen")).length === 1 &&
        m.name.toLowerCase().startsWith("qwen")
          ? ["use qwen for memory"]
          : []),
      ],
      run: () => test(m.name),
    })),
  ]);
  return (
    <section
      aria-label="Setup and Health"
      className="grid min-w-0 gap-3 rounded-2xl border bg-card/95 p-4 text-sm shadow-sm backdrop-blur-xl"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong>Setup &amp; Health</strong>
        <Button size="sm" variant="outline" onClick={() => (busy ? stopScan() : void scanMac())}>
          {busy ? "Stop scan" : "Scan again"}
        </Button>
      </div>
      <p role="status" className="text-xs text-muted-foreground">
        {status} {checked && " · Last checked " + new Date(checked).toLocaleTimeString()}
      </p>
      {d && (
        <>
          {id && <Accounts id={id} />}
          <p>Ollama · {explain()}</p>
          {d.apps.includes("Ollama") && !d.ollama && !confirm && (
            <Button onClick={preview}>Start Ollama</Button>
          )}
          {confirm && (
            <div role="group">
              Open Ollama? It will continue running outside Orbit.{" "}
              <Button onClick={() => void start()}>Confirm start Ollama</Button>
              <Button variant="ghost" onClick={() => setConfirm(false)}>
                Cancel
              </Button>
            </div>
          )}
          {d.ollama?.models.map((m) => (
            <div className="flex flex-wrap items-center justify-between gap-2" key={m.name}>
              <span className="break-all">
                {m.name} · {gb(m.bytes)} {m.name === preference && "· Memory"}
              </span>
              {m.chat ? (
                <Button
                  size="sm"
                  disabled={testing}
                  variant="outline"
                  onClick={() => void test(m.name)}
                >
                  Test &amp; use for Memory
                </Button>
              ) : (
                <small>Unavailable for local chat</small>
              )}
            </div>
          ))}
          {models.some((m) => m.name === preference) && (
            <Practice key={preference} model={preference} />
          )}
          {testing && <Button onClick={() => request.current?.abort()}>Stop model check</Button>}
          <p role="status">{message}</p>
          {d.ollama && (
            <LocalDownload available={!d.ollama.models.some((m) => m.name === "qwen2.5:0.5b")} />
          )}
          {d.ollama?.partial && <p>Partial list. Scan again.</p>}
          {!models.length && (
            <p>
              Install Ollama from{" "}
              <a
                className="underline"
                href="https://ollama.com/download/mac"
                target="_blank"
                rel="noreferrer"
              >
                ollama.com
              </a>{" "}
              and download a local chat model in Ollama. Then scan again.
            </p>
          )}
          <details>
            <summary>Mac and provider details</summary>
            <div className="mt-2 grid gap-2 break-words text-xs">
              <p>
                Darwin {d.os} · {d.chip} · {gb(d.ram)} memory ·{" "}
                {d.disk === null ? "Disk unknown" : gb(d.disk) + " free"}
              </p>
              <p>
                Profile {d.writable ? "writable" : "read only"} · Database{" "}
                {d.database === null ? "unknown" : d.database ? "responding" : "unavailable"} ·
                Engine responding
              </p>
              <p>
                Apps and commands found · {[...d.apps, ...d.commands].join(", ") || "None"}.
                Installation alone does not confirm sign-in.
              </p>
              <p>Configured drivers · {d.configured.join(", ") || "No overrides"}</p>
              {d.compatible.map((c) => (
                <p key={c.port}>
                  Loopback {c.port} · Detection only · {c.models?.join(", ") ?? "No response"}
                </p>
              ))}
              <p>
                Recognition preference · {d.speech}. Check Voice for installed files and microphone
                access.
              </p>
            </div>
          </details>
        </>
      )}
      <div className="flex flex-wrap gap-4 text-xs underline">
        <Link to="/settings/providers">Models &amp; accounts</Link>
        <Link to="/settings/voice">Voice setup</Link>
        <Link to="/welcome">Provider login &amp; guide</Link>
      </div>
    </section>
  );
}

function LocalDownload({ available }: { available: boolean }) {
  const { download, downloadError } = useDiscovery();
  const { busy, job } = download ?? { busy: false, job: null };
  const [decision] = useState(() => new VoiceConfirmation());
  const [review, setReview] = useState(false);
  const [warning, setError] = useState("");
  const error = warning || downloadError;
  const request = transfer;
  const details =
    "Download Qwen 2.5 0.5B from the Ollama registry? About 400 MB. Allow 1 GB free. Network charges may apply. Ollama keeps the files and manages retries.";
  const preview = () => {
    decision.request("qwen2.5:0.5b");
    setReview(true);
    return details;
  };
  const begin = () => {
    setReview(false);
    if (!decision.consume("qwen2.5:0.5b")) {
      setError("Confirmation expired. Review again.");
      return "Confirmation expired.";
    }
    return request("pull");
  };
  useVoiceActions([
    { phrases: ["show download progress"], run: () => request("progress") },
    ...(available && !busy
      ? [{ phrases: ["download qwen", "retry local download"], run: preview }]
      : []),
    ...(review
      ? [
          { phrases: ["confirm download qwen"], run: begin },
          {
            phrases: ["dismiss download"],
            run: () => {
              setReview(false);
              return "Dismissed.";
            },
          },
        ]
      : []),
    ...(busy && job
      ? [{ phrases: ["cancel local download"], run: () => request("cancel", job.id) }]
      : []),
  ]);
  if (!available && !busy && !job) return null;
  return (
    <div className="grid gap-2 text-xs">
      {job && (
        <p role="status">
          Qwen · {job.state} {job.percent !== null && job.percent + "% of layer"} ·{" "}
          {new Date(job.updated).toLocaleTimeString()}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {busy && job ? (
        <Button onClick={() => void request("cancel", job.id)}>Cancel local download</Button>
      ) : (
        available && (
          <>
            {review ? (
              <>
                <p>{details}</p>
                <Button onClick={() => void begin()}>Confirm download Qwen</Button>
                <Button variant="outline" onClick={() => setReview(false)}>
                  Dismiss
                </Button>
              </>
            ) : (
              <Button variant="outline" onClick={preview}>
                Download Qwen · 400 MB
              </Button>
            )}
          </>
        )
      )}
    </div>
  );
}

// This practice request has no project, agent, tools or persistent history.
function Practice({ model }: { model: string }) {
  const [question, setQuestion] = useState("");
  const [result, setResult] = useState("");
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const submit = async () => {
    if (active.current || !question.trim()) return "Enter one question first.";
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setResult("");
    const response = await askRagQuestion(
      { question: question.trim(), contextBlock: "", provider: "ollama", model },
      controller.signal,
    ).catch(() => null);
    const text = controller.signal.aborted
      ? "Stopped."
      : response?.ok && response.answer
        ? response.answer + "\n\n" + response.provider + " · " + response.model
        : "Local answer failed. Check Ollama and try again.";
    setResult(text);
    setBusy(false);
    active.current = null;
    return text;
  };
  useVoiceActions([
    {
      phrases: ["open local practice"],
      run: () => {
        setOpen(true);
        return "Practice on this Mac.";
      },
    },
    ...(open
      ? [
          {
            phrases: ["draft practice question"],
            prefix: "draft practice question",
            run: (q: string) => {
              setQuestion(q);
              return "Question ready.";
            },
          },
          { phrases: ["ask practice question"], run: submit },
          {
            phrases: ["stop practice answer"],
            run: () => {
              active.current?.abort();
              return "Stopping.";
            },
          },
          {
            phrases: ["clear practice"],
            run: () => {
              active.current?.abort();
              setQuestion("");
              setResult("");
              return "Practice cleared.";
            },
          },
        ]
      : []),
  ]);
  return (
    <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Try a local question · {model}</summary>
      <p className="my-2 text-xs">
        One question at a time. No tools, chat history or Memory capture.
      </p>
      <form
        className="grid gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <textarea
          className="rounded-xl border bg-transparent p-3"
          aria-label="Practice question"
          disabled={busy}
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="What is an orbit?"
        />
        {busy ? (
          <Button type="button" onClick={() => active.current?.abort()}>
            Stop practice answer
          </Button>
        ) : (
          <Button type="submit" disabled={!question.trim()}>
            Ask on this Mac
          </Button>
        )}
      </form>
      <p role="status" className="whitespace-pre-wrap break-words">
        {busy ? "Answering locally…" : result}
      </p>
    </details>
  );
}
