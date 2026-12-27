// Background worker: turns a raw PDF page into a clean book page with even paper, crisp ink and steady margins.
const THEMES = {
  paper: { page: [250, 245, 234], ink: [32, 28, 26] },
  sepia: { page: [240, 222, 188], ink: [58, 40, 24] },
  night: { page: [25, 25, 27], ink: [203, 196, 182] },
};
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

// A page whose surface is mostly one bright colour is text; anything else is a cover or picture.
function survey(d, w, h) {
  const hist = new Uint32Array(256);
  let total = 0;
  for (let i = 0; i < d.length; i += 28) { hist[(d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8]++; total++; }
  let paper = 0, best = -1;
  for (let v = 0; v < 256; v++) {
    let s = 0;
    for (let k = Math.max(0, v - 6); k <= Math.min(255, v + 6); k++) s += hist[k];
    if (s >= best) { best = s; paper = v; }
  }
  let near = 0;
  for (let v = Math.max(0, paper - 28); v < 256; v++) near += hist[v];
  return { text: paper >= 115 && near / total >= .55, paper, digital: paper >= 247 && hist[255] / total > .5 };
}

// Scanned paper is tinted and unevenly lit. Estimate its colour across a coarse grid.
function paperGrid(d, w, h, paper) {
  const gw = 14, gh = 20, grid = new Float32Array(gw * gh * 3);
  const base = [0, 0, 0]; let bn = 0;
  const cells = [];
  for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) {
    const x0 = Math.floor(gx * w / gw), x1 = Math.floor((gx + 1) * w / gw), y0 = Math.floor(gy * h / gh), y1 = Math.floor((gy + 1) * h / gh);
    let r = 0, g = 0, b = 0, n = 0, all = 0;
    for (let y = y0; y < y1; y += 2) for (let x = x0; x < x1; x += 2) {
      const i = (y * w + x) * 4, l = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
      all++;
      if (l > paper * .84) { r += d[i]; g += d[i + 1]; b += d[i + 2]; n++; }
    }
    cells.push(n > all * .12 ? [r / n, g / n, b / n] : null);
    if (n) { base[0] += r; base[1] += g; base[2] += b; bn += n; }
  }
  for (let c = 0; c < 3; c++) base[c] /= bn || 1;
  for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) for (let c = 0; c < 3; c++) {
    let s = 0, n = 0;
    for (let y = Math.max(0, gy - 1); y <= Math.min(gh - 1, gy + 1); y++) for (let x = Math.max(0, gx - 1); x <= Math.min(gw - 1, gx + 1); x++) {
      const cell = cells[y * gw + x]; s += cell ? cell[c] : base[c]; n++;
    }
    grid[(gy * gw + gx) * 3 + c] = s / n;
  }
  return { grid, gw, gh };
}

function clean(d, w, h, info, theme) {
  const { page, ink } = THEMES[theme], night = theme === "night";
  // Values above `white` become bare paper, which also hides print showing through from the other side.
  const scan = !info.digital, black = scan ? inkLevel(d, info.paper) : 0, white = scan ? .87 : 1, span = 1 / (white - black);
  const g = scan ? paperGrid(d, w, h, info.paper) : null;
  const row = new Float32Array(w * 3).fill(1 / 255);
  const [pr, pg, pb] = page, dr = page[0] - ink[0], dg = page[1] - ink[1], db = page[2] - ink[2], [ir, ig, ib] = ink;
  for (let y = 0, i = 0; y < h; y++) {
    if (g && y % 4 === 0) {
      const fy = clamp((y + .5) / h * g.gh - .5, 0, g.gh - 1), y0 = Math.floor(fy), y1 = Math.min(g.gh - 1, y0 + 1), ty = fy - y0;
      for (let x = 0; x < w; x++) {
        const fx = clamp((x + .5) / w * g.gw - .5, 0, g.gw - 1), x0 = Math.floor(fx), x1 = Math.min(g.gw - 1, x0 + 1), tx = fx - x0;
        for (let c = 0; c < 3; c++) {
          const a = g.grid[(y0 * g.gw + x0) * 3 + c] * (1 - tx) + g.grid[(y0 * g.gw + x1) * 3 + c] * tx;
          const b = g.grid[(y1 * g.gw + x0) * 3 + c] * (1 - tx) + g.grid[(y1 * g.gw + x1) * 3 + c] * tx;
          row[x * 3 + c] = 1 / (a * (1 - ty) + b * ty);
        }
      }
    }
    for (let x = 0, k = 0; x < w; x++, i += 4, k += 3) {
      let r = (d[i] * row[k] - black) * span, gg = (d[i + 1] * row[k + 1] - black) * span, b = (d[i + 2] * row[k + 2] - black) * span;
      r = r < 0 ? 0 : r > 1 ? 1 : r; gg = gg < 0 ? 0 : gg > 1 ? 1 : gg; b = b < 0 ? 0 : b > 1 ? 1 : b;
      if (scan) {
        // Camera tint in black print is dropped; real colour, such as a red stamp, stays. Thin print gets a little more weight.
        const hi = r > gg ? (r > b ? r : b) : (gg > b ? gg : b), lo = r < gg ? (r < b ? r : b) : (gg < b ? gg : b), l = r * .3 + gg * .59 + b * .11;
        let c = (hi - lo - .28) * 4; c = c < 0 ? 0 : c > 1 ? 1 : c;
        const v = l * (.35 + .65 * l);
        r = v + (r - v) * c; gg = v + (gg - v) * c; b = v + (b - v) * c;
      } else if (b > .88 && r < .97 && r - gg < .04 && gg - r < .04) b = r;   // web-link blue becomes ink
      if (night) {
        const l = r * .3 + gg * .59 + b * .11;
        d[i] = ir + dr * l + (r - l) * 120; d[i + 1] = ig + dg * l + (gg - l) * 120; d[i + 2] = ib + db * l + (b - l) * 120;
      } else { d[i] = ir + dr * r; d[i + 1] = ig + dg * gg; d[i + 2] = ib + db * b; }
    }
  }
}

// How dark this scan's ink is compared with its paper.
function inkLevel(d, paper) {
  const hist = new Uint32Array(256); let n = 0;
  for (let i = 0; i < d.length; i += 20) { hist[(d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8]++; n++; }
  let v = 0;
  for (let s = 0; v < 255 && s < n * .015; v++) s += hist[v];
  return clamp(v / paper, .12, .5);
}

// Blank out shadows and page edges that the scanner caught around the print.
function tidyMargins(d, w, h, theme) {
  const { page, ink } = THEMES[theme], mid = (page[1] + ink[1]) / 2, dark = theme === "night" ? v => v > mid : v => v < mid;
  const cols = new Uint32Array(w), rows = new Uint32Array(h);
  for (let y = Math.round(h * .015); y < h * .985; y++) for (let x = 0; x < w; x++) if (dark(d[(y * w + x) * 4 + 1])) cols[x]++;
  const runs = [];
  for (let x = 0, last = -1e9; x < w; x++) if (cols[x] >= 2) { if (x - last > w * .014) runs.push([x, x, 0]); const r = runs.at(-1); r[1] = x; r[2] += cols[x]; last = x; }
  // Specks and lines standing alone near the side edges aren't print.
  const kept = runs.filter(r => r[1] > w * .075 && r[0] < w * .925);
  let x0 = Math.round(w * .06), x1 = Math.round(w * .94), y0 = 0, y1 = h;
  if (kept.length) { x0 = Math.min(kept[0][0], w * .3); x1 = Math.max(kept.at(-1)[1], w * .7); }
  const pad = Math.round(w * .008);
  x0 = Math.max(0, Math.floor(x0) - pad); x1 = Math.min(w, Math.ceil(x1) + pad);
  for (let y = 0; y < h; y++) for (let x = x0; x < x1; x++) if (dark(d[(y * w + x) * 4 + 1])) rows[y]++;
  const solid = y => rows[y] > (x1 - x0) * .6;
  while (y0 < h * .03 && (solid(y0) || y0 < h * .006)) y0++;
  while (y1 > h * .97 && (solid(y1 - 1) || y1 > h * .994)) y1--;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (y >= y0 && y < y1 && x >= x0 && x < x1) { x = x1 - 1; continue; }
    const i = (y * w + x) * 4; d[i] = page[0]; d[i + 1] = page[1]; d[i + 2] = page[2];
  }
}

// Where the print sits, as fractions of the page. Only trusted for digital pages, which have no scan shadows.
function printed(d, w, h) {
  let x0 = w, y0 = h, x1 = 0, y1 = 0;
  for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) {
    const i = (y * w + x) * 4;
    if (d[i] + d[i + 1] + d[i + 2] < 690) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  return x1 > x0 ? [x0 / w, y0 / h, (x1 + 2) / w, (y1 + 2) / h] : null;
}

function edgeColour(d, w, h) {
  let r = 0, g = 0, b = 0, n = 0;
  for (let y = 0; y < h; y += 4) for (const x of [2, w - 3]) { const i = (y * w + x) * 4; r += d[i]; g += d[i + 1]; b += d[i + 2]; n++; }
  return [r / n, g / n, b / n];
}

// Raw pixels from the server: a short text header, then three bytes per pixel.
async function fetchPage(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`page: ${res.status}`);
  const raw = new Uint8Array(await res.arrayBuffer());
  let at = 0;
  const field = () => { let s = ""; while (raw[at] > 32) s += String.fromCharCode(raw[at++]); at++; return s; };
  if (field() !== "P6") throw new Error("page: unexpected format");
  const w = +field(), h = +field(); field();
  const d = new Uint8ClampedArray(w * h * 4);
  for (let i = 0, k = at; i < d.length; i += 4, k += 3) { d[i] = raw[k]; d[i + 1] = raw[k + 1]; d[i + 2] = raw[k + 2]; d[i + 3] = 255; }
  return { d, w, h };
}

async function drawPage({ id, n, width, height, layout, theme }) {
  const [pw, ph] = layout.sizes[n - 1] || layout.sizes[0];
  let crop = layout.crop, picture = n === 1;
  for (let pass = 0; ; pass++) {
    const cw = (crop[2] - crop[0]) * pw, ch = (crop[3] - crop[1]) * ph;
    let s = Math.min(width / cw, height / ch);
    if (picture) {
      const a = width / pw, b = height / ph;
      s = Math.max(a, b) / Math.min(a, b) < 1.12 ? Math.max(a, b) : Math.min(a, b);
    }
    const { d, w, h } = await fetchPage(`/book/${id}/page/${n}?w=${Math.round(pw * s)}&h=${Math.round(ph * s)}`);
    const info = survey(d, w, h);
    let ox = Math.round((width - w) / 2), oy = Math.round((height - h) / 2), bg = THEMES[theme].page;
    if (picture || !info.text) {
      if (!picture) { picture = true; continue; }
      bg = edgeColour(d, w, h);
      if (theme === "night") { for (let i = 0; i < d.length; i++) if (i % 4 !== 3) d[i] *= .7; bg = bg.map(v => v * .7); }
    } else {
      if (info.digital && pass === 0) {
        const p = printed(d, w, h), m = .02;
        if (p && (p[0] < crop[0] || p[1] < crop[1] || p[2] > crop[2] || p[3] > crop[3])) {
          crop = [Math.min(crop[0], p[0] - m), Math.min(crop[1], p[1] - m), Math.max(crop[2], p[2] + m), Math.max(crop[3], p[3] + m)];
          continue;
        }
      }
      clean(d, w, h, info, theme);
      if (!info.digital) tidyMargins(d, w, h, theme);
      ox = Math.round((width - cw * s) / 2 - crop[0] * pw * s); oy = Math.round((height - ch * s) / 2 - crop[1] * ph * s);
    }
    const out = new ImageData(width, height), o = out.data;
    new Uint32Array(o.buffer).fill((255 << 24 | bg[2] << 16 | bg[1] << 8 | bg[0]) >>> 0);
    const x0 = Math.max(0, ox), x1 = Math.min(width, ox + w);
    for (let y = Math.max(0, oy); y < Math.min(height, oy + h); y++) {
      const from = ((y - oy) * w + x0 - ox) * 4;
      o.set(d.subarray(from, from + (x1 - x0) * 4), (y * width + x0) * 4);
    }
    return { bitmap: await createImageBitmap(out), kind: picture ? "picture" : "text", place: { s, ox, oy } };
  }
}

onmessage = async e => {
  try { const r = await drawPage(e.data); postMessage({ job: e.data.job, ...r }, [r.bitmap]); }
  catch (err) { postMessage({ job: e.data.job, error: String(err) }); }
};
