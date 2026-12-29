import {beginOperation} from "../setup/operations";
import {noteExecution} from "../setup/assignments";
import {macDesktop} from "../../lib/macDefaults";
import {trackRequest} from "../api/requestActivity";
/**
 * Multimodal Study RAG helpers:
 * - Reads `.md`, `.markdown`, `.txt` directly
 * - Extracts `.pdf` text locally via `pdfjs-dist` (with AI vision fallback for scanned PDFs)
 * - Extracts `.png`, `.jpg`, `.jpeg`, `.webp` via Sidecar AI (`/api/rag/extract`)
 * - Generates neural embeddings via `/api/rag/embed`
 * - Answers grounded cited questions via `/api/rag/ask`
 */

export interface ExtractResponse {
  readonly ok: boolean;
  readonly text?: string;
  readonly model?: string;
  readonly provider?: string;
  readonly error?: string;
}

export interface EmbedResponse {
  readonly available: boolean;
  readonly vectors: ReadonlyArray<ReadonlyArray<number>>;
  readonly model: string;
  readonly totalTokens: number;
}

export interface AskResponse {
  readonly ok: boolean;
  readonly answer?: string;
  readonly model?: string;
  readonly provider?: string;
  readonly error?: string;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export async function extractStudyFileContent(file: File, wholeDocument = false,vision?:"openrouter"|"openai"): Promise<{
  readonly title: string;
  readonly body: string;
  readonly method: string;
}> {
  const name = file.name;
  const lower = name.toLowerCase();
  const title = name.replace(/\.[^/.]+$/, "").trim() || name;

  if (lower.endsWith(".md") || lower.endsWith(".markdown") || lower.endsWith(".txt")) {
    return { title, body: (await file.text()).replace(/\r\n?/g, "\n"), method: "text" };
  }

  if (lower.endsWith(".pdf")) {
    const pdfjs = await import("pdfjs-dist");
    pdfjs.GlobalWorkerOptions.workerSrc = (await import("pdfjs-dist/build/pdf.worker.min.mjs?url")).default;
    const buf = new Uint8Array(await file.arrayBuffer());
    const loadingTask = pdfjs.getDocument({ data: buf });
    let pageCount = 0;
    const pages: string[] = [];
    try {
      const doc = await loadingTask.promise;
      pageCount = doc.numPages;
      const maxPages = wholeDocument ? doc.numPages : Math.min(doc.numPages, 40);
      for (let p = 1; p <= maxPages; p++) {
        const page = await doc.getPage(p);
        const content = await page.getTextContent();
        const line = content.items
          .map((item) => ("str" in item ? item.str : ""))
          .join(" ")
          .replace(/\s+/g, " ")
          .trim();
        if (line) pages.push(`## Page ${p}\n${line}`);
      }
    } finally { await loadingTask.destroy(); }
    const extracted = pages.join("\n\n").trim();
    if (extracted.length >= (wholeDocument ? 1 : 40)) {
      return { title, body: extracted, method: `pdfjs (${pageCount} pages)` };
    }
    throw new Error(`"${name}" appears to be a scanned PDF with no selectable text layer.`);
  }

  if (
    lower.endsWith(".png") ||
    lower.endsWith(".jpg") ||
    lower.endsWith(".jpeg") ||
    lower.endsWith(".webp")
  ) {
    if(wholeDocument&&!vision)throw Error("Image extraction requires approval.");
    const buf = await file.arrayBuffer();
    const res = await trackRequest("POST","/brain/image",()=>fetch("/api/rag/extract", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        approved:vision,
        fileName: name,
        mimeType: file.type || "image/png",
        dataBase64: arrayBufferToBase64(buf),
      }),
    }));
    const data = (await res.json()) as ExtractResponse;
    if (!res.ok || !data.ok || !data.text) {
      throw new Error(data.error ?? `AI vision extraction failed for ${name}`);
    }
    return {
      title,
      body: `> Extracted from ${name} via ${data.provider ?? "AI"} (${data.model ?? "vision"})\n\n${data.text}`,
      method: `vision:${data.model ?? "ai"}`,
    };
  }

  throw new Error(`Unsupported file type: ${name}`);
}

/** What every call gives when no vector is made: the local search runs without one. */
export const LOCAL_EMBED_RESPONSE: EmbedResponse = { available: false, vectors: [], model: "local-hybrid-256d", totalTokens: 0 };

/**
 * Neural vectors from a cloud provider (OpenRouter or OpenAI, with the owner's key). ADR-118: this sends the texts out of this Mac, so it
 * runs only when `cloud` is true, which is the owner's switch. With `cloud` false nothing is sent and the local search is used.
 */
export async function embedTexts(texts: ReadonlyArray<string>, options: { readonly cloud: boolean }): Promise<EmbedResponse> {
  if (!options.cloud || texts.length === 0) {
    return LOCAL_EMBED_RESPONSE;
  }
  try {
    const res = await fetch("/api/rag/embed", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ texts }),
    });
    if (!res.ok) {
      return { available: false, vectors: [], model: "local-hybrid-256d", totalTokens: 0 };
    }
    return (await res.json()) as EmbedResponse;
  } catch {
    return { available: false, vectors: [], model: "local-hybrid-256d", totalTokens: 0 };
  }
}

export async function askRagQuestion(input: {
  readonly question: string;
  readonly contextBlock: string;
  readonly provider?: string;
  readonly model?:string;
  readonly approved?:string;
},signal?:AbortSignal): Promise<AskResponse> {
  const path=!input.contextBlock?"/setup/test":input.provider==="ollama"?"/brain/answer/local":"/brain/answer/cloud";
  const controller=new AbortController();
  const combined=signal?AbortSignal.any([controller.signal,signal]):controller.signal;
  const finish=macDesktop?beginOperation(input.contextBlock?"Memory":"Setup",input.contextBlock?"Answer from notes":"Local model request",input.provider==="ollama"?"Local · Ollama":"Cloud · "+input.provider,controller):null;
  try{
  return await trackRequest("POST",path,async()=>{
  const res = await fetch("/api/rag/ask", {
    signal:combined,
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  const result=(await res.json()) as AskResponse;
  if(finish?.(result.ok?"Completed":"Failed",result.ok?"Reported model · "+(result.model??"unknown"):"Check the selected provider.")&&result.ok)noteExecution(input.contextBlock?"Memory":"Local practice",input.provider??"Unknown",input.model??"Provider default",result.model);
  return result;
  });
  }catch(cause){
   finish?.(combined.aborted?"Cancelled":"Interrupted",combined.aborted?"Stopped waiting for answer":"Connection interrupted.");
   throw cause;
  }
}
