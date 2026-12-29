#!/usr/bin/python3 -I
"""Bookshelf: a private, offline reader for the PDFs in ~/Documents/Books.

Runs a tiny web server that only this computer can reach, opens it in its own
window, and stops when the window is closed. The PDFs are only ever read.
"""
import hashlib, json, os, re, shutil, subprocess, sys, threading
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from html import unescape
from urllib.parse import parse_qs, unquote, urlsplit
from urllib.request import urlopen

HOME = Path.home()
BOOKS = Path(os.environ.get("BOOKSHELF_DIR", HOME / "Documents/Books"))
ROOT = Path(os.environ.get("BOOKSHELF_DATA", HOME / ".local/share/bookshelf-reader"))
CACHE = Path(os.environ.get("BOOKSHELF_CACHE", HOME / ".cache/bookshelf-reader"))
WEB = Path(__file__).resolve().parent / "web"
CATALOG = ROOT / "catalog.json"     # optional: corrected titles and chapter lists, by book id
STATE = ROOT / "reading.json"
PORTS = range(47615, 47625)
BROWSERS = ("chromium", "google-chrome", "google-chrome-stable", "chromium-browser")
LAYOUT_VERSION = 9

TYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript",
         ".css": "text/css", ".woff2": "font/woff2", ".svg": "image/svg+xml",
         ".jpg": "image/jpeg", ".json": "application/json"}
CSP = ("default-src 'self'; script-src 'self'; worker-src 'self'; "
       "img-src 'self' blob: data:; font-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; "
       "connect-src 'self'; frame-ancestors 'none'")

state_lock = threading.Lock()
work_locks, work_guard = {}, threading.Lock()
known = {}      # id -> book
ids = {}        # (path, size, mtime) -> id


def write_atomic(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f"{path.name}.{threading.get_ident()}.tmp")
    tmp.write_bytes(data)
    tmp.replace(path)


def lock_for(key):
    with work_guard:
        return work_locks.setdefault(key, threading.Lock())


# ---------- finding books ----------

def book_id(path, st):
    """Identify a book by its content, so moving or renaming it keeps your place."""
    key = (str(path), st.st_size, st.st_mtime_ns)
    if key not in ids:
        h = hashlib.sha256(str(st.st_size).encode())
        with open(path, "rb") as f:
            h.update(f.read(262144))
            if st.st_size > 524288:
                f.seek(-262144, 2)
                h.update(f.read())
        ids[key] = h.hexdigest()[:16]
    return ids[key]


def names(path, info):
    stem = re.sub(r"\s*\([^()]*(z-library|z-lib|1lib)[^()]*\)", "", path.stem, flags=re.I)
    author = ""
    m = re.search(r"\s*\(([^()]*)\)\s*$", stem)
    if m:
        author, stem = m.group(1), stem[:m.start()]
    title = info.get("Title") or stem
    if len(title) < 3 or re.search(r"\.(docx?|indd|pdf)$|^untitled|^microsoft word", title, re.I):
        title = stem
    title = re.sub(r"\s+", " ", re.sub(r"_ ", ": ", title).replace("_", " ")).strip()
    author = re.sub(r",?\s*(\d{4}-(\d{4})?|author|etc\.?)", "", author).strip(" ,")
    if re.search(r"unknown", author, re.I):
        author = ""
    if re.fullmatch(r"[^,]+, [^, ]+", author):
        author = " ".join(reversed(author.split(", ")))
    return title, author


def pdfinfo(path):
    out = subprocess.run(["pdfinfo", str(path)], capture_output=True, timeout=30).stdout.decode("utf-8", "replace")
    return {k.strip(): v.strip() for k, v in (l.split(":", 1) for l in out.splitlines() if ":" in l)}


def catalog():
    try:
        return json.loads(CATALOG.read_text())
    except (OSError, ValueError):
        return {}


def scan():
    books, seen = [], set()
    for path in sorted(BOOKS.rglob("*")):
        rel = path.relative_to(BOOKS)
        if path.suffix.lower() != ".pdf" or any(p.startswith(".") for p in rel.parts) or not path.is_file():
            continue
        try:
            st = path.stat()
            bid = book_id(path, st)
            if bid in seen:
                continue
            seen.add(bid)
            book = known.get(bid)
            if not book or book["path"] != path:
                info = pdfinfo(path)
                pages = int(info.get("Pages", 0))
                if not pages:
                    continue        # damaged, locked, or still being copied
                title, author = names(path, info)
                fixed = catalog().get(bid, {})
                title, author = fixed.get("title", title), fixed.get("author", author)
                book = {"id": bid, "path": path, "title": title, "author": author, "pages": pages,
                        "shelf": " / ".join(rel.parts[:-1]) or "Books"}
                known[bid] = book
            books.append(book)
        except (OSError, ValueError, subprocess.SubprocessError):
            continue
    return books


# ---------- measuring pages ----------

def read_pgm(buf):
    pos = 0
    while pos < len(buf):
        m = re.compile(rb"P5\s+(\d+)\s+(\d+)\s+255\s").match(buf, pos)
        if not m:
            return
        w, h = int(m[1]), int(m[2])
        yield w, h, buf[m.end():m.end() + w * h]
        pos = m.end() + w * h


def measure(w, h, px):
    """Is this a text page, and where on it is the text? Given as fractions of the page."""
    hist = [px.count(bytes([i])) for i in range(256)]
    smooth = [sum(hist[max(0, i - 6):i + 7]) for i in range(256)]
    paper = max(range(256), key=smooth.__getitem__)
    near = sum(hist[max(0, paper - 26):]) / len(px)
    if paper < 115 or near < 0.55:
        return {"k": "image"}
    cut = int(paper * 0.72)
    ink = px.translate(bytes(1 if i < cut else 0 for i in range(256)))
    cols = [2 <= ink[x::w].count(1) < h * 0.7 for x in range(w)]
    rows = [2 <= ink[y * w:(y + 1) * w].count(1) < w * 0.97 for y in range(h)]
    rows[:h // 60] = [False] * (h // 60)
    rows[-(h // 60):] = [False] * (h // 60)
    x, y = block(cols, w // 30), block(rows, h // 11)
    if not x or not y or x[1] - x[0] < w * 0.4 or y[1] - y[0] < h * 0.3:
        return {"k": "text"}
    return {"k": "text", "b": [round(x[0] / w, 4), round(y[0] / h, 4), round(x[1] / w, 4), round(y[1] / h, 4)]}


def block(marks, gap):
    """The longest inked stretch, ignoring gaps smaller than `gap`; leaves out dark scan edges."""
    runs, last = [], None
    for i, m in enumerate(marks):
        if m:
            if last is not None and i - last <= gap:
                runs[-1][1] = i + 1
            else:
                runs.append([i, i + 1])
            last = i
    return max(runs, key=lambda r: r[1] - r[0], default=None)


def cached(book, name, make):
    path = CACHE / book["id"] / name
    if not path.exists():
        with lock_for((book["id"], name)):
            if not path.exists():
                write_atomic(path, make(book))
    return path


def leaf_shift(book):
    """1 when a leaf is missing near the front, which would put odd page numbers on the left."""
    votes = {}
    for i, text in enumerate(json.loads(cached(book, *MAKERS["text.json"]).read_text()), 1):
        words = text.split()
        for off in {int(w) - i for w in words[:3] + words[-3:] if re.fullmatch(r"\d{1,4}", w)}:
            votes[off] = votes.get(off, 0) + 1
    best = max(votes, key=votes.get, default=0)
    return best % 2 if votes.get(best, 0) >= max(8, book["pages"] * 0.15) else 0


def page_sizes(book):
    """Each page's width and height as you see it, in points."""
    out = subprocess.run(["pdfinfo", "-f", "1", "-l", str(book["pages"]), str(book["path"])],
                         capture_output=True).stdout.decode("utf-8", "replace")
    turned = {int(n) for n, r in re.findall(r"^Page\s+(\d+) rot:\s+(\d+)", out, re.M) if int(r) % 180}
    return [[float(h), float(w)] if int(n) in turned else [float(w), float(h)]
            for n, w, h in re.findall(r"^Page\s+(\d+) size:\s+([\d.]+) x ([\d.]+)", out, re.M)]


def make_layout(book):
    """Sample some pages to find the text block, then choose one comfortable margin for the whole book."""
    n = book["pages"]
    picks = sorted({max(2, min(n, round(n * (0.1 + 0.8 * i / 13)))) for i in range(14)}) if n > 1 else [1]

    def one(p):
        out = subprocess.run(["nice", "pdftoppm", "-cropbox", "-gray", "-scale-to", "300", "-f", str(p), "-l", str(p),
                              str(book["path"])], capture_output=True, timeout=60).stdout
        for w, h, px in read_pgm(out):
            return w, h, measure(w, h, px).get("b")

    with ThreadPoolExecutor(min(4, os.cpu_count() or 1)) as pool:
        got = [g for g in pool.map(one, picks) if g]
    sizes = sorted(got, key=lambda g: g[0] / g[1]) or [(5, 8, None)]
    w, h, _ = sizes[len(sizes) // 2]
    boxes = [g[2] for g in got if g[2]]
    if len(boxes) < 3:
        return json.dumps({"crop": [0, 0, 1, 1], "aspect": w / h, "shift": leaf_shift(book),
                           "sizes": page_sizes(book)}).encode()
    sides = [sorted(v) for v in zip(*boxes)]
    k = len(boxes) // 5
    x0, y0, x1, y1 = sides[0][k], sides[1][k], sides[2][-1 - k], sides[3][-1 - k]
    mx, my = 0.095 * (x1 - x0), 0.06 * (y1 - y0)
    crop = [max(-0.065, x0 - mx), max(-0.05, y0 - my), min(1.065, x1 + mx), min(1.05, y1 + my)]
    tall = (crop[2] - crop[0]) * w / h / 0.8        # never wider than a large-format book
    if crop[3] - crop[1] < tall:
        crop[3] = crop[1] + tall
    aspect = (crop[2] - crop[0]) * w / ((crop[3] - crop[1]) * h)
    return json.dumps({"crop": [round(v, 4) for v in crop], "aspect": round(aspect, 4),
                       "shift": leaf_shift(book), "sizes": page_sizes(book)}).encode()


def make_cover(book):
    return subprocess.run(["pdftoppm", "-cropbox", "-jpeg", "-jpegopt", "quality=88", "-scale-to", "720", "-f", "1", "-l", "1",
                           str(book["path"])], capture_output=True, check=True).stdout


def make_text(book):
    out = subprocess.run(["pdftotext", str(book["path"]), "-"], capture_output=True, check=True).stdout
    pages = out.decode("utf-8", "replace").split("\f")[:book["pages"]]
    return json.dumps([re.sub(r"\s+", " ", re.sub(r"(\w)-\n(?=[a-z])", r"\1", p)).strip() for p in pages]).encode()


def make_chapters(book):
    """The PDF's own chapter list, if it has one."""
    out = subprocess.run(["pdftohtml", "-xml", "-i", "-q", "-stdout", "-f", "1", "-l", "1", str(book["path"])], capture_output=True).stdout
    found, depth = [], 0
    for tag, page, title in re.findall(r"(<outline>|</outline>)|<item page=\"(\d+)\">(.*?)</item>", out.decode("utf-8", "replace"), re.S):
        depth += (tag == "<outline>") - (tag == "</outline>")
        if page and depth <= 2 and 1 <= int(page) <= book["pages"]:
            found.append({"title": unescape(re.sub(r"<[^>]+>", "", title)).strip(), "page": int(page), "depth": depth - 1})
    return json.dumps(found).encode()


# ---------- drawing pages ----------

drawing = threading.Semaphore(4)


def draw(book, n, w, h):
    with drawing:
        return subprocess.run(["pdftoppm", "-cropbox", "-f", str(n), "-l", str(n), "-scale-to-x", str(w), "-scale-to-y", str(h),
                               str(book["path"])], capture_output=True, check=True, timeout=60).stdout


def words(book, n):
    """Every word on a page with its box, in points."""
    out = subprocess.run(["pdftotext", "-cropbox", "-bbox", "-f", str(n), "-l", str(n), str(book["path"]), "-"],
                         capture_output=True, check=True, timeout=30).stdout.decode("utf-8", "replace")
    return json.dumps([[*map(float, m[:4]), unescape(m[4])] for m in re.findall(
        r'<word xMin="([-\d.]+)" yMin="([-\d.]+)" xMax="([-\d.]+)" yMax="([-\d.]+)">(.*?)</word>', out, re.S)]).encode()


LAYOUT = f"layout-{LAYOUT_VERSION}.json"
MAKERS = {"cover.jpg": ("cover.jpg", make_cover), "layout.json": (LAYOUT, make_layout), "text.json": ("text.json", make_text),
          "chapters.json": ("chapters.json", make_chapters)}


def warm():
    for name in MAKERS:
        for book in list(known.values()):
            try:
                cached(book, *MAKERS[name])
            except (OSError, subprocess.SubprocessError):
                pass


# ---------- your place in each book ----------

def load_state():
    try:
        return json.loads(STATE.read_text())
    except FileNotFoundError:
        return {"books": {}, "settings": {}}
    except ValueError:
        shutil.copy2(STATE, STATE.with_suffix(".damaged.json"))
        return {"books": {}, "settings": {}}


def save_state(change):
    with state_lock:
        state = load_state()
        if isinstance(change.get("settings"), dict):
            state["settings"].update(change["settings"])
        bid = change.get("id")
        if isinstance(bid, str) and re.fullmatch(r"[0-9a-f]{16}", bid):
            entry = state["books"].setdefault(bid, {})
            for k in ("page", "bookmarks", "opened", "size", "line"):
                if k in change:
                    entry[k] = change[k]
            mark = change.get("highlight")      # one at a time, so a page turn never has to send them all
            if isinstance(mark, dict) and isinstance(mark.get("id"), str):
                others = [h for h in entry.get("highlights", []) if h.get("id") != mark["id"]]
                entry["highlights"] = others if mark.get("gone") else others + [mark]
        write_atomic(STATE, json.dumps(state, indent=1).encode())


# ---------- server ----------

class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def allowed(self):
        port = self.server.server_address[1]
        if self.headers.get("Host") not in (f"127.0.0.1:{port}", f"localhost:{port}"):
            return False
        origin = self.headers.get("Origin")
        return origin is None or origin == f"http://{self.headers['Host']}"

    def reply(self, code, body=b"", kind="application/json", cache="no-cache"):
        self.send_response(code)
        for k, v in (("Content-Type", kind), ("Content-Length", str(len(body))), ("Cache-Control", cache),
                     ("Content-Security-Policy", CSP), ("X-Content-Type-Options", "nosniff"),
                     ("Cross-Origin-Resource-Policy", "same-origin")):
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def file(self, path, cache="no-cache"):
        self.reply(200, path.read_bytes(), TYPES.get(path.suffix.lower(), "application/octet-stream"), cache)

    def do_GET(self):
        if not self.allowed():
            return self.reply(403)
        path = unquote(urlsplit(self.path).path)
        try:
            if path == "/api/ping":
                return self.reply(200, b'"bookshelf"')
            if path == "/api/books":
                state = load_state()
                books = [{k: v for k, v in b.items() if k != "path"} | {"state": state["books"].get(b["id"], {})}
                         for b in scan()]
                threading.Thread(target=warm, daemon=True).start()
                return self.reply(200, json.dumps({"books": books, "settings": state["settings"],
                                                   "folder": str(BOOKS)}).encode())
            m = re.fullmatch(r"/book/([0-9a-f]{16})/([a-z]+\.[a-z]+)", path)
            if m:
                book, name = known.get(m[1]), m[2]
                if not book:
                    scan()
                    book = known.get(m[1])
                if not book:
                    return self.reply(404)
                chapters = catalog().get(m[1], {}).get("chapters")
                if name == "chapters.json" and chapters:
                    return self.reply(200, json.dumps(chapters).encode())
                if name in MAKERS:
                    return self.file(cached(book, *MAKERS[name]))
                return self.reply(404)
            m = re.fullmatch(r"/book/([0-9a-f]{16})/(page|words)/(\d{1,5})", path)
            if m:
                book, n = known.get(m[1]), int(m[3])
                if not book or not 1 <= n <= book["pages"]:
                    return self.reply(404)
                if m[2] == "words":
                    return self.reply(200, words(book, n))
                q = parse_qs(urlsplit(self.path).query)
                w, h = int(q["w"][0]), int(q["h"][0])
                if not (1 <= w <= 9000 and 1 <= h <= 9000):
                    return self.reply(400)
                return self.reply(200, draw(book, n, w, h), "image/x-portable-pixmap", "no-store")
            target = (WEB / ("index.html" if path == "/" else path.lstrip("/"))).resolve()
            if target.is_relative_to(WEB) and target.is_file():
                return self.file(target)
            self.reply(404)
        except (BrokenPipeError, ConnectionResetError):
            pass
        except (KeyError, ValueError):
            self.reply(400)
        except (OSError, subprocess.SubprocessError) as e:
            print("bookshelf:", e, file=sys.stderr)
            self.reply(500)

    def do_POST(self):
        size = int(self.headers.get("Content-Length") or 0)
        if not self.allowed() or self.path != "/api/save" or not 0 < size < 1_000_000 \
                or not (self.headers.get("Content-Type") or "").startswith("application/json"):
            self.close_connection = True
            return self.reply(403)
        try:
            change = json.loads(self.rfile.read(size))
            if not isinstance(change, dict):
                raise ValueError
        except ValueError:
            return self.reply(400)
        save_state(change)
        self.reply(200, b"{}")


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def handle_error(self, request, client_address):
        if not isinstance(sys.exception(), ConnectionError):    # a closed window is not a fault
            super().handle_error(request, client_address)


def start_server():
    """Returns (server, port); server is None when Bookshelf is already running."""
    for port in PORTS:
        try:
            return Server(("127.0.0.1", port), Handler), port
        except OSError:
            try:
                with urlopen(f"http://127.0.0.1:{port}/api/ping", timeout=2) as r:
                    if r.read() == b'"bookshelf"':
                        return None, port
            except OSError:
                pass
    sys.exit("bookshelf: no free port")


def main():
    server, port = start_server()
    if "--serve" in sys.argv:
        if server:
            print(f"http://127.0.0.1:{port}/", flush=True)
            server.serve_forever()
        return
    browser = next(filter(None, map(shutil.which, BROWSERS)), None)
    if not browser:
        sys.exit("bookshelf: needs Chromium or Google Chrome")
    BOOKS.mkdir(parents=True, exist_ok=True)
    window = ROOT / "window"
    if "/snap/" in browser or Path("/snap/bin/chromium").exists() and "chromium" in browser:
        window = HOME / "snap/chromium/common/bookshelf-reader"     # snaps can't write to hidden folders
    if server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
    subprocess.run([browser, f"--app=http://127.0.0.1:{port}/", f"--user-data-dir={window}",
                    "--class=bookshelf-reader", "--no-first-run", "--no-default-browser-check",
                    "--disable-background-mode", "--disable-sync", "--disable-extensions",
                    "--start-maximized"], stderr=subprocess.DEVNULL)


if __name__ == "__main__":
    main()
