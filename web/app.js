import { boxesOf, drawPage, findOnPage, fold, lineAt, sentenceAt, textOf, wordAt, wordsOn } from "/pages.js";

const $ = id => document.getElementById(id), root = document.documentElement;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const calm = matchMedia("(prefers-reduced-motion: reduce)");
const get = url => fetch(url).then(r => { if (!r.ok) throw new Error(`${url}: ${r.status}`); return r.json(); });
function el(tag, props = {}, ...kids) {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids.filter(k => k != null));
  return e;
}
const save = change => fetch("/api/save", { method: "POST", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify(change) }).catch(() => say("Couldn’t save your place"));

let theme = "paper";
let R = null;                 // the open book
let opening = 0;

// ---------- shelf ----------

async function showShelf() {
  opening++;
  if (R) closeBook();
  document.title = "Bookshelf";
  $("reader").hidden = true;
  $("shelf").hidden = false;
  let data;
  await sending;
  try { data = await get("/api/books"); } catch { $("shelf").replaceChildren(el("p", { className: "empty", textContent: "Bookshelf has stopped. Close this window and open it again." })); return; }
  setTheme(data.settings.theme || "paper", false);
  if (COLORS.includes(data.settings.pen)) ink = data.settings.pen;
  const shelves = new Map();
  for (const b of data.books) shelves.set(b.shelf, [...(shelves.get(b.shelf) || []), b]);
  const last = data.books.filter(b => b.state.opened && b.state.page > 1 && b.state.page < b.pages).sort((a, b) => b.state.opened - a.state.opened)[0];
  const kids = [el("h1", { textContent: "Bookshelf" })];
  if (last) kids.push(el("p", { className: "resume" }, "Pick up ", el("button", { textContent: last.title, onclick: () => openBook(last) }), ` at page ${last.state.page}`));
  kids.push(el("div", { id: "rows" }, ...[...shelves].map(([name, books]) => el("section", { className: "row" }, el("h2", { textContent: name }), el("div", { className: "books" }, ...books.map(cover))))));
  if (!data.books.length) kids.push(el("p", { className: "empty", textContent: `No PDFs yet. Put some in ${data.folder} and they will appear here.` }));
  $("shelf").replaceChildren(...kids);
}

function cover(b) {
  const p = b.state.page || 0, done = p >= b.pages - 1 && b.pages > 2, pct = b.pages > 1 ? clamp((p - 1) / (b.pages - 1), 0, 1) : 0;
  const where = p <= 1 ? `${b.pages} pages` : done ? "Finished" : `Page ${p} of ${b.pages}`;
  const img = el("img", { src: `/book/${b.id}/cover.jpg`, alt: "" });
  const bar = el("div", { className: "progress" }, el("i"));
  bar.firstChild.style.width = `${pct * 100}%`;
  if (p <= 1) bar.style.visibility = "hidden";
  return el("button", { className: "book", title: b.title, onclick: () => openBook(b) },
    el("span", { className: "stand" }, el("span", { className: "cover" }, img)),
    el("span", { className: "label" }, el("b", { textContent: b.title }), b.author ? el("span", { textContent: b.author }) : null, el("span", { textContent: where }), bar));
}

// ---------- opening and closing ----------

async function openBook(b) {
  const turn = ++opening;
  $("shelf").hidden = true;
  $("reader").hidden = false;
  $("bookTitle").textContent = document.title = b.title;
  $("book").style.visibility = "hidden";
  closePanel();
  say("Opening…", true);
  try {
    const [layout, chapters] = await Promise.all([get(`/book/${b.id}/layout.json`), get(`/book/${b.id}/chapters.json`)]);
    if (turn !== opening) return;
    R = { b, layout, n: b.pages, page: clamp(b.state.page || 1, 1, b.pages), marks: new Set(b.state.bookmarks || []), line: b.state.line || null, highlights: b.state.highlights || [], chapters, drawn: new Map(), busy: new Set(), flip: null, size: b.state.size || 1, peek: 0, zoom: 1, pan: [0, 0], slack: [0, 0], col: 0, query: "" };
  } catch (e) {
    console.error(e);
    if (turn === opening) { say("This book couldn’t be opened"); setTimeout(() => turn === opening && showShelf(), 2600); }
    return;
  }
  $("slider").max = R.n;
  tintBoard(b);
  arrange();
  toStart();
  $("book").style.visibility = "";
  hush();
  choose(false);
  if (R.line && facing().includes(R.line.page)) showLine();
  else if (R.line) say(`The line you marked is on page ${R.line.page}. Press L to go there.`, false, 6000);
  remember();
  wake();
}

function closeBook() {
  finishFlip();
  closeCard();
  usePen(false);
  remember();
  R = null;
}

function remember() {
  if (!R) return;
  const state = { page: R.page, bookmarks: [...R.marks].sort((a, b) => a - b), opened: Date.now(), size: R.size, line: R.line };
  R.b.state = { ...state, highlights: R.highlights };
  save({ id: R.b.id, ...state });
}

function tintBoard(b) {
  const img = new Image();
  img.onload = () => {
    const c = el("canvas", { width: 8, height: 8 }), x = c.getContext("2d");
    x.drawImage(img, 0, 0, 8, 8);
    const d = x.getImageData(0, 0, 8, 8).data, s = [0, 0, 0];
    for (let i = 0; i < d.length; i += 4) for (let k = 0; k < 3; k++) s[k] += d[i + k] / 64;
    const dim = Math.min(.62, 95 / Math.max(...s));
    $("book").style.setProperty("--board", `rgb(${s.map(v => v * dim | 0).join(" ")})`);
  };
  img.src = `/book/${b.id}/cover.jpg`;
}

// ---------- arranging the book on the desk ----------
// Spread s shows places 2s (left) and 2s+1 (right), so the cover sits alone on the right.
// When a scan is missing a leaf at the front, one blank page keeps odd page numbers on the right.

const BLANK = -1;
const exists = n => n >= 1 && n <= R.n;
const at = k => k === 1 ? 1 : k === 2 && R.layout.shift ? BLANK : exists(k - R.layout.shift) && k > 1 ? k - R.layout.shift : 0;
const spreadOf = p => p === 1 ? 0 : Math.floor((p + R.layout.shift) / 2);
const inSpread = s => [at(2 * s), at(2 * s + 1)].filter(exists);
const dpr = () => window.devicePixelRatio || 1;
const padX = 30, padY = 14;   // desk left showing around the book
const room = () => innerWidth - (panelKind && innerWidth > 1100 ? 400 : 0);   // the book moves over for the side panel

function arrange() {
  if (!R) return;
  finishFlip();
  const vw = room(), vh = innerHeight, a = R.layout.aspect;
  const two = Math.min(vh - 2 * padY, (vw - 2 * padX) / 2 / a), one = Math.min(vh - 2 * padY, (vw - 2 * padX) / a);
  R.two = two >= one * .74 && R.n > 1;
  const whole = R.two ? two : one, k = dpr();
  R.fill = clamp((vw - 2 * padX) / (R.two ? 2 : 1) / a / whole, 1, 4);
  R.zoom = R.peek || (R.size === "fill" ? R.fill : R.size);
  const h = whole * R.zoom;
  R.H = Math.round(h * k) / k;
  R.W = Math.round(h * a * k) / k;
  if (R.two) R.page = inSpread(spreadOf(R.page))[0];
  $("book").style.width = $("book").style.height = "0";
  for (const id of ["baseL", "baseR", "front", "back"]) Object.assign($(id).style, { width: R.W + "px", height: R.H + "px" });
  $("baseL").style.left = -R.W + "px"; $("baseR").style.left = "0";
  show();
}

// How far a large book can move each way from the middle of the window: sideways, up and down.
function slackAt(s) {
  const wide = R.W * (R.two && inSpread(s).length > 1 ? 2 : 1), over = [wide + 2 * padX - room(), R.H + 2 * padY - innerHeight];
  return over.map(v => v > 2 ? v / 2 : 0);
}
// Where reading starts (or ends) on a spread that is larger than the window.
const landing = (s, end) => slackAt(s).map(v => end ? -v : v);
function toStart() {
  R.pan = landing(spreadOf(R.page)); R.col = 0; R.low = false;
  place();
}

// t runs 0 to 1 while the book slides between "closed" and "open".
function place(from = spreadOf(R.page), to = from, t = 0) {
  const { W, H, two } = R, k = dpr();
  const off = s => !two || !at(2 * s) ? -W / 2 : !at(2 * s + 1) ? W / 2 : 0;
  const e = t * t * (3 - 2 * t), shift = off(from) + (off(to) - off(from)) * e;
  const [slackX, slackY] = R.slack = slackAt(from).map((v, i) => Math.max(v, slackAt(to)[i]));
  R.pan = [clamp(R.pan[0], -slackX, slackX), clamp(R.pan[1], -slackY, slackY)];
  // Down the pages and back up again means you are on the right-hand page.
  if (slackX) R.col = R.pan[0] < 0 ? 1 : 0;
  else if (slackY && !R.flip) { if (R.pan[1] < 1 - slackY) R.low = true; else if (R.low && R.pan[1] > slackY - 1) { R.low = false; R.col = 1; } }
  const x = room() / 2 + shift + R.pan[0], y = (innerHeight - H) / 2 + R.pan[1];
  R.origin = [Math.round(x * k) / k, Math.round(y * k) / k];
  $("book").style.transform = `translate(${R.origin[0]}px, ${R.origin[1]}px)`;
  // Paper thickness moves from the right stack to the left as you read.
  const thick = clamp(R.n / 22, 3, 15) * Math.min(1, R.zoom), done = two ? (from + (to - from) * e) / Math.max(1, spreadOf(R.n)) : (R.page - 1) / R.n;
  const wl = thick * done, wr = thick * (1 - done), board = 5;
  const set = (sel, l, w, top, hgt, op) => Object.assign($("book").querySelector(sel).style, { left: l + "px", width: w + "px", top: top + "px", height: hgt + "px", opacity: op });
  const has = (s, side) => at(2 * s + side) ? 1 : 0;
  const L = two ? has(from, 0) + (has(to, 0) - has(from, 0)) * clamp(t * 3 - 2, 0, 1) : 0, Rr = two ? has(from, 1) + (has(to, 1) - has(from, 1)) * clamp(t * 3, 0, 1) : 1;
  set(".edge.left", -W - wl, wl + 1, 1, H - 2, L); set(".edge.right", W - 1, wr + 1, 1, H - 2, Rr);
  set(".board.left", -W - wl - board, W + wl + board, -board, H + 2 * board, L); set(".board.right", 0, W + wr + board, -board, H + 2 * board, Rr);
  placeCard();
}

function show() {
  const { two, page } = R, s = spreadOf(page);
  hold($("baseL"), two ? at(2 * s) : 0);
  hold($("baseR"), two ? at(2 * s + 1) : page);
  place();
  status();
  work();
  if (card && !facing().includes(card.h.page)) closeCard();
  if (pen) warmWords();
}

function hold(leaf, n) {
  const blank = n === BLANK;
  leaf.dataset.n = n;
  leaf.style.visibility = blank || exists(n) ? "" : "hidden";
  const got = R.drawn.get(n);
  leaf.classList.toggle("picture", got?.kind === "picture");
  if (blank || !exists(n)) leaf.replaceChildren();
  else if (got) { if (leaf.firstChild !== got.canvas) leaf.replaceChildren(got.canvas); highlight(leaf, n, got); drawLine(leaf, n, got); drawMarks(leaf, n, got); }
  else leaf.replaceChildren(el("div", { className: "wait", textContent: n }));
}

async function highlight(leaf, n, got) {
  leaf.querySelectorAll("mark").forEach(m => m.remove());
  const q = R.query, book = R;
  if (!q || got.kind === "picture" || q.length < 2) return;
  if (got.found?.q !== q) got.found = { q, boxes: await findOnPage(book.b.id, n, q, got).catch(() => []) };
  if (book !== R || +leaf.dataset.n !== n || R.query !== q || leaf.querySelector("mark")) return;
  for (const [x, y, w, h] of got.found.boxes) { const m = el("mark"); Object.assign(m.style, { left: x * 100 + "%", top: y * 100 + "%", width: w * 100 + "%", height: h * 100 + "%" }); leaf.append(m); }
}

// ---------- drawing pages ahead of time ----------

const onScreen = () => ["baseL", "baseR", "front", "back"].filter(id => R.flip || id.startsWith("base")).map(id => +$(id).dataset.n).filter(exists);
const stamp = () => `${R.W}x${R.H}x${dpr()}x${theme}`;

function wanted() {
  const want = new Set(onScreen()), p = R.page;
  if (!R.flip) for (const d of R.two ? [2, 3, -1, -2, 4, 5] : [1, -1, 2, 3]) if (exists(p + d)) want.add(p + d);
  return [...want];
}

// Up to three pages are drawn at once, the ones on screen first.
function work() {
  const book = R;
  if (!book || book.paused) return;
  const key = stamp(), k = dpr();
  for (const n of wanted()) {
    if (book.busy.size >= 3) return;
    if (book.drawn.get(n)?.key === key || book.busy.has(n)) continue;
    book.busy.add(n);
    drawPage(book.b.id, n, Math.round(book.W * k), Math.round(book.H * k), book.layout, theme)
      .catch(e => { console.error("page", n, e); return { canvas: el("canvas"), kind: "text", place: { s: 1, ox: 0, oy: 0 } }; })
      .then(got => {
        book.busy.delete(n);
        if (book !== R) return;
        book.drawn.set(n, { ...got, key });
        for (const id of ["baseL", "baseR", "front", "back"]) if (+$(id).dataset.n === n && (R.flip || id.startsWith("base"))) hold($(id), n);
        const shown = onScreen();
        for (const m of book.drawn.keys()) if (Math.abs(m - book.page) > 7 && !shown.includes(m)) book.drawn.delete(m);
        work();
      });
  }
}

// ---------- turning a page ----------
// The sheet folds along the line halfway between its corner's resting place C and where the corner is now, P.
// The part beyond the fold is mirrored across it, which shows the back of the page.

function startFlip(dir, top = false, end = false) {
  finishFlip();
  const { two, page } = R, s = spreadOf(page);
  const target = two ? inSpread(s + dir)[0] : page + dir;
  if (!exists(target)) return null;
  closeCard();
  R.flip = { dir, top, t: 0, lift: 0, from: s, to: two ? s + dir : s, target, back: !two && dir < 0, side: two ? dir : 1, end, pan: [...R.pan], land: landing(two ? s + dir : s, end) };
  if (two) {
    hold($("front"), at(dir > 0 ? 2 * s + 1 : 2 * s));
    hold($("back"), at(dir > 0 ? 2 * s + 2 : 2 * s - 1));
    hold(dir > 0 ? $("baseR") : $("baseL"), at(dir > 0 ? 2 * s + 3 : 2 * s - 2));
  } else {
    hold($("front"), dir > 0 ? page : page - 1);
    hold($("back"), BLANK);
    hold($("baseR"), dir > 0 ? page + 1 : page);
  }
  $("front").className = `leaf ${R.flip.side > 0 ? "right" : "left"}` + ($("front").classList.contains("picture") ? " picture" : "");
  $("back").className = `leaf ${R.flip.side > 0 ? "left" : "right"}` + ($("back").classList.contains("picture") ? " picture" : "");
  $("front").style.left = R.flip.side > 0 ? "0" : -R.W + "px";
  $("ribbon").style.display = "none";
  $("book").classList.add("flipping");
  bend(0);
  work();
  return R.flip;
}

const cut = (poly, inside) => poly.flatMap((a, i) => {
  const b = poly[(i + 1) % poly.length], da = inside(a), db = inside(b), out = da >= 0 ? [a] : [];
  if (da * db < 0) { const k = da / (da - db); out.push([a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k]); }
  return out;
});
const polygon = pts => pts.length > 2 ? `polygon(${pts.map(p => `${p[0].toFixed(2)}px ${p[1].toFixed(2)}px`).join(",")})` : "polygon(0 0)";

function bend(t, lift = 0) {
  const f = R.flip, { W, H } = R;
  f.t = t = clamp(t, 0, 1); f.lift = lift;
  const u = clamp(f.back ? 1 - t : t, .0001, .9999), side = f.side, cy = f.top ? 0 : H, inward = f.top ? 1 : -1;
  const C = [side * W, cy];
  const P = [side * W * (1 - 2 * u), cy + inward * H * .13 * Math.sin(Math.PI * u) + lift * Math.sin(Math.PI * u)];
  // Paper doesn't stretch: the corner stays within reach of both ends of the spine.
  for (const [ay, reach] of [[cy, W], [H - cy, Math.hypot(W, H)]]) {
    const dx = P[0], dy = P[1] - ay, d = Math.hypot(dx, dy);
    if (d > reach) { P[0] = dx * reach / d; P[1] = ay + dy * reach / d; }
  }
  const dx = C[0] - P[0], dy = C[1] - P[1], d = Math.hypot(dx, dy) || .001, nx = dx / d, ny = dy / d;
  const mx = (C[0] + P[0]) / 2, my = (C[1] + P[1]) / 2, beyond = p => (p[0] - mx) * nx + (p[1] - my) * ny;
  const x0 = side > 0 ? 0 : -W, sheet = [[x0, 0], [x0 + W, 0], [x0 + W, H], [x0, H]];
  const flat = cut(sheet, p => -beyond(p)), turned = cut(sheet, beyond);
  const flipped = turned.map(p => { const k = 2 * beyond(p); return [p[0] - k * nx, p[1] - k * ny]; });

  $("front").style.clipPath = polygon(flat.map(p => [p[0] - x0, p[1]]));
  const k = side > 0 ? W : 0, xx = 1 - 2 * nx * nx, xy = -2 * nx * ny, yy = 1 - 2 * ny * ny, m = 2 * (mx * nx + my * ny);
  $("back").style.transform = `matrix(${-xx},${-xy},${xy},${yy},${xx * k + m * nx},${xy * k + m * ny})`;
  $("back").style.clipPath = polygon(turned.map(p => [k - p[0], p[1]]));

  // Light: a rounded highlight along the fold, and a shadow on the page underneath.
  const angle = Math.atan2(ny, nx), curl = Math.min(d / 2, W * .5), dark = Math.sin(Math.PI * u), len = 3 * H;
  const strip = (node, w, turnBy) => Object.assign(node.style, { width: w + "px", height: len + "px", transform: `translate(${mx}px, ${my - len / 2}px) rotate(${turnBy}rad)` });
  clipBox($("castClip"), turned); strip($("cast"), Math.min(110, d * .45 + 4), angle);
  $("cast").style.background = `linear-gradient(90deg, rgb(0 0 0 / ${.18 + .24 * dark}), rgb(0 0 0 / ${.08 * dark}) 45%, transparent)`;
  clipBox($("shineClip"), flipped); strip($("shine"), curl + 2, angle + Math.PI);
  $("shine").style.background = `linear-gradient(90deg, rgb(0 0 0 / ${.26 * dark}), rgb(0 0 0 / ${.07 * dark}) 9%, rgb(255 255 255 / ${.2 * dark}) 24%, transparent 55%, rgb(0 0 0 / ${.07 * dark}))`;
  if (!R.two) $("backWrap").style.opacity = $("shineClip").style.opacity = clamp((1 - u) * 9, 0, 1); else $("backWrap").style.opacity = $("shineClip").style.opacity = 1;
  const glide = t * t * (3 - 2 * t);
  R.pan = f.pan.map((v, i) => v + (f.land[i] - v) * glide);
  place(f.from, f.to, t);
}
// The clip boxes are as large as the desk area around the book, so fold corners can rise above the page.
function clipBox(node, pts) {
  const { W, H } = R, m = H;
  Object.assign(node.style, { left: -2 * W + "px", top: -m + "px", width: 4 * W + "px", height: H + 2 * m + "px", clipPath: polygon(pts.map(p => [p[0] + 2 * W, p[1] + m])) });
  Object.assign(node.firstChild.style, { left: 2 * W + "px", top: m + "px" });
}

function settle(done, speed = 0) {
  const f = R?.flip;
  if (!f) return;
  cancelAnimationFrame(f.raf);
  const a = f.t, b = done ? 1 : 0, lift = f.lift, far = Math.abs(b - a);
  if (calm.matches || far < .002) return endFlip(done);
  const ms = clamp((done && a === 0 ? 720 : 560) * Math.sqrt(far) / (1 + Math.min(1, speed * .5)), 140, 720), t0 = performance.now();
  // A keyed turn eases in and out; a released drag keeps moving and slows down.
  const ease = a === 0 ? x => x < .5 ? 4 * x ** 3 * .5 + x * x : 1 - ((1 - x) ** 2 + 2 * (1 - x) ** 3) : x => 1 - (1 - x) ** 3;
  f.settling = done;
  const step = now => {
    if (R?.flip !== f) return;
    const x = clamp((now - t0) / ms, 0, 1);
    bend(a + (b - a) * ease(x), lift * (1 - x));
    if (x < 1) f.raf = requestAnimationFrame(step); else endFlip(done);
  };
  f.raf = requestAnimationFrame(step);
}

function endFlip(done) {
  const f = R.flip;
  cancelAnimationFrame(f.raf);
  R.flip = null;
  if (done) { R.page = f.target; R.pan = f.land; R.col = f.end ? 1 : 0; R.low = false; } else R.pan = f.pan;
  $("book").classList.remove("flipping");
  show();
  if (done) remember();
}
function finishFlip() { stopSlide(); if (R?.flip) endFlip(R.flip.settling ?? false); }

function turn(dir, top, end) { if (R && startFlip(dir, top, end)) settle(true); }

// Moving around a book that is larger than the window.
let sliding = 0;
function stopSlide() { cancelAnimationFrame(sliding); if (R) R.aim = null; }
function slideTo(x, y) {
  stopSlide();
  const a = [...R.pan], b = [x, y].map((v, i) => clamp(v, -R.slack[i], R.slack[i])), t0 = performance.now(), book = R;
  if (calm.matches) { R.pan = b; return place(); }
  R.aim = b;
  const step = now => {
    if (R !== book) return;
    const u = clamp((now - t0) / 260, 0, 1), e = 1 - (1 - u) ** 3;
    R.pan = a.map((v, i) => v + (b[i] - v) * e);
    place();
    if (u < 1) sliding = requestAnimationFrame(step); else R.aim = null;
  };
  sliding = requestAnimationFrame(step);
}
// The next screenful: down the left page, down the right page, then turn.
function advance(dir) {
  if (R.flip) finishFlip();
  const [sx, sy] = R.slack, [x, y] = R.aim || R.pan, both = R.two && inSpread(spreadOf(R.page)).length > 1;
  if (sy && y * dir > 2 - sy) return slideTo(x, y - dir * innerHeight * .8);
  if (both && (sx || sy) && R.col === (dir > 0 ? 0 : 1)) { slideTo(-dir * sx, dir * sy); R.col = dir > 0 ? 1 : 0; R.low = false; return; }
  turn(dir, false, dir < 0);
}
function nudge(dir) { if (R.slack[1]) { if (R.flip) finishFlip(); const [x, y] = R.aim || R.pan; slideTo(x, y - dir * 110); } }
function goTo(n) {
  if (!R) return;
  n = clamp(Math.round(n), 1, R.n);
  finishFlip();
  const p = R.two ? inSpread(spreadOf(n))[0] : n;
  if (p !== R.page) { R.page = p; toStart(); remember(); }
  show();
}

// ---------- page, chapter and bookmark display ----------

const facing = () => R.two ? inSpread(spreadOf(R.page)) : [R.page];

function status() {
  const f = facing(), last = f.at(-1);
  $("slider").value = R.page;
  const button = name => document.querySelector(`[data-do=${name}]`);
  button("fill").setAttribute("aria-pressed", !R.peek && R.size === "fill");
  button("fill").disabled = R.fill < 1.02; button("smaller").disabled = R.zoom <= 1.001; button("larger").disabled = R.zoom >= 3.999;
  $("count").textContent = `${f.length > 1 ? `Pages ${f[0]}–${last}` : `Page ${last}`} of ${R.n}`;
  $("where").textContent = R.chapters.filter(c => c.page <= last).at(-1)?.title || "";
  const marked = f.find(n => R.marks.has(n)), r = $("ribbon").style;
  document.querySelector("[data-do=mark]").setAttribute("aria-pressed", !!marked);
  r.display = marked ? "block" : "none";
  r.left = (R.two && marked === at(2 * spreadOf(R.page)) ? -R.W * .16 : R.W * .84) + "px"; r.top = "-7px";
}

function toggleMark() {
  const f = facing(), on = f.filter(n => R.marks.has(n));
  if (on.length) on.forEach(n => R.marks.delete(n)); else R.marks.add(f.at(-1));
  status(); remember();
  if (panelKind === "chapters") openPanel("chapters");
}

// ---------- the line where you stopped ----------

// A box in the PDF's points, as fractions of the drawn page.
function onLeaf(got, [x0, y0, x1, y1]) {
  const { s, ox, oy } = got.place, { width: W, height: H } = got.canvas;
  return [(x0 * s + ox) / W, (y0 * s + oy) / H, (x1 - x0) * s / W, (y1 - y0) * s / H];
}
function drawLine(leaf, n, got) {
  leaf.querySelector(".here")?.remove();
  if (R.line?.page !== n) return;
  const [x, y, w, h] = onLeaf(got, R.line.box).map(v => v * 100), m = el("div", { className: "here" + (R.look ? " look" : "") });
  Object.assign(m.style, { left: x - .6 + "%", top: y + "%", width: w + 1.2 + "%", height: h + "%" });
  leaf.append(m);
  if (R.look) { R.look = false; bringUp(leaf, y / 100); }
}
// In a book larger than the window, moves the marked line into view.
function bringUp(leaf, y) {
  const [sx, sy] = R.slack, right = leaf.id === "baseR";
  if (!sx && !sy || R.flip) return;
  slideTo(sx && R.two && facing().length > 1 ? (right ? -sx : sx) : R.pan[0], sy ? innerHeight * .35 - (innerHeight - R.H) / 2 - y * R.H : R.pan[1]);
  R.col = right ? 1 : 0; R.low = false;
}
// Points out the marked line, now or as soon as its page is drawn.
function showLine() {
  R.look = true;
  for (const id of ["baseL", "baseR"]) { const n = +$(id).dataset.n, got = R.drawn.get(n); if (got && n === R.line.page) drawLine($(id), n, got); }
}
function goToLine() {
  if (!R.line) return say("No line is marked yet. Right-click the line where you stop.");
  hush();
  goTo(R.line.page);
  showLine();
}
function redrawLine() {
  for (const id of ["baseL", "baseR"]) { const n = +$(id).dataset.n, got = R.drawn.get(n); if (got && exists(n)) drawLine($(id), n, got); }
  if (panelKind === "chapters") openPanel("chapters");
}
let choosing = false;
function choose(on) {
  if (on) { usePen(false); closeCard(); }
  choosing = on;
  $("reader").classList.toggle("choosing", on);
  document.querySelector("[data-do=line]").setAttribute("aria-pressed", on);
  if (on) say("Click the line where you stopped", true); else hush();
}
// The page under a point in the window, and where on it, in the PDF's points.
function spot(x, y) {
  const fx = (x - R.origin[0]) / R.W, fy = (y - R.origin[1]) / R.H, leaf = fx < 0 ? $("baseL") : $("baseR"), n = +leaf.dataset.n, got = R.drawn.get(n);
  if (!got || !exists(n) || fy < 0 || fy > 1 || fx > 1 || fx < (R.two ? -1 : 0)) return null;
  return { leaf, n, got, ...pointOn(leaf, got, x, y) };
}
function pointOn(leaf, got, x, y) {
  const { s, ox, oy } = got.place, fx = (x - R.origin[0]) / R.W + (leaf.id === "baseL" ? 1 : 0), fy = (y - R.origin[1]) / R.H;
  return { x: (fx * got.canvas.width - ox) / s, y: (fy * got.canvas.height - oy) / s };
}
async function markLine(x, y) {
  finishFlip();
  const book = R, at = spot(x, y), n = at?.n;
  if (!at) return;
  choose(false);
  let line;
  try { line = lineAt(await wordsOn(book.b.id, n), n, at.x, at.y, at.got); } catch { return say("That line couldn’t be marked"); }
  if (book !== R) return;
  const old = R.line, same = old?.page === n && Math.abs(old.box[1] - line.box[1]) < (line.box[3] - line.box[1]) / 2 && line.box[0] < old.box[2] && line.box[2] > old.box[0];
  R.line = same ? null : line;
  say(same ? "Line mark removed" : "Line marked. You’ll start from here next time.");
  redrawLine(); remember();
}

// ---------- highlights and notes ----------

const COLORS = ["yellow", "green", "blue", "violet"];
let ink = "yellow", pen = false, card = null, lost = null;
let sending = Promise.resolve();      // highlights are saved one after another, so the newest always wins
function keep(h, gone = false) {
  const change = { id: R.b.id, highlight: gone ? { id: h.id, gone } : { ...h } };
  sending = sending.then(() => save(change));
}

function usePen(on) {
  if (on) { choose(false); closeCard(); warmWords(); }
  if (on !== pen) { if (on) say("Click a sentence, or drag across words. Press H when you’re done.", false, 5000); else hush(); }
  pen = on;
  $("reader").classList.toggle("pen", on);
  document.querySelector("[data-do=pen]").setAttribute("aria-pressed", on);
}
const warmWords = () => facing().forEach(n => wordsOn(R.b.id, n).catch(() => {}));

const strips = (got, boxes, color, cls = "") => boxes.map(box => {
  const [x, y, w, h] = onLeaf(got, box).map(v => v * 100), m = el("div", { className: `hl ${cls}` });
  m.dataset.color = color;
  Object.assign(m.style, { left: x - .3 + "%", top: y + "%", width: w + .6 + "%", height: h + "%" });
  return m;
});
function drawMarks(leaf, n, got) {
  leaf.querySelectorAll(".hl").forEach(m => m.remove());
  for (const h of R.highlights) {
    if (h.page !== n) continue;
    const look = R.seek === h.id, all = strips(got, h.boxes, h.color, look ? "look" : "");
    if (h.note) all.at(-1).classList.add("noted");
    leaf.append(...all);
    if (look) { R.seek = null; bringUp(leaf, onLeaf(got, h.boxes[0])[1]); }
  }
}
function redrawMarks() {
  for (const id of ["baseL", "baseR"]) { const n = +$(id).dataset.n, got = R.drawn.get(n); if (got && exists(n)) drawMarks($(id), n, got); }
}
function markUnder(x, y) {
  const at = R.highlights.length && !R.flip && spot(x, y);
  return at ? R.highlights.findLast(h => h.page === at.n && h.boxes.some(b => at.x >= b[0] - 2 && at.x <= b[2] + 2 && at.y >= b[1] && at.y <= b[3])) : null;
}

// A stroke starts where the pen goes down. Its words may still be loading, so each step waits for them.
function startStroke(x, y) {
  finishFlip(); closeCard();
  const at = spot(x, y);
  return at && { ...at, start: [at.x, at.y], end: [at.x, at.y], words: wordsOn(R.b.id, at.n).catch(() => []) };
}
async function drawStroke(k, x, y) {
  const book = R, p = pointOn(k.leaf, k.got, x, y);
  k.end = [p.x, p.y];
  const words = await k.words;
  if (book !== R || k.over || !words.length) return;
  const [a, b] = [wordAt(words, ...k.start), wordAt(words, ...k.end)].sort((a, b) => a - b);
  k.leaf.querySelectorAll(".live").forEach(m => m.remove());
  k.leaf.append(...strips(k.got, boxesOf(words, a, b), ink, "live"));
}
function dropStroke(k) { k.over = true; k.leaf.querySelectorAll(".live").forEach(m => m.remove()); }
async function endStroke(k, moved) {
  const book = R, words = await k.words;
  dropStroke(k);
  if (book !== R) return;
  if (!words.length) return say("This page has no readable text to highlight");
  let range = moved ? [wordAt(words, ...k.start), wordAt(words, ...k.end)].sort((a, b) => a - b) : sentenceAt(words, wordAt(words, ...k.start));
  // Highlights that touch become one, and keep their notes.
  let met = [], more;
  do {
    more = R.highlights.filter(h => h.page === k.n && !met.includes(h) && h.words[0] <= range[1] && h.words[1] >= range[0]);
    met.push(...more);
    range = [Math.min(range[0], ...more.map(h => h.words[0])), Math.max(range[1], ...more.map(h => h.words[1]))];
  } while (more.length);
  met.sort((a, b) => a.words[0] - b.words[0]);
  const h = { id: met[0]?.id || Date.now().toString(36) + Math.random().toString(36).slice(2, 6), page: k.n, words: range, boxes: boxesOf(words, ...range), text: textOf(words, ...range), color: ink, note: met.map(m => m.note).filter(Boolean).join("\n\n"), made: met[0]?.made || Date.now() };
  R.highlights = [...R.highlights.filter(o => !met.includes(o)), h];
  met.slice(1).forEach(o => keep(o, true));
  keep(h);
  refreshNotes(); redrawMarks(); openCard(h);
}

function openCard(h) {
  closeCard();
  const box = el("textarea", { placeholder: "Write a note", value: h.note, maxLength: 8000, ariaLabel: "Note" });
  const dots = COLORS.map(c => {
    const d = el("button", { className: "dot", title: c[0].toUpperCase() + c.slice(1), ariaLabel: c, ariaPressed: c === h.color, onclick: () => {
      h.color = ink = c; keep(h); save({ settings: { pen: c } });
      dots.forEach(o => o.ariaPressed = o === d); refreshNotes(); redrawMarks();
    } });
    d.dataset.color = c;
    return d;
  });
  box.oninput = () => { clearTimeout(card.timer); card.timer = setTimeout(keepNote, 400); };
  $("card").replaceChildren(el("div", {}, ...dots, el("button", { className: "text", textContent: "Remove", onclick: () => dropMark(h) })), box);
  $("card").hidden = false;
  card = { h, box, timer: 0 };
  placeCard();
}
function keepNote() {
  if (!card) return;
  clearTimeout(card.timer);
  const note = card.box.value.trim();
  if (note === card.h.note) return;
  card.h.note = note;
  keep(card.h); refreshNotes(); redrawMarks();
}
function closeCard() {
  if (!card) return;
  keepNote();
  card = null; $("card").hidden = true;
}
function placeCard() {
  if (!card) return;
  const { h } = card, leaf = ["baseL", "baseR"].map($).find(l => +l.dataset.n === h.page), got = R.drawn.get(h.page), c = $("card");
  if (!leaf || !got) return;
  const rect = b => { const [x, y, w, t] = onLeaf(got, b); return [R.origin[0] + (leaf.id === "baseL" ? x - 1 : x) * R.W, R.origin[1] + y * R.H, w * R.W, t * R.H]; };
  const first = rect(h.boxes[0]), last = rect(h.boxes.at(-1)), tallness = 190, below = last[1] + last[3] + 10;
  c.style.left = clamp(last[0] + last[2] / 2 - 160, 12, Math.max(12, room() - 332)) + "px";
  if (below + tallness < innerHeight - 12 || first[1] < tallness + 72) { c.style.bottom = ""; c.style.top = clamp(below, 66, innerHeight - tallness - 12) + "px"; } else { c.style.top = "auto"; c.style.bottom = innerHeight - first[1] + 10 + "px"; }
}
function dropMark(h) {
  closeCard();
  R.highlights = R.highlights.filter(o => o !== h);
  lost = { h, book: R.b.id };
  keep(h, true);
  refreshNotes(); redrawMarks();
  say("Highlight removed. Ctrl+Z brings it back.", false, 5000);
}
function bringBack() {
  if (lost?.book !== R.b.id) return;
  const { h } = lost;
  lost = null;
  R.highlights = [...R.highlights, h];
  keep(h); refreshNotes();
  goToMark(h);
  say("Highlight is back");
}
function goToMark(h) {
  closeCard();
  goTo(h.page);
  R.seek = h.id;
  redrawMarks();
}
function refreshNotes() { if (panelKind === "notes") openPanel("notes"); }

let noteTimer;
function say(text, stay = false, ms = 2400) {
  $("note").textContent = text; $("note").classList.add("on");
  clearTimeout(noteTimer);
  if (!stay) noteTimer = setTimeout(hush, ms);
}
function hush() { $("note").classList.remove("on"); }

function setTheme(name, keep = true) {
  theme = name; root.dataset.theme = name;
  document.querySelectorAll("[data-theme-set]").forEach(b => b.setAttribute("aria-pressed", b.dataset.themeSet === name));
  if (keep) save({ settings: { theme } });
  if (R) { finishFlip(); work(); }
}

// ---------- side panel ----------

let panelKind = null;
function closePanel() {
  const was = panelKind;
  panelKind = null; $("panel").hidden = true;
  if (R && was) { R.query = ""; arrange(); }
}
function openPanel(kind) {
  const was = panelKind;
  panelKind = kind;
  if (kind !== "search") R.query = "";
  if (was !== kind) { closeCard(); arrange(); }
  const now = R.chapters.filter(c => c.page <= facing().at(-1)).at(-1);
  const item = (title, page, cls = "") => el("button", { className: `item ${cls}`, onclick: () => { goTo(page); openPanel("chapters"); } }, el("span", { textContent: title }), el("span", { textContent: page }));
  const head = el("header", {}, el("h2", { textContent: { search: "Search", notes: "Highlights and notes" }[kind] || "Chapters" }), el("button", { className: "text", textContent: "Close", onclick: closePanel }));
  const p = $("panel");
  p.hidden = false;
  if (kind === "search") {
    const list = el("div"), box = el("input", { type: "search", placeholder: "Find words in this book", ariaLabel: "Find words in this book" });
    let wait;
    box.oninput = () => { clearTimeout(wait); wait = setTimeout(() => search(box.value, list), 180); };
    p.replaceChildren(head, box, list);
    box.focus();
    return;
  }
  const at = p.scrollTop;
  if (kind === "notes") {
    const all = [...R.highlights].sort((a, b) => a.page - b.page || a.words[0] - b.words[0]);
    p.replaceChildren(head, ...(all.length ? all.map(h => {
      const chapter = R.chapters.filter(c => c.page <= h.page).at(-1)?.title;
      const e = el("button", { className: "item quote", onclick: () => goToMark(h) }, el("span", { textContent: h.text }), h.note ? el("b", { textContent: h.note }) : null, el("small", { textContent: `Page ${h.page}${chapter ? `, ${chapter}` : ""}` }));
      e.dataset.color = h.color;
      return e;
    }) : [el("p", { textContent: "Nothing highlighted yet. Press H, then click a sentence or drag across words." })]));
    p.scrollTop = was === kind ? at : 0;
    return;
  }
  const marks = [...R.marks].sort((a, b) => a - b);
  p.replaceChildren(head,
    ...(R.chapters.length ? R.chapters.map(c => item(c.title, c.page, (c === now ? "now " : "") + (c.depth ? "sub" : ""))) : [el("p", { textContent: "This PDF has no chapter list. Use the slider or Search to move around." })]),
    ...(R.line ? [el("h3", { textContent: "Where you stopped" }), el("button", { className: "item", onclick: () => { goToLine(); openPanel("chapters"); } }, el("span", { textContent: R.line.text ? `${R.line.text}…` : "Marked line" }), el("span", { textContent: R.line.page }))] : []),
    el("h3", { textContent: "Bookmarks" }),
    ...(marks.length ? marks.map(n => item(R.chapters.filter(c => c.page <= n).at(-1)?.title || "Bookmark", n)) : [el("p", { textContent: "Press B to bookmark the page you’re on." })]));
  p.scrollTop = at;
}

async function search(text, list) {
  const book = R, q = fold(text).replace(/\s+/g, " ").trim();
  R.query = q.length > 1 ? q : "";
  show();
  if (q.length < 2) return list.replaceChildren();
  try { book.words ||= await get(`/book/${book.b.id}/text.json`); } catch { return list.replaceChildren(el("p", { textContent: "This book’s text couldn’t be read." })); }
  book.folded ||= book.words.map(fold);
  if (book !== R || R.query !== q) return;
  const hits = [];
  let total = 0;
  book.folded.forEach((t, i) => {
    for (let at = t.indexOf(q); at >= 0; at = t.indexOf(q, at + q.length)) {
      if (++total <= 200) hits.push([i + 1, at, t.length === book.words[i].length ? book.words[i] : t]);
    }
  });
  list.replaceChildren(el("p", { textContent: total ? `${total} ${total === 1 ? "match" : "matches"}${total > 200 ? ", showing the first 200" : ""}` : "No matches. Scanned books can contain misread words, so try a shorter one." }),
    ...hits.map(([n, at, t]) => el("button", { className: "item", onclick: () => goTo(n) },
      el("span", {}, (at > 34 ? "…" : "") + t.slice(Math.max(0, at - 34), at), el("em", { textContent: t.slice(at, at + q.length) }), t.slice(at + q.length, at + q.length + 46) + "…"), el("span", { textContent: n }))));
}

// ---------- zoom ----------

// Each book keeps its size: a number, or "fill" for as wide as the window. A peek is a quick closer look that isn't kept.
let zoomTimer;
function zoomTo(size, x = innerWidth / 2, y = innerHeight / 2, peek = false) {
  if (!R) return;
  const z = size === "fill" ? R.fill : clamp(size, 1, 4), fromTop = !R.slack[1];
  if (peek) R.peek = z; else { R.peek = 0; R.size = size === "fill" ? size : z; }
  if (Math.abs(z - R.zoom) < .001) { status(); return keepSize(); }
  finishFlip();
  const fx = (x - R.origin[0]) / R.W, fy = (y - R.origin[1]) / R.H;
  R.paused = true;           // stretch what's there now, redraw sharp when zooming stops
  arrange();
  R.pan[0] += x - (R.origin[0] + fx * R.W); R.pan[1] += y - (R.origin[1] + fy * R.H);
  if (fromTop && !peek) toStart();      // a whole page made larger is read from its top
  place(); status();
  keepSize();
}
function keepSize() {
  clearTimeout(zoomTimer);
  const book = R;
  zoomTimer = setTimeout(() => { if (R === book) { R.paused = false; work(); remember(); } }, 160);
}
function resize(dir) {
  const z = R.zoom * (dir > 0 ? 1.15 : 1 / 1.15), f = R.fill;
  zoomTo((R.zoom - f) * (z - f) < -1e-6 ? "fill" : z);      // stops at full width on the way past
}
const fillWidth = () => zoomTo(!R.peek && R.size === "fill" ? 1 : "fill");

// ---------- mouse, touch, touchpad, keys ----------

let quiet;
function wake(ms = 2600) {
  $("reader").classList.remove("quiet");
  clearTimeout(quiet);
  quiet = setTimeout(rest, ms);
}
function rest() {
  clearTimeout(quiet);
  if (!R || panelKind || document.querySelector(".bar:hover, .bar :focus-visible")) { quiet = setTimeout(rest, 1200); return; }
  $("reader").classList.add("quiet");
}

const desk = $("desk"), fingers = new Map();
let grab = null, pinch = null;

desk.addEventListener("pointerdown", e => {
  if (!R || e.button) return;
  fingers.set(e.pointerId, [e.clientX, e.clientY]);
  desk.setPointerCapture(e.pointerId);
  if (fingers.size === 2) {
    const [a, b] = [...fingers.values()];
    if (R.flip) settle(false);
    if (grab?.stroke) dropStroke(grab.stroke);
    grab = null; pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), z: R.zoom };
    return;
  }
  if (pen) {
    const writing = card && document.activeElement === card.box, stroke = startStroke(e.clientX, e.clientY);
    if (stroke) { grab = { writing, id: e.pointerId, x: e.clientX, y: e.clientY, moved: false, stroke, tap: markUnder(e.clientX, e.clientY) }; return; }
  }
  grab = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false, vx: 0, lx: e.clientX, lt: e.timeStamp };
});

desk.addEventListener("pointermove", e => {
  if (!R) return;
  if (fingers.has(e.pointerId)) fingers.set(e.pointerId, [e.clientX, e.clientY]);
  if (pinch && fingers.size === 2) {
    const [a, b] = [...fingers.values()];
    return zoomTo(pinch.z * Math.hypot(a[0] - b[0], a[1] - b[1]) / pinch.d, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
  }
  if (!grab || e.pointerId !== grab.id) {
    desk.style.cursor = R.slack[0] ? "grab" : zone(e.clientX) || markUnder(e.clientX, e.clientY) ? "pointer" : R.slack[1] ? "grab" : "default";
    if (e.clientY < 64 || e.clientY > innerHeight - 64) wake();
    else if ($("reader").classList.contains("quiet") && Math.hypot(e.movementX, e.movementY) > 2) { $("reader").style.cursor = "auto"; clearTimeout(desk.t); desk.t = setTimeout(() => $("reader").style.cursor = "", 1200); }
    return;
  }
  const dx = e.clientX - grab.x, dy = e.clientY - grab.y;
  if (!grab.moved && Math.hypot(dx, dy) < 7) return;
  if (grab.stroke) { grab.moved = true; drawStroke(grab.stroke, e.clientX, e.clientY); return; }
  if (!grab.moved && (R.slack[0] || R.slack[1] && Math.abs(dy) > Math.abs(dx))) { finishFlip(); grab.pan = [...R.pan]; }
  if (grab.pan) { grab.moved = true; R.pan = [grab.pan[0] + dx, grab.pan[1] + dy]; place(); return; }
  if (!grab.moved) {
    grab.moved = true;
    const dir = dx < 0 ? 1 : -1, x = (grab.x - R.origin[0]) / R.W;
    if (Math.abs(dx) < Math.abs(dy) * .6) { grab.dead = true; return; }
    // Held by its edge, the page stays under your finger. Swiped from the middle, it moves faster.
    grab.gain = (R.two ? x * dir > .7 : x > .7 && dir > 0) ? 1 : 1.75;
    grab.flip = startFlip(dir, grab.y < R.origin[1] + R.H * .4);
    if (!grab.flip) { grab.dead = true; edgeNote(dir); }
  }
  if (grab.dead || R.flip !== grab.flip) return;
  const dt = e.timeStamp - grab.lt;
  if (dt > 0) { grab.vx = grab.vx * .5 + (e.clientX - grab.lx) / dt * .5; grab.lx = e.clientX; grab.lt = e.timeStamp; }
  bend(-dx * grab.flip.dir * grab.gain / (2 * R.W), dy * .55);
});

function drop(e) {
  fingers.delete(e.pointerId);
  if (pinch) { if (!fingers.size) pinch = null; return; }
  const g = grab;
  if (!R || !g || e.pointerId !== g.id) return;
  grab = null;
  if (g.stroke) {
    if (e.type === "pointercancel" || g.writing && !g.moved) dropStroke(g.stroke);
    else if (g.tap && !g.moved) { dropStroke(g.stroke); openCard(g.tap); }
    else endStroke(g.stroke, g.moved);
    return;
  }
  if (g.flip && R.flip === g.flip) {
    const v = e.timeStamp - g.lt > 90 ? 0 : -g.vx * g.flip.dir;
    settle(e.type !== "pointercancel" && (v > .35 || (v > -.35 && R.flip.t > .36)), Math.abs(v));
  } else if (!g.moved && e.type === "pointerup") click(e);
}
desk.addEventListener("pointerup", drop);
desk.addEventListener("pointercancel", drop);

// The outer part of each page turns it; the middle shows or hides the controls.
function zone(x) {
  const u = (x - R.origin[0]) / R.W;
  if (R.two) return u > .62 ? 1 : u < -.62 ? -1 : (spreadOf(R.page) === 0 && u < 0) ? -1 : 0;
  return u > .7 ? 1 : u < .3 ? -1 : 0;
}
let lastTap = 0;
function click(e) {
  if (choosing) return markLine(e.clientX, e.clientY);
  if (card) return closeCard();
  const mark = markUnder(e.clientX, e.clientY);
  if (mark) return openCard(mark);
  const dir = R.slack[0] ? 0 : zone(e.clientX);
  if (panelKind) return closePanel();
  if (dir) { lastTap = 0; const top = e.clientY < R.origin[1] + R.H * .4; if (startFlip(dir, top)) settle(true); else edgeNote(dir); return; }
  if (e.timeStamp - lastTap < 320) { lastTap = 0; if (R.peek) zoomTo(R.size); else zoomTo(R.zoom * 1.8, e.clientX, e.clientY, true); return rest(); }
  lastTap = e.timeStamp;
  if ($("reader").classList.contains("quiet")) wake(4000); else rest();
}
function edgeNote(dir) { say(dir > 0 ? "That’s the end of the book" : "This is the front cover"); }

// Scrolls a large book. Stopping at the bottom or top, then scrolling again, turns the page.
const roll = { last: 0, hit: 0, push: 0, locked: false, armed: false };
function glide(dx, dy, now) {
  const fresh = now - roll.last > 170, i = Math.abs(dx) > Math.abs(dy) ? 0 : 1, d = i ? dy : dx, was = R.pan[i];
  roll.last = now;
  if (fresh) roll.locked = roll.armed = false;
  if (R.flip) roll.locked = true;
  if (roll.locked) return;
  stopSlide();
  R.pan = [R.pan[0] - dx, R.pan[1] - dy];
  place();
  if (R.pan[i] !== was) roll.armed = false;
  else if (fresh && now - roll.hit > 600) { roll.armed = true; roll.push = 0; }
  roll.hit = now;
  if (roll.armed && (roll.push += Math.abs(d)) >= 60) { roll.locked = true; turn(Math.sign(d), false, d < 0); }
}

const swipe = { t: 0, x: 0, y: 0, flip: null, locked: false, last: 0, timer: 0 };
$("reader").addEventListener("wheel", e => {
  if (e.target.closest("#panel, #card")) return;
  e.preventDefault();
  if (!R) return;
  const unit = e.deltaMode === 1 ? 30 : 1, dx = e.deltaX * unit, dy = e.deltaY * unit;
  if (e.ctrlKey) return zoomTo(R.zoom * Math.exp(-clamp(dy, -60, 60) * .008), e.clientX, e.clientY);
  if (!swipe.flip && R.slack[Math.abs(dx) > Math.abs(dy) ? 0 : 1]) return glide(dx, dy, e.timeStamp);
  const now = e.timeStamp;
  if (now - swipe.last > 170) { swipe.x = swipe.y = 0; swipe.locked = false; swipe.peak = 0; }
  swipe.last = now;
  const size = Math.max(Math.abs(dx), Math.abs(dy));
  if (swipe.locked) {
    // Leftover glide from the last swipe is ignored; a fresh push is not.
    if (now - swipe.at > 380 && size > swipe.prev * 1.6 + 12) { swipe.locked = false; swipe.x = swipe.y = 0; } else { swipe.prev = size; return; }
  }
  swipe.prev = size;
  const lock = () => { swipe.locked = true; swipe.at = now; swipe.flip = null; swipe.x = swipe.y = 0; };
  swipe.x += dx; swipe.y += dy;
  if (!swipe.flip && Math.abs(swipe.y) > Math.abs(swipe.x)) {
    if (Math.abs(swipe.y) >= 60) { const dir = Math.sign(swipe.y); lock(); if (startFlip(dir)) settle(true); }
    return;
  }
  if (!swipe.flip) {
    if (Math.abs(swipe.x) < 8) return;
    swipe.flip = startFlip(Math.sign(swipe.x));
    if (!swipe.flip) { edgeNote(Math.sign(swipe.x)); return lock(); }
  }
  if (R.flip !== swipe.flip) return lock();
  bend(swipe.x * swipe.flip.dir / (R.W * 1.05));
  clearTimeout(swipe.timer);
  if (R.flip.t > .42) { settle(true, 1); return lock(); }
  swipe.timer = setTimeout(() => { if (R?.flip && R.flip === swipe.flip) settle(R.flip.t > .16); lock(); }, 130);     // the rest of a stalled swipe doesn't turn more pages
}, { passive: false });

const actions = {
  shelf: showShelf,
  chapters: () => panelKind === "chapters" ? closePanel() : openPanel("chapters"),
  search: () => panelKind === "search" ? closePanel() : openPanel("search"),
  mark: toggleMark,
  notes: () => panelKind === "notes" ? closePanel() : openPanel("notes"),
  pen: () => usePen(!pen),
  line: () => choose(!choosing),
  fill: () => fillWidth(),
  larger: () => resize(1),
  smaller: () => resize(-1),
  full: () => document.fullscreenElement ? document.exitFullscreen() : root.requestFullscreen(),
};
$("reader").addEventListener("click", e => {
  const b = e.target.closest("button");
  if (!b || (!R && b.dataset.do !== "shelf")) return;
  if (b.dataset.do) actions[b.dataset.do](); else if (b.dataset.themeSet) setTheme(b.dataset.themeSet);
  if (e.detail) b.blur();
});
$("slider").addEventListener("input", e => { wake(); goTo(+e.target.value); });
$("slider").addEventListener("change", e => e.target.blur());

addEventListener("keydown", e => {
  if (!R) return;
  const typing = e.target.matches("input[type=search], textarea"), mod = e.ctrlKey || e.metaKey;
  if (e.key === "Escape") return card ? closeCard() : choosing ? choose(false) : pen ? usePen(false) : panelKind ? closePanel() : R.peek ? zoomTo(R.size) : document.fullscreenElement ? null : showShelf();
  if (mod && e.key === "f") { e.preventDefault(); return openPanel("search"); }
  if (mod && "+=-0".includes(e.key)) { e.preventDefault(); return e.key === "0" ? zoomTo(1) : resize(e.key === "-" ? -1 : 1); }
  if (mod && e.key === "z" && !typing) { e.preventDefault(); return bringBack(); }
  if (typing || mod || e.altKey) return;
  if ((e.key === " " || e.key === "Enter") && e.target.matches("button")) return;
  const act = { ArrowRight: () => turn(1), ArrowLeft: () => turn(-1), PageDown: () => advance(1), PageUp: () => advance(-1), " ": () => advance(e.shiftKey ? -1 : 1), ArrowDown: () => nudge(1), ArrowUp: () => nudge(-1), w: fillWidth,
    Home: () => goTo(1), End: () => goTo(R.n), f: actions.full, b: toggleMark, l: goToLine, h: actions.pen, n: actions.notes, c: actions.chapters, "/": actions.search, "+": () => resize(1), "=": () => resize(1), "-": () => resize(-1), 0: () => zoomTo(1) }[e.key];
  if (act) { e.preventDefault(); act(); }
});

addEventListener("pagehide", () => {      // a note still being typed when the window closes
  if (card && R && card.box.value.trim() !== card.h.note) save({ id: R.b.id, highlight: { ...card.h, note: card.box.value.trim() } });
});

let sizing;
addEventListener("resize", () => { clearTimeout(sizing); sizing = setTimeout(arrange, 60); });
addEventListener("focus", () => { if (!R && !$("shelf").hidden) showShelf(); });
document.addEventListener("fullscreenchange", () => document.querySelector("[data-do=full]").textContent = document.fullscreenElement ? "Exit full screen" : "Full screen");
document.addEventListener("contextmenu", e => {
  if (!R) return;
  e.preventDefault();
  if (!desk.contains(e.target)) return;
  if (grab?.flip || pinch) return;
  if (grab?.stroke) dropStroke(grab.stroke);
  grab = null;          // a long press on a touch screen is not also a click
  markLine(e.clientX, e.clientY);
});

showShelf();
