// Hands page drawing to background workers, and finds words on a page.
const jobs = new Map();
let next = 0;
const crew = [0, 1, 2].map(() => {
  const w = new Worker("/page-worker.js");
  w.onmessage = ({ data }) => { const j = jobs.get(data.job); jobs.delete(data.job); data.error ? j.no(new Error(data.error)) : j.ok(data); };
  return w;
});

export async function drawPage(id, n, width, height, layout, theme) {
  const job = ++next;
  const { bitmap, kind, place } = await new Promise((ok, no) => {
    jobs.set(job, { ok, no });
    crew[job % crew.length].postMessage({ job, id, n, width, height, layout, theme });
  });
  const canvas = document.createElement("canvas");
  canvas.width = width; canvas.height = height;
  canvas.getContext("bitmaprenderer").transferFromImageBitmap(bitmap);
  return { canvas, kind, place };
}

export const fold = s => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[‘’`]/g, "'").replace(/[“”]/g, '"');

// ---------- words, lines and sentences. Places are in the PDF's own points, so they hold at any size. ----------

const kept = new Map();
export function wordsOn(id, n) {
  const key = `${id}/${n}`;
  if (!kept.has(key)) {
    kept.set(key, fetch(`/book/${id}/words/${n}`).then(r => { if (!r.ok) throw new Error(r.status); return r.json(); }).catch(e => { kept.delete(key); throw e; }));
    if (kept.size > 40) kept.delete(kept.keys().next().value);
  }
  return kept.get(key);
}

const mid = w => (w[1] + w[3]) / 2, tall = w => w[3] - w[1];
const sameLine = (a, b) => Math.abs(mid(a) - mid(b)) < Math.max(tall(a), tall(b)) * .45;

// Which word is nearest. Height decides first, so the space beside a short line counts as that line.
export function wordAt(words, x, y) {
  const aside = w => Math.max(0, w[0] - x, x - w[2]), far = w => Math.abs(mid(w) - y) + aside(w) * .03;
  const near = words.reduce((a, b) => !a || far(b) < far(a) ? b : a, null);
  if (!near) return -1;
  return words.indexOf(words.filter(w => Math.abs(mid(w) - mid(near)) < tall(near) * .45).reduce((a, b) => aside(b) < aside(a) ? b : a));
}

// The line of print at a point. Pages without readable text get a band where you pointed.
export function lineAt(words, n, x, y, drawn) {
  const { s, ox } = drawn.place, W = drawn.canvas.width, near = words[wordAt(words, x, y)];
  if (!near || Math.abs(mid(near) - y) > 2.5 * tall(near)) {
    const h = drawn.canvas.height / s / 90;
    return { page: n, box: [(.1 * W - ox) / s, y - h, (.9 * W - ox) / s, y + h], text: "" };
  }
  const row = words.filter(w => Math.abs(mid(w) - mid(near)) < tall(near) * .45 && tall(w) < tall(near) * 1.8).sort((a, b) => a[0] - b[0]);
  let from = row.indexOf(near), to = from;
  const joined = (a, b) => b[0] - a[2] < tall(near) * 2.5;      // a wider gap is another column
  while (from > 0 && joined(row[from - 1], row[from])) from--;
  while (to < row.length - 1 && joined(row[to], row[to + 1])) to++;
  const line = row.slice(from, to + 1), edge = (k, pick) => pick(...line.map(w => w[k]));
  return { page: n, box: [edge(0, Math.min), edge(1, Math.min), edge(2, Math.max), edge(3, Math.max)].map(v => +v.toFixed(2)), text: line.map(w => w[4]).join(" ").slice(0, 90) };
}

const SHORT = /^[("“‘[]*(mr|mrs|ms|dr|prof|st|jr|sr|vs|etc|e\.g|i\.e|cf|no|vol|ch|p|pp|fig|ed|inc|co|corp|ltd|u\.s|u\.k|[a-z])\.$/i;
const BULLET = /^[•●○▪■◦‣∙·]$/;
const closes = t => /[.!?…]["”’)\]]*$/.test(t) && !SHORT.test(t) || /[a-z][.!?]["”’)\]]*\d{1,3}$/.test(t);      // the digits are a footnote number

// Which line each word is on, with each line's usual height and middle. Single words vary too much in scans.
const median = v => v.sort((a, b) => a - b)[v.length >> 1];
function linesOf(words) {
  const rows = [], of = words.map((w, i) => { if (!i || !sameLine(words[i - 1], w) || w[0] < words[i - 1][0]) rows.push([]); rows.at(-1).push(w); return rows.length - 1; });
  const lines = rows.map(r => ({ mid: median(r.map(mid)), tall: median(r.map(tall)) }));
  const steps = lines.slice(1).map((l, i) => l.mid - lines[i].mid).filter(v => v > 0);
  return { of, lines, step: steps.length ? median(steps) : Infinity };
}

// The first and last word of the sentence around word i. A new paragraph or a heading also ends a sentence.
export function sentenceAt(words, i) {
  const { of, lines, step } = linesOf(words);
  const ends = k => {
    const a = words[k], b = words[k + 1];
    if (!b || BULLET.test(a[4]) || BULLET.test(b[4])) return true;      // each point of a list stands alone
    if (of[k] !== of[k + 1] && /^\(?\d{1,2}[.)]$/.test(b[4])) return true;
    if (closes(a[4]) && !/^[a-z]/.test(b[4])) return true;
    const l = lines[of[k]], m = lines[of[k + 1]], gap = m.mid - l.mid;
    return l !== m && (gap > step * 1.45 || gap < -3 * l.tall || Math.max(l.tall, m.tall) > Math.min(l.tall, m.tall) * 1.4);
  };
  while (BULLET.test(words[i][4]) && words[i + 1]) i++;
  let from = i, to = i;
  while (from > 0 && !ends(from - 1)) from--;
  while (!ends(to)) to++;
  return [from, to];
}

// One box for each line from word a to word b.
export function boxesOf(words, a, b) {
  const lines = [];
  let last;
  for (const w of words.slice(a, b + 1)) {
    const l = lines.at(-1);
    if (l && sameLine(last, w) && w[0] >= last[0]) { l[1] = Math.min(l[1], w[1]); l[2] = Math.max(l[2], w[2]); l[3] = Math.max(l[3], w[3]); } else lines.push(w.slice(0, 4));
    last = w;
  }
  lines.forEach((l, i) => { const next = lines[i + 1]; if (next && next[1] < l[3] && next[3] > l[3]) l[3] = next[1] = (l[3] + next[1]) / 2; });      // no darker stripe where lines meet
  return lines.map(l => l.map(v => +v.toFixed(2)));
}
export function textOf(words, a, b) {
  let out = "";
  for (let i = a; i <= b; i++) {
    const t = words[i][4], next = words[i + 1];
    if (i < b && /\w[-‐\u00ad]$/.test(t) && !sameLine(words[i], next) && /^[a-z]/.test(next[4])) out += t.slice(0, -1); else out += t + " ";
  }
  return out.trim().slice(0, 4000);
}

// Boxes around each match on a page, as fractions of the drawn page.
export async function findOnPage(id, n, query, drawn) {
  const words = await wordsOn(id, n);
  let text = "";
  const spans = words.map(w => { const t = fold(w[4]), from = text.length; text += t + " "; return [from, from + t.length, w]; });
  const boxes = [], q = fold(query).replace(/\s+/g, " ").trim(), { s, ox, oy } = drawn.place, { width: W, height: H } = drawn.canvas;
  for (let at = q ? text.indexOf(q) : -1; at >= 0; at = text.indexOf(q, at + q.length)) {
    for (const [a, b, [x0, y0, x1, y1]] of spans) {
      const from = Math.max(a, at), to = Math.min(b, at + q.length);
      if (from >= to) continue;
      const per = (x1 - x0) / (b - a);
      boxes.push([((x0 + per * (from - a)) * s + ox) / W, (y0 * s + oy) / H, per * (to - from) * s / W, (y1 - y0) * s / H]);
    }
  }
  return boxes;
}
