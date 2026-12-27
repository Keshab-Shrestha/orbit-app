import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronUp, ChevronDown, Copy, Search, Volume2, Square } from "lucide-react";

const storage = "orbit.reading.v1";
function id(key: string) {
  let a = 5381,
    b = 0;
  for (const c of key) {
    a = Math.imul(a, 33) ^ c.charCodeAt(0);
    b = (Math.imul(b, 31) + c.charCodeAt(0)) | 0;
  }
  return a + "." + b;
}
function records(): [string, number][] {
  try {
    const entries = JSON.parse(localStorage.getItem(storage) ?? "[]");
    return Array.isArray(entries)
      ? entries.filter(
          (e) => Array.isArray(e) && typeof e[0] === "string" && Number.isFinite(e[1]) && e[1] >= 0,
        )
      : [];
  } catch {
    return [];
  }
}
export function readingPoint(key: string) {
  return records().find((e) => e[0] === id(key))?.[1] ?? 0;
}
export function rememberPoint(key: string, n: number) {
  const k = id(key);
  try {
    localStorage.setItem(
      storage,
      JSON.stringify([
        [k, Math.round(n)],
        ...records()
          .filter((e) => e[0] !== k)
          .slice(0, 99),
      ]),
    );
  } catch {}
}
let active: SpeechSynthesisUtterance | undefined;
let serial = 0;
const nextHighlight = () => "orbit-reader-" + ++serial;
export function ReadingTools({
  children,
  identity,
  narrate = false,
}: {
  children: ReactNode;
  identity: string;
  narrate?: boolean;
}) {
  const [name] = useState(nextHighlight);
  const root = useRef<HTMLDivElement>(null),
    find = useRef<HTMLInputElement>(null);
  const [query, search] = useState(""),
    [index, pick] = useState(0),
    [total, count] = useState(0);
  const [outline, setOutline] = useState<HTMLElement[]>([]);
  const [message, report] = useState("");
  const [playing, play] = useState(false);
  const selection = useRef("");
  const matches = useRef<{ text: Node; start: number; end: number }[]>([]);
  const current = useRef<SpeechSynthesisUtterance | null>(null);
  const cursor = useRef(0);
  const stop = () => {
    const speech = current.current;
    if (speech && speech === active) {
      active = undefined;
      current.current = null;
      window.speechSynthesis.cancel();
    }
    play(false);
  };
  function reveal(i: number) {
    const list = matches.current;
    if (!list.length) return;
    const n = (list.length + i) % list.length;
    const { text, start, end } = list[n]!;
    if (!text.isConnected || end > (text.textContent?.length ?? 0)) return;
    const range = new Range();
    range.setStart(text, start);
    range.setEnd(text, end);
    const box = root.current!.parentElement!;
    box.scrollTop +=
      range.getBoundingClientRect().top - box.getBoundingClientRect().top - box.clientHeight * 0.35;
    if (typeof Highlight !== "undefined") CSS.highlights.set(name, new Highlight(range));
    else {
      const s = window.getSelection();
      s?.removeAllRanges();
      s?.addRange(range);
    }
    pick(n);
  }
  useEffect(() => {
    const node = root.current!;
    const area = node.parentElement!;
    let last = readingPoint(identity);
    area.scrollTop = last;
    let timer: number | undefined;
    function save() {
      rememberPoint(identity, last);
    }
    function scroll() {
      last = area.scrollTop;
      clearTimeout(timer);
      timer = window.setTimeout(save, 350);
    }
    const changed = () => {
      const s = window.getSelection();
      if (
        s?.anchorNode &&
        s.focusNode &&
        node.contains(s.anchorNode) &&
        node.contains(s.focusNode) &&
        !s.isCollapsed
      )
        selection.current = s.toString();
    };
    document.addEventListener("selectionchange", changed);
    area.addEventListener("scroll", scroll);
    return () => {
      clearTimeout(timer);
      save();
      document.removeEventListener("selectionchange", changed);
      area.removeEventListener("scroll", scroll);
      if (current.current && active === current.current) {
        active = undefined;
        current.current = null;
        window.speechSynthesis.cancel();
      }
    };
  }, [identity]);
  useEffect(() => {
    const node = root.current!;
    const scan = () => {
      setOutline([...node.querySelectorAll<HTMLElement>("h1,h2,h3,h4")]);
      const result: typeof matches.current = [];
      const q = query.trim();
      if (q) {
        const pattern = new RegExp(q.replace(/[.*+?^{}()|[\]\\$]/g, "\\$&"), "giu");
        const walk = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
        for (let text = walk.nextNode(); text; text = walk.nextNode()) {
          if (text.parentElement?.closest("button,[aria-hidden=true],style,script")) continue;
          for (const m of (text.textContent ?? "").matchAll(pattern)) {
            result.push({ text, start: m.index, end: m.index + m[0].length });
          }
        }
      }
      matches.current = result;
      count(result.length);
      pick(0);
      if (result.length) reveal(0);
    };
    let timer = window.setTimeout(scan, 120);
    const observer = new MutationObserver(() => {
      clearTimeout(timer);
      timer = window.setTimeout(scan, 120);
    });
    observer.observe(node, { childList: true, subtree: true, characterData: true });
    return () => {
      clearTimeout(timer);
      observer.disconnect();
    };
  }, [query, identity]);
  useEffect(
    () => () => {
      if (typeof Highlight !== "undefined") CSS.highlights.delete(name);
    },
    [name, query],
  );
  function read() {
    if (playing) {
      stop();
      return;
    }
    const synth = window.speechSynthesis;
    const voice = synth
      ?.getVoices()
      .filter((v) => v.localService)
      .sort((a, b) => Number(b.default) - Number(a.default))[0];
    if (!voice) {
      report("Choose or install a local Mac voice to read aloud.");
      return;
    }
    if (synth.speaking) {
      report("Finish the current narration first.");
      return;
    }
    const blocks = [...root.current!.querySelectorAll<HTMLElement>("[data-passage]")];
    const start = blocks.findIndex((x) => x.contains(window.getSelection()?.anchorNode ?? null));
    let i = start >= 0 ? start : cursor.current;
    function next() {
      const el = blocks[i];
      if (!el) {
        cursor.current = 0;
        active = undefined;
        current.current = null;
        play(false);
        return;
      }
      cursor.current = i;
      el.scrollIntoView({ block: "center" });
      const speech = new SpeechSynthesisUtterance(el.textContent ?? "");
      active = current.current = speech;
      speech.voice = voice!;
      el.dataset.speaking = "true";
      speech.onend = () => {
        delete el.dataset.speaking;
        if (active === speech) {
          i += 1;
          next();
        }
      };
      speech.onerror = () => {
        delete el.dataset.speaking;
        if (active === speech) {
          stop();
          report("Narration stopped.");
        }
      };
      synth.speak(speech);
    }
    report("");
    play(true);
    next();
  }
  return (
    <section
      className="flex flex-col min-h-0 flex-1 h-full"
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === "f") {
          e.preventDefault();
          e.stopPropagation();
          find.current?.focus();
        }
      }}
    >
      <style>{`::highlight(${name}) {background: #f1c587;color:#191713}`}</style>
      <div className="flex items-center gap-1 flex-wrap px-2 py-1.5 border-b text-xs">
        <Search size={13} />
        <input
          type="search"
          ref={find}
          className="min-w-20 flex-1 bg-transparent"
          aria-label="Find in document"
          placeholder="Find in document"
          value={query}
          onChange={(e) => search(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              reveal(index + (e.shiftKey ? -1 : 1));
            }
          }}
        />
        {query && (
          <>
            <span>
              {total ? index + 1 : 0}/{total}
            </span>
            <button
              className="bt-action"
              type="button"
              aria-label="Previous match"
              onClick={() => reveal(index - 1)}
            >
              <ChevronUp size={13} />
            </button>
            <button
              className="bt-action"
              type="button"
              aria-label="Next match"
              onClick={() => reveal(index + 1)}
            >
              <ChevronDown size={13} />
            </button>
          </>
        )}
        {outline.length > 0 && (
          <select
            className="bg-background max-w-32"
            aria-label="Jump to heading"
            value=""
            onChange={(e) => outline[Number(e.target.value)]?.scrollIntoView({ block: "start" })}
          >
            <option value="" disabled>
              Outline
            </option>
            {outline.map((el, i) => (
              <option key={i} value={i}>
                {el.textContent?.slice(0, 100)}
              </option>
            ))}
          </select>
        )}
        <button
          type="button"
          className="bt-action"
          title="Copy selected text as a Markdown quote"
          onClick={() => {
            const str = selection.current.trim();
            if (!str) {
              report("Select text first.");
              return;
            }
            void navigator.clipboard
              .writeText(
                str
                  .split("\n")
                  .map((x) => "> " + x)
                  .join("\n"),
              )
              .then(
                () => report("Quote copied"),
                () => report("Copy unavailable"),
              );
          }}
        >
          <Copy size={12} />
          Quote
        </button>
        {narrate && (
          <button
            type="button"
            className="bt-action"
            title={playing ? "Stop reading" : "Read from current passage"}
            onClick={() => {
              read();
              if (playing)
                root.current?.querySelector("[data-speaking]")?.removeAttribute("data-speaking");
            }}
          >
            {playing ? <Square size={13} /> : <Volume2 size={13} />}
            {playing ? "Stop" : "Read"}
          </button>
        )}
        {message && (
          <button type="button" onClick={() => report("")}>
            {message}
          </button>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-auto" tabIndex={0}>
        <div ref={root}>{children}</div>
      </div>
    </section>
  );
}
