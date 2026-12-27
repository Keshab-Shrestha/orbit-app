import { useEffect, useRef, useState } from "react";
import { Button } from "../ui/button";
import { useVoiceActions } from "../../orbit/voice/voiceActions";

// A disposable workspace. Never mount live dispatchers, provider calls or file pickers here.
const actions = [
  ["New chat", "New chat", "Created a conversation in the practice project."],
  ["Use local model", "Local model", "Selected Local for this practice chat only."],
  ["Attach sample", "Attach sample", "Attached brief.md to the practice draft."],
  ["Open team board", "Team board", "The coordinator assigned the outline to the planner."],
  ["Decline request", "Decline", "The sample file write was blocked."],
  ["Open sample note", "Sample note", "Opened the practice note and its source."],
  [
    "Preview schedule",
    "Preview schedule",
    "Previewed tomorrow’s schedule. No automation was created.",
  ],
  ["Show sample usage", "Usage", "Reviewed the sample usage. No tokens were spent."],
] as const;
const key = "orbit.mac.practice.v1";
export function PracticeProject({ index, next }: { index: number; next: () => void }) {
  const [done, setDone] = useState(() => localStorage.getItem(key) === String(index));
  const [sample, setSample] = useState("");
  const extras =
    index === 0
      ? [["Open Quick Chat", "Quick Chat · Separate thread. Your project draft is still here."]]
      : index === 3
        ? [
            ["Choose planner", "Planner selected for this sample outline."],
            ["Inspect skill", "Outline · Used by Planner to organize brief.md."],
          ]
        : index === 4
          ? [
              [
                "Check recovery",
                "Planner · Connection lost after write. Check the file before retrying.",
              ],
              ["Review result", "Write already completed. Resume Planner from the next step."],
            ]
          : [];
  const inspect = (message: string) => {
    setSample(message);
    return message;
  };
  const [hint, setHint] = useState("");
  const ref = useRef<HTMLButtonElement>(null);
  const [phrase, label, result] = actions[index]!;
  const apply = (step: number) => {
    if (step !== index) {
      setHint("Try " + label + " in the highlighted control.");
      return "Try " + phrase;
    }
    localStorage.setItem(key, String(index));
    setDone(true);
    setHint("");
    return result;
  };
  const proceed = () => {
    localStorage.removeItem(key);
    next();
    return index === 7 ? "Guide complete." : "Next lesson.";
  };
  useVoiceActions([
    ...extras.map(([name, message]) => ({
      phrases: ["practice " + name],
      run: () => inspect(message!),
    })),
    {
      phrases: ["practice " + phrase, ...(index === 3 ? ["show me the team board"] : [])],
      run: () => apply(index),
    },
    {
      phrases: ["focus practice control"],
      run: () => {
        ref.current?.focus();
        return phrase;
      },
    },
    ...(done
      ? [
          {
            phrases: ["continue practice", ...(index === 7 ? ["complete practice"] : [])],
            run: proceed,
          },
        ]
      : []),
  ]);
  useEffect(() => {
    ref.current?.scrollIntoView({ block: "nearest" });
  }, [index, done]);
  const control = (step: number) => (
    <Button
      key={step}
      size="sm"
      type="button"
      ref={step === index ? ref : null}
      aria-label={"Practice " + actions[step]![0]}
      className={step === index ? "ring-2 ring-primary ring-offset-2 ring-offset-background" : ""}
      variant={step === index ? "default" : "ghost"}
      onClick={() => apply(step)}
    >
      {actions[step]![1]}
    </Button>
  );
  return (
    <section
      className="grid min-w-0 gap-3 rounded-xl border bg-background/80 p-3 text-xs"
      aria-label="Practice project"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong>Practice project · Sample data</strong>
        {index === 0 && !done ? control(0) : <span>Launch brief / New chat</span>}
      </div>
      {index < 3 && (
        <div className="grid gap-3 rounded-lg border p-3">
          <p>Draft an outline from my brief.</p>
          {index === 2 && done && <span>brief.md</span>}
          <div className="flex flex-wrap items-center justify-between gap-2">
            {index === 2 ? control(2) : <span>＋</span>}
            {index === 1 ? control(1) : <span>{index > 1 ? "Local" : "Choose model"}</span>}
          </div>
        </div>
      )}
      {index === 3 && (
        <div>
          {control(3)}
          {done && (
            <p className="mt-3 rounded-lg border p-3">
              Coordinator → Planner · Outline skill · Done
            </p>
          )}
        </div>
      )}
      {index === 4 && (
        <div className="grid gap-2 rounded-lg border p-3">
          <span>Planner requests write access to brief.md</span>
          {control(4)}
        </div>
      )}
      {index === 5 && (
        <div>
          {control(5)}
          {done && <p className="mt-2">Outline the launch in three parts. Source · brief.md</p>}
        </div>
      )}
      {index === 6 && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span>Tomorrow · 09:00 · Review outline</span>
          {control(6)}
        </div>
      )}
      {index === 7 && (
        <div>
          {control(7)}
          {done && (
            <p className="mt-2">
              Sample context · 200 of 1,000 tokens <meter value={200} max={1000} />
            </p>
          )}
        </div>
      )}
      {extras.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-muted-foreground">Try also</span>
          {extras.map(([name, message]) => (
            <Button
              type="button"
              size="sm"
              variant="outline"
              key={name}
              aria-label={"Practice " + name}
              onClick={() => inspect(message!)}
            >
              {name}
            </Button>
          ))}
          {sample && (
            <p role="status" className="w-full rounded-lg bg-muted p-2">
              {sample}
            </p>
          )}
        </div>
      )}
      <p role="status">
        {done
          ? result
          : hint || "Choose " + label + " or say “Practice " + phrase.toLowerCase() + "”."}
      </p>
      {done && (
        <Button type="button" size="sm" onClick={proceed}>
          {index === 7 ? "Complete practice" : "Continue practice"}
        </Button>
      )}
    </section>
  );
}
