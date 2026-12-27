import { BackgroundThreadContext } from "../../components/chat/backgroundThread";
import { use, useEffect, useRef } from "react";
import type { TeamAssignment } from "../helpers/teamActivity";
import { useVoiceFeature } from "./features";
import { isQuiet, quietHours, announcement, useProjectNarration } from "./narration";
import { getVoiceRuntime } from "./voiceRuntime";

function cue(notes: number[]) {
  if (typeof AudioContext === "undefined") return;
  try {
    const audio = new AudioContext();
    if (audio.state !== "running") { void audio.close(); return; }
    notes.forEach((frequency,index) => {
      const tone = audio.createOscillator();
      const volume = audio.createGain();
      const start = audio.currentTime + index * .105;
      tone.frequency.value = frequency;
      volume.gain.setValueAtTime(0,start);
      volume.gain.linearRampToValueAtTime(.035,start+.01);
      volume.gain.exponentialRampToValueAtTime(.0001,start+.15);
      tone.connect(volume).connect(audio.destination);
      tone.start(start); tone.stop(start+.16);
    });
    setTimeout(()=>void audio.close(),500);
  } catch { /* Text and narration remain available. */ }
}

export function TeamNarrator({ rows, project }: { project: string | null; rows: readonly TeamAssignment[] }) {
  const { level } = useProjectNarration(project);
  const background = use(BackgroundThreadContext);
  const sounds = useVoiceFeature("sounds");
  const previous = useRef(rows);
  useEffect(() => {
    if (!background) return () => getVoiceRuntime()?.stopNarration();
  }, [background]);
  useEffect(() => {
    const text = announcement(previous.current, rows, level);
    if (background || !text || document.hidden) {
      previous.current = rows;
      return;
    }
    const timer = setTimeout(() => {
      const changes = rows.filter(row => previous.current.some(old => old.id === row.id && old.status !== row.status));
      previous.current = rows;
      if (document.hidden || isQuiet(quietHours(), new Date().getHours())) return;
      const runtime = getVoiceRuntime();
      if (sounds && runtime?.controller.getSnapshot().phase === "idle") {
        if (changes.some(row => row.status === "Failed")) cue([440,294]);
        else if (changes.some(row => row.needsHelp)) cue([554,554]);
        else if (changes.some(row => row.status === "Result returned")) cue([494,740]);
      }
      runtime?.announce(text);
    }, 600);
    return () => clearTimeout(timer);
  }, [rows, level, background, sounds]);
  return null;
}
