import { useState } from "react";

import type { NewReplyDraft, ReplyTone } from "../api";
import { Card } from "../ui";
import { ErrorLine, Field, SelectBox, TextArea, useAction } from "./controls";
import { Button } from "../../components/ui/button";
import { REPLY_TONES } from "./tones";

export const REPLY_SOURCES = ["Telegram", "Mail", "Chat"] as const;

/** Compose a new draft: pick the source, paste the message and its context, pick a tone. */
export function ReplyCompose({ onDraft }: { readonly onDraft: (input: NewReplyDraft) => Promise<unknown> }) {
  const action = useAction();
  const [app, setApp] = useState<string>(REPLY_SOURCES[0]);
  const [tone, setTone] = useState<ReplyTone>("friendly");
  const [message, setMessage] = useState("");
  const blank = message.trim() === "";

  const submit = async () => {
    if (blank) return;
    const ok = await action.run(() => onDraft({ app, message: message.trim(), tone }));
    if (ok) setMessage("");
  };

  return (
    <Card className="flex flex-col gap-3">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Source">
          {(id) => (
            <SelectBox id={id} value={app} onChange={(event) => setApp(event.target.value)}>
              {REPLY_SOURCES.map((source) => (
                <option key={source}>{source}</option>
              ))}
            </SelectBox>
          )}
        </Field>
        <Field label="Tone">
          {(id) => (
            <SelectBox id={id} value={tone} onChange={(event) => setTone(event.target.value as ReplyTone)}>
              {REPLY_TONES.map((candidate) => (
                <option key={candidate} value={candidate}>
                  {candidate}
                </option>
              ))}
            </SelectBox>
          )}
        </Field>
      </div>
      <Field label="Message and context" hint="Paste the message you got. Add earlier lines if they help.">
        {(id) => (
          <TextArea
            id={id}
            rows={4}
            value={message}
            placeholder="Paste the message here"
            onChange={(event) => setMessage(event.target.value)}
          />
        )}
      </Field>
      <ErrorLine>{action.error}</ErrorLine>
      <div>
        <Button size="orbit" variant="default" disabled={blank || action.busy} onClick={() => void submit()}>
          {action.busy ? "Starting..." : "Draft reply"}
        </Button>
      </div>
    </Card>
  );
}
