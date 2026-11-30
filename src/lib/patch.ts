/**
 * A small, dependency-free patch engine.
 *
 * It understands the two shapes a model is likely to produce when asked to change a file:
 *
 *  1. Exact-match edits – `[{ find, replace }]` – which are the safest because they fail loudly
 *     when the target text is missing instead of silently mangling the file.
 *  2. A unified diff – the standard `diff -u` format.
 *
 * It can also render a unified diff of any change, which is what the user sees in the
 * approval prompt before a patch is applied.
 */

export type Edit = { find: string; replace: string; all?: boolean };

/* -------------------------------------------------------------------------- */
/*                             unified diff parsing                            */
/* -------------------------------------------------------------------------- */

type Hunk = { oldStart: number; oldCount: number; newStart: number; newCount: number; lines: string[] };

/** Parse a unified diff into hunks. Throws when the diff is malformed. */
export function parseUnifiedDiff(diff: string): { header: string[]; hunks: Hunk[] } {
  const lines = diff.replace(/\r\n/g, "\n").split("\n");
  const header: string[] = [];
  const hunks: Hunk[] = [];
  let i = 0;
  while (i < lines.length && !lines[i].startsWith("@@")) {
    if (lines[i].startsWith("---") || lines[i].startsWith("+++")) { header.push(lines[i]); i++; continue; }
    if (lines[i].trim()) header.push(lines[i]);
    i++;
  }
  while (i < lines.length) {
    const m = lines[i].match(/^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@/);
    if (!m) {
      i++;
      continue;
    }
    const h: Hunk = {
      oldStart: Number(m[1]),
      oldCount: m[2] === undefined ? 1 : Number(m[2]),
      newStart: Number(m[3]),
      newCount: m[4] === undefined ? 1 : Number(m[4]),
      lines: [],
    };
    i++;
    while (i < lines.length) {
      const l = lines[i];
      if (l.startsWith("@@")) break;
      if (l === "\\ No newline at end of file") {
        i++;
        continue;
      }
      if (l.startsWith("+") || l.startsWith("-") || l.startsWith(" ") || l === "") {
        h.lines.push(l);
        i++;
        continue;
      }
      break;
    }
    hunks.push(h);
  }
  if (!hunks.length) throw new Error("The diff contains no hunks.");
  return { header, hunks };
}

/** Apply a unified diff to a string. Throws when a hunk does not match the source. */
export function applyUnifiedDiff(original: string, diff: string): string {
  const src = original.replace(/\r\n/g, "\n");
  const srcLines = src.length ? src.split("\n") : [];
  const { hunks } = parseUnifiedDiff(diff);

  // Work on the source line array, applying hunks from the bottom up so earlier offsets stay valid.
  const out = srcLines.slice();
  for (const h of hunks.slice().reverse()) {
    const oldLines: string[] = [];
    const newLines: string[] = [];
    for (const l of h.lines) {
      if (l.startsWith("-")) oldLines.push(l.slice(1));
      else if (l.startsWith("+")) newLines.push(l.slice(1));
      else oldLines.push(l.slice(1)), newLines.push(l.slice(1));
    }
    // Locate the hunk. Prefer the recorded line number, fall back to a search when it moved.
    let at = Math.max(0, h.oldStart - 1);
    const matches = (idx: number) => {
      if (idx < 0 || idx + oldLines.length > out.length) return false;
      return oldLines.every((l, k) => out[idx + k] === l);
    };
    if (!matches(at)) {
      const limit = Math.min(out.length, at + 200);
      let found = -1;
      for (let k = at; k <= limit; k++) {
        if (matches(k)) {
          found = k;
          break;
        }
      }
      if (found < 0) {
        for (let k = 0; k <= Math.min(out.length, 200); k++) {
          if (matches(k)) {
            found = k;
            break;
          }
        }
      }
      if (found < 0) throw new Error(`The patch does not match the file around line ${h.oldStart}.`);
      at = found;
    }
    out.splice(at, oldLines.length, ...newLines);
  }
  return out.join("\n");
}

/* -------------------------------------------------------------------------- */
/*                              exact-match edits                              */
/* -------------------------------------------------------------------------- */

export function applyEdits(original: string, edits: Edit[]): { ok: boolean; content: string; applied: number; error?: string } {
  let content = original.replace(/\r\n/g, "\n");
  let applied = 0;
  for (const e of edits) {
    const find = String(e.find ?? "");
    const replace = String(e.replace ?? "");
    if (!find) return { ok: false, content, applied, error: "An edit had an empty 'find' string." };
    if (!content.includes(find)) {
      return { ok: false, content, applied, error: `The text to replace was not found: ${JSON.stringify(find.slice(0, 80))}` };
    }
    if (e.all) {
      const parts = content.split(find);
      applied += parts.length - 1;
      content = parts.join(replace);
    } else {
      const at = content.indexOf(find);
      content = content.slice(0, at) + replace + content.slice(at + find.length);
      applied++;
    }
  }
  return { ok: true, content, applied };
}

/* -------------------------------------------------------------------------- */
/*                                 diffing                                     */
/* -------------------------------------------------------------------------- */

/**
 * Produce a unified diff between two texts using a classic LCS over lines.
 *
 * The result is the same `diff -u` shape a developer expects, so it can be pasted straight
 * into a pull request or read in an approval dialog.
 */
export function diffLines(a: string, b: string, filename = "file"): string {
  const A = (a ?? "").replace(/\r\n/g, "\n").split("\n");
  const B = (b ?? "").replace(/\r\n/g, "\n").split("\n");

  // Trim the common prefix/suffix – most edits touch a small part of a large file.
  let start = 0;
  while (start < A.length && start < B.length && A[start] === B[start]) start++;
  let endA = A.length;
  let endB = B.length;
  while (endA > start && endB > start && A[endA - 1] === B[endB - 1]) {
    endA--;
    endB--;
  }

  const midA = A.slice(start, endA);
  const midB = B.slice(start, endB);

  const ops = lcsDiff(midA, midB);

  const header = [`--- a/${filename}`, `+++ b/${filename}`];
  const body: string[] = [];

  // Number every line in the source and target so a hunk can carry accurate @@ headers.
  let oldNo = start + 1;
  let newNo = start + 1;
  const full: { kind: " " | "-" | "+"; text: string; oldNo: number; newNo: number }[] = [];
  for (const op of ops) {
    if (op.kind === "=") {
      full.push({ kind: " ", text: op.text, oldNo: oldNo++, newNo: newNo++ });
    } else if (op.kind === "-") {
      full.push({ kind: "-", text: op.text, oldNo: oldNo++, newNo });
    } else {
      full.push({ kind: "+", text: op.text, oldNo, newNo: newNo++ });
    }
  }

  // Group the changes into hunks with three lines of context on either side.
  const CONTEXT = 3;
  const hunks: { oldStart: number; oldCount: number; newStart: number; newCount: number; lines: string[] }[] = [];
  const changedIdx = full.map((x, i) => (x.kind === " " ? -1 : i)).filter((i) => i >= 0);

  if (changedIdx.length) {
    let groupStart = Math.max(0, changedIdx[0] - CONTEXT);
    let groupEnd = Math.min(full.length, changedIdx[0] + CONTEXT + 1);
    for (let k = 1; k < changedIdx.length; k++) {
      const idx = changedIdx[k];
      const prev = changedIdx[k - 1];
      // Close the group when the gap is too wide to share context.
      if (idx - prev > CONTEXT * 2) {
        hunks.push(makeHunk(full.slice(groupStart, groupEnd)));
        groupStart = Math.max(0, idx - CONTEXT);
        groupEnd = Math.min(full.length, idx + CONTEXT + 1);
      } else {
        groupEnd = Math.min(full.length, Math.max(groupEnd, idx + CONTEXT + 1));
      }
    }
    hunks.push(makeHunk(full.slice(groupStart, groupEnd)));
  }

  if (!hunks.length) return "";

  for (const hh of hunks) {
    body.push(`@@ -${hh.oldStart},${hh.oldCount} +${hh.newStart},${hh.newCount} @@`);
    body.push(...hh.lines);
  }

  return [...header, ...body].join("\n");
}

function makeHunk(slice: { kind: " " | "-" | "+"; text: string; oldNo: number; newNo: number }[]) {
  return {
    oldStart: slice[0].oldNo,
    oldCount: slice.filter((x) => x.kind !== "+").length,
    newStart: slice[0].newNo,
    newCount: slice.filter((x) => x.kind !== "-").length,
    lines: slice.map((x) => x.kind + x.text),
  };
}

type Op = { kind: "=" | "-" | "+"; text: string };

/** Classic LCS diff over two line arrays. */
function lcsDiff(a: string[], b: string[]): Op[] {
  const n = a.length;
  const m = b.length;
  // Guard against pathological memory use on very large files.
  if (n * m > 4_000_000) return [...a.map((x) => ({ kind: "-" as const, text: x })), ...b.map((x) => ({ kind: "+" as const, text: x }))];

  // Trim the common prefix/suffix again inside the midsection.
  let pre = 0;
  while (pre < n && pre < m && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < n - pre && suf < m - pre && a[n - 1 - suf] === b[m - 1 - suf]) suf++;

  const A = a.slice(pre, n - suf);
  const B = b.slice(pre, m - suf);

  const dp: number[][] = Array.from({ length: A.length + 1 }, () => new Array(B.length + 1).fill(0));
  for (let i = A.length - 1; i >= 0; i--) {
    for (let j = B.length - 1; j >= 0; j--) {
      dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const ops: Op[] = [];
  for (let k = 0; k < pre; k++) ops.push({ kind: "=", text: a[k] });
  let i = 0;
  let j = 0;
  while (i < A.length && j < B.length) {
    if (A[i] === B[j]) {
      ops.push({ kind: "=", text: A[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      ops.push({ kind: "-", text: A[i] });
      i++;
    } else {
      ops.push({ kind: "+", text: B[j] });
      j++;
    }
  }
  while (i < A.length) ops.push({ kind: "-", text: A[i++] });
  while (j < B.length) ops.push({ kind: "+", text: B[j++] });
  for (let k = 0; k < suf; k++) ops.push({ kind: "=", text: a[n - suf + k] });
  return ops;
}

/* -------------------------------------------------------------------------- */
/*                              summary helpers                                */
/* -------------------------------------------------------------------------- */

export type DiffStats = { added: number; removed: number; hunks: number };

export function diffStats(diff: string): DiffStats {
  let added = 0;
  let removed = 0;
  let hunks = 0;
  for (const l of diff.split("\n")) {
    if (l.startsWith("@@")) hunks++;
    else if (l.startsWith("+") && !l.startsWith("+++")) added++;
    else if (l.startsWith("-") && !l.startsWith("---")) removed++;
  }
  return { added, removed, hunks };
}

/** Render a diff for the terminal / approval dialog. */
export function renderDiff(diff: string): string {
  const out: string[] = [];
  for (const l of diff.split("\n")) {
    if (l.startsWith("+++") || l.startsWith("---")) continue;
    if (l.startsWith("@@")) out.push(l);
    else if (l.startsWith("+")) out.push(`\x1b[32m${l}\x1b[0m`);
    else if (l.startsWith("-")) out.push(`\x1b[31m${l}\x1b[0m`);
    else out.push(l);
  }
  return out.join("\n");
}
