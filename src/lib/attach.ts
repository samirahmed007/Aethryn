"use client";
import type { Attachment } from "@/components/PlaygroundParts";

const TEXT_EXT = /\.(txt|md|markdown|json|jsonl|csv|tsv|xml|html?|css|scss|less|js|jsx|ts|tsx|mjs|cjs|py|rb|go|rs|java|kt|c|h|cpp|hpp|cs|php|swift|sh|bash|zsh|ps1|bat|sql|yaml|yml|toml|ini|cfg|conf|env|log|vue|svelte|dart|lua|r|scala|gradle|tex|rst|diff|patch|gitignore|lock|svg)$/i;
const MAX_TEXT = 6_000_000;

const readDataUrl = (f: Blob) => new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => rej(r.error); r.readAsDataURL(f); });

async function imageData(file: File): Promise<string> {
  try {
    const bmp = await createImageBitmap(file);
    const max = 1800;
    if (Math.max(bmp.width, bmp.height) <= max && file.size < 3_000_000) return await readDataUrl(file);
    const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * k);
    c.height = Math.round(bmp.height * k);
    c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
    return c.toDataURL("image/jpeg", 0.9);
  } catch {
    return readDataUrl(file);
  }
}

export async function uploadToWorkspace(file: File | Blob, name: string): Promise<string | undefined> {
  try {
    const fd = new FormData();
    fd.set("dir", "uploads");
    fd.append("files", file, name);
    const r = await fetch("/api/workspace/upload", { method: "POST", body: fd });
    if (!r.ok) return undefined;
    return (await r.json()).files?.[0]?.path;
  } catch {
    return undefined;
  }
}

export async function processFile(file: File): Promise<Attachment> {
  const base = { name: file.name || "pasted-file", type: file.type, size: file.size };
  const wsPath = uploadToWorkspace(file, base.name);
  if (file.type.startsWith("image/")) {
    const dataUrl = await imageData(file);
    return { ...base, kind: "image", dataUrl, workspacePath: await wsPath };
  }
  if (/\.zip$/i.test(file.name) || file.type === "application/zip" || file.type === "application/x-zip-compressed") {
    try {
      const JSZip = (await import("jszip")).default;
      const zip = await JSZip.loadAsync(file);
      const entries = Object.values(zip.files).filter((e) => !e.dir && !/(^|\/)(node_modules|\.git|__pycache__)\//.test(e.name));
      let total = 0;
      let skipped = 0;
      const parts: string[] = [`ZIP archive "${file.name}" – ${entries.length} files:\n` + entries.map((e) => `- ${e.name}`).join("\n")];
      for (const e of entries) {
        if (!TEXT_EXT.test(e.name)) { skipped++; continue; }
        const bytes = await e.async("uint8array");
        if (bytes.length > 1_000_000 || total + bytes.length > 8_000_000) { skipped++; continue; }
        if (bytes.subarray(0, 4000).includes(0)) { skipped++; continue; }
        total += bytes.length;
        parts.push(`\n=== ${e.name} ===\n${new TextDecoder().decode(bytes)}`);
      }
      return { ...base, kind: "archive", text: parts.join("\n"), workspacePath: await wsPath, note: `${entries.length} files${skipped ? ` · ${skipped} not inlined` : ""}` };
    } catch {
      return { ...base, kind: "archive", workspacePath: await wsPath, note: "unreadable archive" };
    }
  }
  const looksText = file.type.startsWith("text/") || /json|xml|javascript|yaml|csv|x-sh/.test(file.type) || TEXT_EXT.test(file.name);
  if (looksText && file.size <= MAX_TEXT) {
    const buf = new Uint8Array(await file.arrayBuffer());
    if (!buf.subarray(0, 4000).includes(0)) return { ...base, kind: "text", text: new TextDecoder().decode(buf), workspacePath: await wsPath };
  }
  const p = await wsPath;
  return { ...base, kind: "file", workspacePath: p, note: p ? "saved to workspace" : "not readable" };
}
