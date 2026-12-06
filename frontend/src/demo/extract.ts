/** Browser-side reading of submitted files for the demo: PDF text and page images, Word and PowerPoint text. */
import * as pdfjs from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export class Unreadable extends Error {}

export async function pdfText(bytes: Uint8Array): Promise<{ text: string; pages: number }> {
  const task = pdfjs.getDocument({ data: bytes.slice() });
  let doc;
  try { doc = await task.promise; }
  catch (e) {
    if ((e as Error)?.name === "PasswordException") throw new Unreadable("The PDF is password-protected. Remove the password and upload again.");
    throw new Unreadable("The PDF appears to be corrupted and cannot be opened.");
  }
  const parts: string[] = [];
  for (let i = 1; i <= Math.min(doc.numPages, 200); i++) {
    const page = await doc.getPage(i);
    const tc = await page.getTextContent();
    let line = "";
    for (const it of tc.items as any[]) { line += it.str; if (it.hasEOL) { parts.push(line); line = ""; } else line += it.str && !it.str.endsWith(" ") ? " " : ""; }
    if (line.trim()) parts.push(line);
    parts.push("");
  }
  const pages = doc.numPages;
  await task.destroy();
  return { text: parts.join("\n").replace(/[ \t]+\n/g, "\n").trim(), pages };
}

/** Render the first pages of a PDF to PNG blobs, so scanned or handwritten work can be read as images. */
export async function pdfPageImages(bytes: Uint8Array, max = 5): Promise<Blob[]> {
  const task = pdfjs.getDocument({ data: bytes.slice() });
  const doc = await task.promise;
  const out: Blob[] = [];
  for (let i = 1; i <= Math.min(doc.numPages, max); i++) {
    const page = await doc.getPage(i);
    const base = page.getViewport({ scale: 1 });
    const scale = Math.min(2, 1400 / Math.max(base.width, base.height));
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, canvas, viewport } as any).promise;
    out.push(await new Promise<Blob>((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error("render failed"))), "image/png")));
  }
  await task.destroy();
  return out;
}

/** Read one entry out of a ZIP (docx/pptx are ZIPs) using the browser's own deflate support. */
async function zipEntries(bytes: Uint8Array, want: (name: string) => boolean): Promise<Map<string, string>> {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Unreadable("The file is corrupted and cannot be opened.");
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const out = new Map<string, string>();
  const td = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Unreadable("The file is corrupted and cannot be opened.");
    const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
    const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true), off = dv.getUint32(p + 42, true);
    const name = td.decode(bytes.subarray(p + 46, p + 46 + nlen));
    p += 46 + nlen + xlen + clen;
    if (!want(name)) continue;
    const start = off + 30 + dv.getUint16(off + 26, true) + dv.getUint16(off + 28, true);
    const raw = bytes.subarray(start, start + csize);
    let data: Uint8Array;
    if (method === 0) data = raw;
    else if (method === 8) {
      const stream = new Blob([raw.slice()]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
      data = new Uint8Array(await new Response(stream).arrayBuffer());
    } else continue;
    out.set(name, td.decode(data));
  }
  return out;
}

const xmlText = (xml: string, para: RegExp, run: RegExp) =>
  xml.split(para).map((chunk) => Array.from(chunk.matchAll(run), (m) => m[1]).join("")).filter((s) => s.trim())
    .join("\n").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

export async function docxText(bytes: Uint8Array): Promise<string> {
  const files = await zipEntries(bytes, (n) => n === "word/document.xml");
  const xml = files.get("word/document.xml");
  if (!xml) throw new Unreadable("This is not a valid .docx file.");
  return xmlText(xml, /<\/w:p>/, /<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g);
}

export async function pptxText(bytes: Uint8Array): Promise<{ text: string; slides: number }> {
  const files = await zipEntries(bytes, (n) => /^ppt\/slides\/slide\d+\.xml$/.test(n));
  const names = [...files.keys()].sort((a, b) => Number(a.match(/\d+/)![0]) - Number(b.match(/\d+/)![0]));
  return { text: names.map((n) => xmlText(files.get(n)!, /<\/a:p>/, /<a:t>([^<]*)<\/a:t>/g)).join("\n\n"), slides: names.length };
}
