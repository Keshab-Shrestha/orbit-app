import {trackImport} from "../setup/operations";
import {useVoiceActions} from "../voice/voiceActions";
import { useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { useOrbitApi } from "../api";
import { extractStudyFileContent } from "./ragClient";

// Import is a local snapshot. Never invoke the cloud image extractor or
// embedding endpoint when a user picks a directory.
export function FolderImport() {
  const api = useOrbitApi();
  const picker = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const batch=useRef<ReturnType<typeof trackImport> | null>(null);
  function stop() {
    const text=batch.current?.stop() ?? "No active folder import.";
    setStatus(text);
    return text;
  }
  useVoiceActions([
    {phrases:["read folder import"],run:()=>status || "No active folder import."},
    ...(busy ? [{phrases:["stop folder import"],run:stop}] : []),
  ]);
  async function read(files: FileList | null) {
    if (!files?.length || busy || batch.current) return;
    const job=trackImport("Import folder",files.length,"Local · this Mac");
    batch.current=job;
    setBusy(true);
    setStatus("Checking existing notes…");
    let added = 0, skipped = 0;
    try {
      const known = new Set((await api.brain.graph()).nodes.map(node=>node.body));
      let nextYield = performance.now() + 12;
      for (let index=0; index<files.length; index++) {
        if (performance.now() >= nextYield) {
          await new Promise(resolve => window.setTimeout(resolve, 0));
          nextYield = performance.now() + 12;
        }
        if(job.stopping) break;
        const file=files[index]!;
        const report=job.progress(index+1);
        if (report || !index) setStatus(`File ${index+1} of ${files.length} · ${added} notes saved`);
        const path=file.webkitRelativePath || file.name;
        if (!/\.(md|markdown|txt|pdf)$/i.test(path) ||
          path.split("/").some(part=>part.startsWith(".") || part==="node_modules" || part==="target") ||
          file.size>32*1024*1024) { skipped++; continue; }
        try {
          const extracted=await extractStudyFileContent(file,true);
          const text=extracted.body.trim();
          if (!text) {skipped++;continue;}
          const parts=Math.ceil(text.length/40000);
          for(let n=0;n<parts && !job.stopping;n++) {
            const body="Source · "+path.slice(-400)+"\n\n"+text.slice(n*40000,(n+1)*40000);
            if (known.has(body)) continue;
            const title=extracted.title.slice(0,165)+(parts>1?" · "+(n+1)+"/"+parts:"");
            await api.brain.saveNote({title,body,origin:path.slice(-400)+" · "+(n+1)+"/"+parts});
            known.add(body);
            added++;
          }
        } catch { skipped++; }
      }
    } catch { skipped++; }
    setStatus(job.finish(added,skipped));
    batch.current=null;
    setBusy(false);
    if (picker.current) picker.current.value="";
  }
  return <div className="grid justify-items-start gap-2 rounded-(--surface-radius) border bg-card p-3">
    <div className="space-y-1 text-sm leading-relaxed text-muted-foreground">
      <strong className="text-foreground">One-time folder import</strong>
      <p>Copy Markdown, text and readable PDF text from this folder and its subfolders into local notes. Limit 32 MB per file. Use Add source for repeat syncs.</p>
      <p role="status" className="break-all">{status}</p>
    </div>
    <input type="file" multiple className="hidden" ref={picker} {...{webkitdirectory:""}} onChange={e=>void read(e.target.files)} />
    {busy && <Button size="orbit" variant="outline" onClick={stop}>Stop folder import</Button>}
    <Button size="orbit" variant="outline" disabled={busy} onClick={()=>picker.current?.click()}>Import folder</Button>
  </div>;
}
