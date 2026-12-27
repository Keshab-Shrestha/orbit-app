import { useState } from "react";
import { useAliases } from "./agentAliases";
import { useVoiceActions } from "./voiceActions";

export function AgentAliasField({ environment, agents, id }: {
  environment: string; agents: readonly { id: string; name: string }[]; id: string;
}) {
  const { aliases, save } = useAliases(environment);
  const [input, setInput] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const commit = (value: string) => {
    const receipt = save(id, value, agents);
    setMessage(receipt);
    setInput(null);
    return receipt;
  };
  useVoiceActions([
    { phrases: ["set spoken name to"], prefix: "set spoken name to", run: name =>
      name.trim() ? commit(name) : "Provide a spoken name." },
    { phrases: ["reset spoken name"], run: () => commit("") },
  ]);
  return <form className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm"
    onSubmit={event => { event.preventDefault(); commit(input ?? aliases.get(id) ?? ""); }}>
    <label className="flex flex-1 flex-wrap items-center gap-2">Spoken name on this device
      <input className="min-w-0 flex-1 rounded border bg-background px-2 py-1" maxLength={48}
        value={input ?? aliases.get(id) ?? ""} onChange={event => setInput(event.target.value)} />
    </label>
    <button className="underline" type="submit">Save name</button>
    {message && <span role="status" className="w-full">{message}</span>}
  </form>;
}
