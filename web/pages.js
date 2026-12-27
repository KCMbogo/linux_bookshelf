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
