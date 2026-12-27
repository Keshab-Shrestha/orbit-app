import { useAliases } from "./agentAliases";
import { normalizeSpeech } from "./voiceActions";
import { shortcutSpeech } from "./shortcutActions";
import { useVoiceFeature } from "./features";
import { useLayoutEffect, useState } from "react";
import { VoiceConfirmation } from "./confirmation";
import { useVoiceActions, useVoiceTarget } from "./voiceActions";

export interface DraftTarget {
  environmentId?: string;
  teammates?: readonly {id:string; name:string; status:string}[];
  scope: string;
  label: string;
  prompt: string;
  replace: (expected: string, text: string) => boolean;
  submit: (expected: string, intent?: "background" | "alternate") => boolean;
  background?: "composer.sendBackground" | "composer.sendAndNewThread";
  alternate?: string;
  mode?: string;
}

export function useDraftCommands(target: DraftTarget | null) {
  const { aliases } = useAliases(target?.environmentId ?? null);
  const [confirmation] = useState(() => new VoiceConfirmation());
  const enabled = useVoiceFeature("drafts");
  const revision = enabled && target ? JSON.stringify([target.scope, target.label, target.prompt, target.background, target.alternate, target.mode, target.teammates?.map(a=>[a.id,a.name,a.status,aliases.get(a.id)])]) : null;
  useVoiceTarget(revision);
  useLayoutEffect(() => () => confirmation.cancel(), [confirmation, revision]);
  const change = (text: string) => {
    confirmation.cancel();
    if (!target || !target.replace(target.prompt, text)) return "The draft changed. Review it again.";
    return text ? "Draft in " + target.label + ". " + text : "Draft cleared.";
  };
  useVoiceActions(!target || !revision ? [] : [
    ...(target.teammates?.length?[{
      phrases:["list teammates","read teammate names"],
      run:()=>target.teammates!.map((agent,i)=>[i+1,agent.name,aliases.get(agent.id),agent.status].filter(Boolean).join(". ")).join(". ")+". Say mention teammate number followed by a number."
    }]:[]),
    { phrases:["mention teammate"], prefix:"mention teammate", run: value => {
      const wanted = normalizeSpeech(value);
      if (!wanted) return "Say mention teammate followed by a name.";
      const numbered = wanted.match(/^number (\d+)$/);
      const item = numbered ? target.teammates?.[Number(numbered[1])-1] : undefined;
      const matches = numbered ? (item?[item]:[]) : target.teammates?.filter(agent =>
        [agent.name, aliases.get(agent.id) ?? ""].some(name => normalizeSpeech(name) === wanted)) ?? [];
      if (matches.length > 1) return "Several teammates match. Say list teammates, then mention teammate number followed by its number.";
      const agent = matches[0];
      if (!agent || agent.status === "paused") return "No available teammate with that name.";
      return change(target.prompt + (target.prompt && !/\s$/.test(target.prompt) ? " " : "") + "@" + agent.name + " [" + agent.id + "] ");
    }},
    ...shortcutSpeech["composer.dictation"].map(prefix => ({
      phrases: [prefix], prefix, run: (value: string) => {
        if (!value.trim()) return "Say dictate text followed by the words to add to your draft.";
        return change(target.prompt + (target.prompt && !/\s$/.test(target.prompt) ? " " : "") + value);
      },
    })),
    { phrases: ["read chat draft", "read it back"], run: () =>
      target.prompt ? target.label + ". " + target.prompt : "No text in the chat draft." },
    { phrases: ["draft chat message"], prefix: "draft chat message", run: value =>
      target.prompt ? "Finish your current draft first." : value ? change(value) : "What should I draft?" },
    { phrases: ["change the last sentence"], prefix: "change the last sentence to", run: value => {
      if (!value || !target.prompt) return "Say change the last sentence to, followed by the replacement.";
      const start = Array.from(target.prompt.trimEnd().matchAll(/[.!?]\s+|\n+/g)).at(-1);
      return change(target.prompt.slice(0, start ? start.index + start[0].length : 0) + value);
    } },
    ...([target.background, target.alternate ? "composer.sendAlternate" : undefined] as const).flatMap(id => {
      if (!id) return [];
      const alternate = id === "composer.sendAlternate";
      const effect = alternate ? target.alternate : id === "composer.sendBackground"
        ? "Start in the background" : "Send and open a new chat";
      const confirm = alternate ? "confirm alternate send" : "confirm background send";
      return [
        { phrases: shortcutSpeech[id], run: () => {
          if (!target.prompt.trim() || target.prompt.trimStart().startsWith("/")) return "Review the composer first.";
          confirmation.request(id + revision);
          return effect + ". " + target.label + ". " + target.prompt + ". Say " + confirm + " or cancel chat send.";
        } },
        { phrases: [confirm], run: () => {
          if (!confirmation.consume(id + revision)) return "Preview this send again.";
          return target.submit(target.prompt, alternate ? "alternate" : "background")
            ? "Send requested in " + target.label : "Send blocked. Check the composer.";
        } },
      ];
    }),
    { phrases: ["send chat draft"], run: () => {
      if (!target.prompt.trim() || target.prompt.trimStart().startsWith("/")) return "Review the composer first.";
      confirmation.request("send" + revision);
      return (target.mode ? target.mode + ". " : "") + "Send to " + target.label + ". " + target.prompt + ". Say confirm chat send or cancel chat send.";
    } },
    { phrases: ["confirm chat send"], run: () => {
      if (!confirmation.consume("send" + revision)) return "Review the draft with send chat draft first.";
      return target.submit(target.prompt) ? "Send requested in " + target.label : "Send blocked. Check the composer.";
    } },
    { phrases: ["cancel the draft", "clear chat draft"], run: () => {
      confirmation.request("clear" + revision);
      return "Clear the text in " + target.label + "? Say confirm clear draft or keep draft.";
    } },
    { phrases: ["confirm clear draft"], run: () => confirmation.consume("clear" + revision)
      ? change("") : "Review with clear chat draft first." },
    { phrases: ["keep draft", "cancel chat send"], run: () => { confirmation.cancel(); return "Draft kept."; } },
  ]);
}
