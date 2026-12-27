import { Search, ListChecks, PenLine, FolderTree, FlaskConical, GitPullRequest } from "lucide-react";
import "./chat.css";

const suggestionIcons = [FolderTree, FlaskConical, GitPullRequest];

export const DRAFT_SUGGESTIONS: ReadonlyArray<string> = [
  "Explain how this project is organised",
  "Find and fix a failing test",
  "Review my uncommitted changes",
];

/** Three starter prompts. A click puts the text into the composer; nothing is sent. */
export function DraftSuggestions({ onPick,personal }: { personal?:boolean; readonly onPick: (text: string) => void }) {
  const choices = personal ? ["Research a topic","Plan my next steps","Help me write a draft"] : DRAFT_SUGGESTIONS;
  return (
    <ul data-empty-chat-backdrop-quiet className="orbit-draft-chips" aria-label="Suggestions">
      {choices.map((text, index) => {
        const Icon = personal ? [Search,ListChecks,PenLine][index] : suggestionIcons[index];
        return (
          <li key={text}>
            <button type="button" className="orbit-draft-chip" onClick={() => onPick(text)}>
              {Icon && <Icon aria-hidden className="mr-1.5 inline size-4 align-text-bottom text-[var(--orbit-live)]" />}
              {text}
            </button>
          </li>
        );
      })}
    </ul>
  );
}
