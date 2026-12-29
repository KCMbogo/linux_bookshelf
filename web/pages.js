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

// The line of print nearest to a point, both as fractions of the drawn page. The answer is in the PDF's own
// points, so it stays on its line at any size. Pages without readable text get a band where you pointed.
export async function lineAt(id, n, fx, fy, drawn) {
  const words = await fetch(`/book/${id}/words/${n}`).then(r => r.json()), { s, ox, oy } = drawn.place, { width: W, height: H } = drawn.canvas;
  const x = (fx * W - ox) / s, y = (fy * H - oy) / s, mid = w => (w[1] + w[3]) / 2, tall = w => w[3] - w[1];
  const aside = w => Math.max(0, w[0] - x, x - w[2]), far = w => Math.abs(mid(w) - y) + aside(w) * .03;      // height decides, so the space beside a short line counts as that line
  const near = words.reduce((a, b) => !a || far(b) < far(a) ? b : a, null);
  if (!near || Math.abs(mid(near) - y) > 2.5 * tall(near)) {
    const h = H / s / 90;
    return { page: n, box: [.1 * W / s - ox / s, y - h, .9 * W / s - ox / s, y + h], text: "" };
  }
  const row = words.filter(w => Math.abs(mid(w) - mid(near)) < tall(near) * .45 && tall(w) < tall(near) * 1.8).sort((a, b) => a[0] - b[0]);
  let from = row.indexOf(row.reduce((a, b) => aside(b) < aside(a) ? b : a)), to = from;
  const joined = (a, b) => b[0] - a[2] < tall(near) * 2.5;      // a wider gap is another column
  while (from > 0 && joined(row[from - 1], row[from])) from--;
  while (to < row.length - 1 && joined(row[to], row[to + 1])) to++;
  const line = row.slice(from, to + 1), edge = (k, pick) => pick(...line.map(w => w[k]));
  return { page: n, box: [edge(0, Math.min), edge(1, Math.min), edge(2, Math.max), edge(3, Math.max)].map(v => +v.toFixed(2)), text: line.map(w => w[4]).join(" ").slice(0, 90) };
}

// Boxes around each match on a page, as fractions of the drawn page.
export async function findOnPage(id, n, query, drawn) {
  const words = await fetch(`/book/${id}/words/${n}`).then(r => r.json());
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
