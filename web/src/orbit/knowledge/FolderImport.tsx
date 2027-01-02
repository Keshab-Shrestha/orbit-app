import { computerName } from "../../lib/macDefaults";
import { sourceChunks, type SourceChunk } from "./importChunks";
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
    const job=trackImport("Import folder",files.length,`Local · this ${computerName}`);
    batch.current=job;
    setBusy(true);
    setStatus("Reading files…");
    let added = 0, skipped = 0, issues = 0;
    try {
      const saveBatch = api.brain.importChunks;
      const known = saveBatch ? null : new Set((await api.brain.graph()).nodes.map(node => node.body));
      const encoder = new TextEncoder();
      let pending: SourceChunk[] = [];
      let bytes = 0;
      async function save(chunks: SourceChunk[]): Promise<void> {
        if (!chunks.length || job.stopping) return;
        try {
          if (saveBatch) added += (await saveBatch(chunks)).saved;
          else {
            const chunk = chunks[0]!;
            if (known?.has(chunk.body)) return;
            await api.brain.saveNote(chunk);
            known?.add(chunk.body);
            added += 1;
          }
        } catch {
          if (chunks.length === 1) { issues += 1; return; }
          const mid = Math.floor(chunks.length / 2);
          await save(chunks.slice(0, mid));
          await save(chunks.slice(mid));
        }
      }
      async function flush() {
        const group = pending;
        pending = [];
        bytes = 0;
        await save(group);
      }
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
          for (const chunk of sourceChunks(path, extracted.title, text)) {
            if (job.stopping) break;
            const size = encoder.encode(JSON.stringify(chunk)).length + 1;
            if (bytes + size > 384 * 1024) await flush();
            if (job.stopping) break;
            pending.push(chunk);
            bytes += size;
            if (!saveBatch || pending.length === 64) await flush();
          }
        } catch { issues += 1; }
      }
      await flush();
    } catch { issues += 1; }
    setStatus(job.finish(added, issues, skipped));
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
