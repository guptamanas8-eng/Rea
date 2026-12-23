#!/usr/bin/env python3
"""Phone-side TV remote and live sketch board for tv.sh.

Runs on the phone (Termux) or computer that already has the TV connected
over adb. Open http://127.0.0.1:8765 on that same device for the remote and
the sketch pad. The TV's Sketch Board app reads the drawing from
http://<this-device-ip>:8765/board. Only this device can press keys or
draw; other devices on the network can only view the board.
"""
import json
import os
import re
import shlex
import shutil
import socket
import ssl
import subprocess
import sys
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, quote, unquote, urlparse

import qr
from desk import Desk
from games import Games

HERE = os.path.dirname(os.path.abspath(__file__))
STATE = os.environ.get("TVCTL_STATE", os.path.join(os.path.dirname(HERE), "state"))
TLS_DIR = os.path.join(STATE, "tls")
# Neon Tag finds people in the camera with MediaPipe's pose model (Apache-2.0), which runs on each phone.
# It's about 25 MB, so it's fetched once on first start rather than kept in the repo.
MP_DIR = os.path.join(STATE, "mediapipe")
MP_VERSION = "0.10.14"
MP_PKG = f"https://registry.npmjs.org/@mediapipe/tasks-vision/-/tasks-vision-{MP_VERSION}.tgz"
MP_MODEL = ("https://storage.googleapis.com/mediapipe-models/pose_landmarker/"
            "pose_landmarker_lite/float16/1/pose_landmarker_lite.task")
MP_FILES = {"vision_bundle.mjs": "text/javascript", "vision_wasm_internal.js": "text/javascript",
            "vision_wasm_internal.wasm": "application/wasm", "vision_wasm_nosimd_internal.js": "text/javascript",
            "vision_wasm_nosimd_internal.wasm": "application/wasm", "pose_landmarker_lite.task": "application/octet-stream"}
MP_STATE = {"state": "missing", "error": None}
PORT = int(os.environ.get("TVREMOTE_PORT", "8765"))
LOG = os.path.join(STATE, "commands.log")  # same log ./tv.sh monitor follows
SKETCH_FILE = os.path.join(STATE, "sketch.json")
DESK = Desk(os.path.join(STATE, "desk"))
YT = "com.google.android.youtube.tv"
BOARD_PKG = "com.guptamanas8.sketchboard"

KEYS = {
    "DPAD_UP", "DPAD_DOWN", "DPAD_LEFT", "DPAD_RIGHT", "DPAD_CENTER", "BACK", "HOME",
    "MENU", "SETTINGS", "SEARCH", "VOLUME_UP", "VOLUME_DOWN", "VOLUME_MUTE",
    "MEDIA_PLAY_PAUSE", "MEDIA_NEXT", "MEDIA_PREVIOUS", "MEDIA_FAST_FORWARD",
    "MEDIA_REWIND", "POWER", "WAKEUP", "SLEEP", "TV_INPUT", "CHANNEL_UP",
    "CHANNEL_DOWN", "DEL", "ENTER", "CAPTIONS", "GUIDE", "INFO", "APP_SWITCH",
}
# never force-stopped from the remote
NO_CLOSE = {"com.google.android.apps.tv.launcherx", "com.android.systemui", "android"}
FRIENDLY = {
    YT: "YouTube", "com.netflix.ninja": "Netflix",
    "com.amazon.amazonvideo.livingroom": "Prime Video", "in.startv.hotstar": "Hotstar",
    BOARD_PKG: "Sketch Board", "com.phlox.tvwebbrowser": "TV Bro",
    "com.android.vending": "Play Store", "com.android.tv.settings": "Settings",
    "com.google.android.apps.tv.launcherx": "Home", "com.tcl.tv": "Live TV",
    "com.google.android.tvlauncher": "Home", "com.haier.launcher.haiermatrix": "Haier Home",
    "com.mediatek.wwtv.tvcenter": "Live TV",
}
COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")
PKG_RE = re.compile(r"^[A-Za-z0-9_]+(\.[A-Za-z0-9_]+)+$")


def ts():
    return time.strftime("%Y-%m-%d %H:%M:%S")


def find_adb():
    for c in (shutil.which("adb"), os.path.join(STATE, "platform-tools", "adb")):
        if c and os.access(c, os.X_OK):
            return c
    sys.exit("adb not found. In Termux: pkg install android-tools")


def serial():
    s = os.environ.get("TV")
    if not s:
        try:
            with open(os.path.join(STATE, "device")) as f:
                s = f.read().strip()
        except OSError:
            pass
    if not s:
        sys.exit("No TV yet. Run: bash tv.sh connect <tv-ip>")
    return s


ADB = find_adb()
SERIAL = serial()
_log_lock = threading.Lock()


OFFLINE_RE = re.compile(r"not found|offline|no devices|unauthorized|closed|cannot connect|Connection refused")


def adb(*args, timeout=20, reconnect=True):
    """Run adb against the TV, logged like tv.sh so the monitor shows it.

    When the TV has dropped off (switched off, Wi-Fi reconnect), reconnect once and retry.
    """
    cid = f"{os.getpid()}-{time.monotonic_ns() % 1000000}"
    line = " ".join(args)
    with _log_lock, open(LOG, "a") as f:
        f.write(f"START {cid} {ts()} adb {line}\n")
    try:
        r = subprocess.run([ADB, "-s", SERIAL, *args], capture_output=True, text=True,
                           timeout=timeout, stdin=subprocess.DEVNULL)
        out, rc = (r.stdout + r.stderr).replace("\r", "").strip(), r.returncode
    except subprocess.TimeoutExpired:
        out, rc = "timed out", 124
    with _log_lock, open(LOG, "a") as f:
        f.write(f"END {cid} {ts()} rc={rc}\n")
    if rc != 0 and reconnect and args[0] != "connect" and OFFLINE_RE.search(out):
        if tv_reconnect():
            return adb(*args, timeout=timeout, reconnect=False)
        out = "The TV isn't reachable. Turn it on (and check it's on Wi-Fi), then try again."
    return rc, out


def tv_reconnect():
    subprocess.run([ADB, "disconnect", SERIAL], capture_output=True, timeout=10)
    try:
        r = subprocess.run([ADB, "connect", SERIAL], capture_output=True, text=True, timeout=15)
    except subprocess.TimeoutExpired:
        return False
    if "connected to" not in r.stdout:
        return False
    st = subprocess.run([ADB, "-s", SERIAL, "get-state"], capture_output=True, text=True, timeout=10)
    return st.stdout.strip() == "device"


def shell(cmd):
    return adb("shell", cmd)


def launch(pkg):
    for cat in ("LEANBACK_LAUNCHER", "LAUNCHER"):
        _, out = shell("cmd package resolve-activity --brief -a android.intent.action.MAIN "
                       f"-c android.intent.category.{cat} {pkg}")
        comp = out.splitlines()[-1] if out else ""
        if "/" in comp:
            rc, out = shell(f"am start -n {shlex.quote(comp)}")
            return rc == 0 and "Error" not in out, out
    return False, f"{pkg} has no TV launcher screen"


GENERIC = {"android", "app", "apps", "tv", "mobile", "client", "main", "ninja", "livingroom", "overseas", "international"}


def app_name(pkg):
    """Friendly name, else the most telling part of the package name (com.instagram.android -> Instagram)."""
    if pkg in FRIENDLY:
        return FRIENDLY[pkg]
    parts = [p for p in pkg.split(".")[1:] if p.lower() not in GENERIC] or pkg.split(".")
    return parts[-1].replace("_", " ")[:1].upper() + parts[-1].replace("_", " ")[1:]


def launchable(category):
    _, out = shell("cmd package query-activities --brief -a android.intent.action.MAIN "
                   f"-c android.intent.category.{category}")
    return {l.split("/")[0].strip() for l in out.splitlines() if "/" in l} - {""}


def tv_apps():
    """TV apps, plus phone apps installed on the TV (the Google TV home screen hides those)."""
    tv = launchable("LEANBACK_LAUNCHER")
    phone = launchable("LAUNCHER") - tv
    apps = [{"pkg": p, "name": app_name(p), "kind": "tv" if p in tv else "phone"}
            for p in tv | phone if PKG_RE.match(p)]
    return sorted(apps, key=lambda a: (a["kind"] != "tv", a["pkg"] not in FRIENDLY, a["name"].lower()))


_home = None


def home_pkg():
    """The TV's home-screen app, whatever the brand (Google TV, stock Android TV, Haier...)."""
    global _home
    if not _home:   # cached once found; retried while the TV is off or unreachable
        _, out = shell("cmd package resolve-activity --brief -a android.intent.action.MAIN "
                       "-c android.intent.category.HOME")
        line = out.strip().splitlines()[-1] if out.strip() else ""
        _home = line.split("/")[0].strip() if "/" in line else None
    return _home


def current_app():
    _, out = shell("dumpsys window")
    m = re.search(r"mCurrentFocus=Window\{\S+ \S+ ([\w.]+)/", out) or \
        re.search(r"mFocusedApp=.*? ([\w.]+)/", out)
    return m.group(1) if m else None


_screen_size = None


def screen_size():
    """Display size in the coordinates `input tap` uses."""
    global _screen_size
    if _screen_size is None:
        _, out = shell("wm size")
        sizes = re.findall(r"(\d+)x(\d+)", out)
        if not sizes:
            raise ValueError("couldn't read the TV's screen size")
        _screen_size = tuple(map(int, sizes[-1]))  # override size when set, else physical
    return _screen_size


def screencap():
    """One PNG of the TV screen (video areas come out black: DRM)."""
    cid = f"{os.getpid()}-{time.monotonic_ns() % 1000000}"
    with _log_lock, open(LOG, "a") as f:
        f.write(f"START {cid} {ts()} adb exec-out screencap -p\n")
    try:
        r = subprocess.run([ADB, "-s", SERIAL, "exec-out", "screencap", "-p"],
                           capture_output=True, timeout=20, stdin=subprocess.DEVNULL)
        data, rc = r.stdout, r.returncode
    except subprocess.TimeoutExpired:
        data, rc = b"", 124
    with _log_lock, open(LOG, "a") as f:
        f.write(f"END {cid} {ts()} rc={rc}\n")
    return data if data.startswith(b"\x89PNG") else None


def to_px(x, y):
    w, h = screen_size()
    x, y = float(x), float(y)
    if not (0 <= x <= 1 and 0 <= y <= 1):
        raise ValueError("coordinates must be between 0 and 1")
    return round(x * (w - 1)), round(y * (h - 1))


def local_ip():
    """The address the TV can reach this device on."""
    host = SERIAL.rsplit(":", 1)[0]
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect((host, 5555))
        return s.getsockname()[0]
    finally:
        s.close()


class Sketch:
    """Strokes in 0..1 coordinates, a note line and a background colour, plus an event feed."""

    def __init__(self):
        self.cond = threading.Condition()
        self.seq = 0
        self.events = []  # (seq, event)
        self.state = {"background": "#ffffff", "note": "", "strokes": []}
        try:
            with open(SKETCH_FILE) as f:
                self.state.update(json.load(f))
        except (OSError, ValueError):
            pass
        self._save_timer = None

    def snapshot(self):
        with self.cond:
            return self.seq, json.loads(json.dumps(self.state))

    def _publish(self, ev):
        self.seq += 1
        self.events.append((self.seq, ev))
        del self.events[:-1000]
        self.cond.notify_all()
        if self._save_timer is None:
            self._save_timer = threading.Timer(2.0, self._save)
            self._save_timer.daemon = True
            self._save_timer.start()

    def _save(self):
        with self.cond:
            self._save_timer = None
            data = json.dumps(self.state)
        tmp = SKETCH_FILE + ".tmp"
        with open(tmp, "w") as f:
            f.write(data)
        os.replace(tmp, SKETCH_FILE)

    def add_points(self, sid, color, width, points):
        with self.cond:
            stroke = next((s for s in reversed(self.state["strokes"]) if s["id"] == sid), None)
            if stroke is None:
                stroke = {"id": sid, "color": color, "width": width, "points": []}
                self.state["strokes"].append(stroke)
            stroke["points"].extend(points)
            self._publish({"type": "points", "id": sid, "color": stroke["color"],
                           "width": stroke["width"], "points": points})

    def reset_event(self):
        self._publish({"type": "reset", "state": self.state})

    def undo(self):
        with self.cond:
            if self.state["strokes"]:
                self.state["strokes"].pop()
            self.reset_event()

    def clear(self, background=None):
        with self.cond:
            self.state["strokes"] = []
            if background:
                self.state["background"] = background
            self.reset_event()

    def set_note(self, note):
        with self.cond:
            self.state["note"] = note
            self.reset_event()

    def wait(self, after, timeout=15):
        """Events newer than `after`, or None when the client fell too far behind."""
        with self.cond:
            self.cond.wait_for(lambda: self.seq > after, timeout)
            if self.events and after < self.events[0][0] - 1:
                return None, self.seq
            return [e for s, e in self.events if s > after], self.seq


SKETCH = Sketch()
GAMES = Games()
# what phones other than this one may POST: joining and playing, never TV control
PLAYER_POSTS = {"/api/game/join", "/api/game/leave", "/api/game/guess", "/api/game/answer",
                "/api/game/draw", "/api/game/draw/edit", "/api/game/race/input", "/api/game/race/action", "/api/game/boat/toot",
                "/api/game/tug/tap", "/api/game/tug/team", "/api/game/tug/rename", "/api/game/tag/shot", "/api/game/tag/look",
                "/api/game/ducks/shot"}
# what only the TV (or this phone) may POST: the race engine runs on the TV and reports back
TV_POSTS = {"/api/game/race/hud", "/api/game/race/result", "/api/game/boat/hud", "/api/game/boat/result"}


TLS_PORT = int(os.environ.get("TVREMOTE_TLS_PORT", str(PORT + 1)))
TLS_ON = False


def join_url():
    # Neon Tag uses the phone camera, which browsers only allow on a secure (https) page
    try:
        ip = local_ip()
    except OSError:
        return None
    if GAMES.mode in ("tag", "ducks") and TLS_ON:
        return f"https://{ip}:{TLS_PORT}/play"
    return f"http://{ip}:{PORT}/play"


def ensure_cert(ip):
    """A self-signed certificate for this phone's address, made with openssl. Returns (cert, key) or None."""
    cert, key, made_for = (os.path.join(TLS_DIR, n) for n in ("cert.pem", "key.pem", "ip.txt"))
    try:
        with open(made_for) as f:
            if f.read().strip() == ip and os.path.exists(cert) and os.path.exists(key):
                return cert, key
    except OSError:
        pass
    if not shutil.which("openssl"):
        return None
    os.makedirs(TLS_DIR, exist_ok=True)
    rc = subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-sha256", "-days", "825",
                         "-keyout", key, "-out", cert, "-subj", "/CN=TV Games (this phone)",
                         "-addext", f"subjectAltName=IP:{ip},IP:127.0.0.1,DNS:localhost",
                         "-addext", "extendedKeyUsage=serverAuth"],
                        stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, timeout=60)
    if rc.returncode != 0:
        sys.stderr.write("Could not make a certificate: " + rc.stderr.decode(errors="replace")[-300:] + "\n")
        return None
    with open(made_for, "w") as f:
        f.write(ip)
    return cert, key


def mp_ready():
    return all(os.path.exists(os.path.join(MP_DIR, f)) for f in MP_FILES)


def fetch_mediapipe():
    """Download the person detector once, in the background. Phones load it from this server."""
    import io
    import tarfile
    import urllib.request
    if mp_ready():
        MP_STATE.update(state="ready", error=None)
        return
    MP_STATE.update(state="downloading", error=None)
    try:
        os.makedirs(MP_DIR, exist_ok=True)
        with urllib.request.urlopen(MP_PKG, timeout=120) as r:
            tgz = r.read()
        with tarfile.open(fileobj=io.BytesIO(tgz), mode="r:gz") as tar:
            for m in tar.getmembers():
                name = os.path.basename(m.name)
                if m.isfile() and name in MP_FILES:
                    data = tar.extractfile(m).read()
                    with open(os.path.join(MP_DIR, name + ".part"), "wb") as f:
                        f.write(data)
                    os.replace(os.path.join(MP_DIR, name + ".part"), os.path.join(MP_DIR, name))
        with urllib.request.urlopen(MP_MODEL, timeout=120) as r:
            data = r.read()
        with open(os.path.join(MP_DIR, "pose_landmarker_lite.task.part"), "wb") as f:
            f.write(data)
        os.replace(os.path.join(MP_DIR, "pose_landmarker_lite.task.part"), os.path.join(MP_DIR, "pose_landmarker_lite.task"))
        MP_STATE.update(state="ready" if mp_ready() else "failed", error=None if mp_ready() else "files missing")
    except Exception as e:  # no internet, disk full...: Neon Tag says so, everything else still works
        MP_STATE.update(state="failed", error=str(e))
        sys.stderr.write(f"Couldn't download the Neon Tag person detector: {e}\n")


def start_tls(ip):
    """Serve the same pages on https too (handshakes happen in each request's own thread)."""
    global TLS_ON
    pair = ensure_cert(ip)
    if not pair:
        return False
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(*pair)
    class QuietTLSServer(ThreadingHTTPServer):
        def handle_error(self, request, client_address):
            pass   # a browser that hasn't accepted the certificate yet just drops the connection
    srv = QuietTLSServer(("0.0.0.0", TLS_PORT), Handler)
    srv.daemon_threads = True
    srv.socket = ctx.wrap_socket(srv.socket, server_side=True, do_handshake_on_connect=False)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    TLS_ON = True
    return True


def show_on_tv(view=None):
    """Open the Sketch Board app on the TV at the board (or the game when view="game")."""
    url = f"http://{local_ip()}:{PORT}/board" + (f"?view={view}" if view else "")
    rc, out = shell(f"am start -n {BOARD_PKG}/.MainActivity --es url {shlex.quote(url)}")
    if "does not exist" in out or "Error" in out:
        return {"ok": False, "out": "Sketch Board isn't installed on the TV. Run: "
                "bash tv.sh install-app guptamanas8-eng/Rea sketchboard"}
    return {"ok": rc == 0, "out": f"Showing {url} on the TV"}


def check_points(raw):
    if not isinstance(raw, list) or not 0 < len(raw) <= 500:
        raise ValueError("points must be a list of 1-500 [x, y] pairs")
    pts = []
    for p in raw:
        x, y = float(p[0]), float(p[1])
        if not (0 <= x <= 1 and 0 <= y <= 1):
            raise ValueError("points must be between 0 and 1")
        pts.append([round(x, 4), round(y, 4)])
    return pts


class Handler(BaseHTTPRequestHandler):
    server_version = "tv-remote"
    # keep connections open between requests: each game action (a shot, a tap) then skips a fresh connection and,
    # on the secure page, a fresh TLS handshake, which is slow on many Android phones
    protocol_version = "HTTP/1.1"
    timeout = 120
    disable_nagle_algorithm = True   # send small replies at once (no 40 ms wait between headers and body)

    def log_message(self, fmt, *args):
        pass

    def is_local(self):
        return self.client_address[0] in ("127.0.0.1", "::1", "::ffff:127.0.0.1")

    def is_tv(self):
        return self.client_address[0] == SERIAL.rsplit(":", 1)[0]

    def send(self, code, body, ctype="application/json"):
        data = body if isinstance(body, bytes) else (
            json.dumps(body) if ctype == "application/json" else body).encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype + "; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def send_file(self, fn, ctype):
        """A big file the phones can cache (the person detector)."""
        try:
            size = os.path.getsize(fn)
        except OSError:
            return self.send(404, {"error": "not downloaded yet"})
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(size))
        self.send_header("Cache-Control", "public, max-age=2592000")
        self.end_headers()
        with open(fn, "rb") as f:
            shutil.copyfileobj(f, self.wfile, 1 << 16)

    def page(self, name):
        with open(os.path.join(HERE, "web", name), "rb") as f:
            self.send(200, f.read(), "text/html")

    def do_GET(self):
        path = urlparse(self.path).path
        query = parse_qs(urlparse(self.path).query)
        if path == "/desk" or path.startswith(("/desk/", "/api/desk/")) or (
                path == "/board" and query.get("view") == ["desk"]):
            return self.desk_get(path, query)
        if path == "/board":
            return self.page("game_tv.html" if query.get("view") == ["game"] else "board.html")
        if path == "/play":
            return self.page("play.html")
        if path in ("/sfx/fart_big.mp3", "/sfx/fart_squeak.mp3", "/sfx/fart_muffled.mp3"):
            return self.send_file(os.path.join(HERE, "web", path[1:]), "audio/mpeg")
        if path.startswith("/mp/") and path[4:] in MP_FILES:
            return self.send_file(os.path.join(MP_DIR, path[4:]), MP_FILES[path[4:]])
        if path == "/api/game/mp":
            if MP_STATE["state"] in ("missing", "failed") and not mp_ready():
                threading.Thread(target=fetch_mediapipe, daemon=True).start()
                MP_STATE["state"] = "downloading"
            elif mp_ready():
                MP_STATE["state"] = "ready"
            return self.send(200, MP_STATE)
        if path in ("/race.js", "/boat.js", "/boat3d.js", "/toot.js", "/tug.js", "/vendor/three.module.min.js",
                    "/tag_play.js", "/tag_body.js", "/tag_tv.js", "/tag_fx.js", "/ducks_tv.js", "/vendor/cv.js", "/vendor/aruco.js"):
            with open(os.path.join(HERE, "web", path[1:]), "rb") as f:
                return self.send(200, f.read(), "text/javascript")
        if path == "/fonts/press-start-2p.woff2":
            return self.send_file(os.path.join(HERE, "web", "fonts", "press-start-2p.woff2"), "font/woff2")
        if path == "/api/game/events":
            return self.game_events((query.get("t") or [None])[0])
        if path == "/api/game/qr.svg":
            url = join_url()
            if not url:
                return self.send(503, {"error": "no network address"})
            return self.send(200, qr.svg(url), "image/svg+xml")
        if path == "/api/sketch":
            return self.send(200, SKETCH.snapshot()[1])
        if path == "/api/sketch/events":
            return self.events()
        if not self.is_local():
            return self.send(403, {"error": "only the phone running the server can use this"})
        if path in ("/", "/index.html"):
            return self.page("index.html")
        if path == "/api/apps":
            return self.send(200, {"apps": tv_apps()})
        if path == "/api/screen":
            png = screencap()
            if png is None:
                return self.send(503, {"error": "The TV isn't reachable."})
            return self.send(200, png, "image/png")
        if path == "/api/current":
            pkg = current_app()
            return self.send(200, {"pkg": pkg, "name": app_name(pkg) if pkg else None})
        if path == "/api/game/host":
            v = GAMES.view(None, join_url())
            v["words"] = "\n".join(GAMES.custom_words)
            v["questions"] = "\n".join(" | ".join(q) for q in GAMES.custom_questions)
            return self.send(200, v)
        if path == "/api/status":
            rc, out = adb("get-state")
            return self.send(200, {"tv": SERIAL, "online": rc == 0 and out == "device"})
        self.send(404, {"error": "not found"})

    def do_POST(self):
        path = urlparse(self.path).path
        if path.startswith("/api/desk/"):
            return self.desk_post(path[len("/api/desk/"):], parse_qs(urlparse(self.path).query))
        from_tv = self.is_tv()
        if not self.is_local() and path not in PLAYER_POSTS and not (from_tv and path in TV_POSTS):
            self.close_connection = True   # its body is left unread, so don't reuse this connection
            return self.send(403, {"error": "only the phone running the server can control the TV"})
        try:
            n = int(self.headers.get("Content-Length") or 0)
            if n > 200000:
                raise ValueError("request too large")
            body = json.loads(self.rfile.read(n) or b"{}")
            result = self.route(urlparse(self.path).path, body)
        except PermissionError as e:
            self.close_connection = True
            return self.send(403, {"ok": False, "error": str(e)})
        except (ValueError, TypeError, KeyError, IndexError) as e:
            self.close_connection = True
            return self.send(400, {"ok": False, "error": str(e)})
        if result is None:
            return self.send(404, {"error": "not found"})
        self.send(200 if result.get("ok", True) else 502, result)

    def route(self, path, b):
        if path == "/api/key":
            key = str(b["key"]).upper()
            if key not in KEYS:
                raise ValueError(f"unknown key {key}")
            rc, out = shell(f"input keyevent KEYCODE_{key}")
            return {"ok": rc == 0, "out": out}
        if path == "/api/text":
            text = re.sub(r"[^A-Za-z0-9 .,@_+:/?=&!-]", "", str(b["text"]))[:200]
            if not text:
                raise ValueError("adb can only type plain letters, digits and simple symbols")
            rc, out = shell("input text " + shlex.quote(text.replace(" ", "%s")))
            return {"ok": rc == 0, "out": out}
        if path == "/api/launch":
            pkg = str(b["pkg"])
            if not PKG_RE.match(pkg):
                raise ValueError("bad package name")
            ok, out = launch(pkg)
            return {"ok": ok, "out": out}
        if path == "/api/tap":
            x, y = to_px(b["x"], b["y"])
            rc, out = shell(f"input tap {x} {y}")
            return {"ok": rc == 0, "out": out}
        if path == "/api/swipe":
            x1, y1 = to_px(b["x1"], b["y1"])
            x2, y2 = to_px(b["x2"], b["y2"])
            ms = max(50, min(3000, int(b.get("ms", 300))))
            rc, out = shell(f"input swipe {x1} {y1} {x2} {y2} {ms}")
            return {"ok": rc == 0, "out": out}
        if path == "/api/close":
            pkg = current_app()
            if not pkg or pkg in NO_CLOSE or pkg == home_pkg() or "launcher" in pkg:
                return {"ok": False, "out": "No app is open (the home screen can't be closed)."}
            rc, out = shell(f"am force-stop {pkg}")
            return {"ok": rc == 0, "out": f"Closed {app_name(pkg)}"}
        if path == "/api/youtube":
            q = str(b["q"]).strip()[:150]
            if not q:
                raise ValueError("type what to search for")
            rc, out = shell(f"am start -a android.intent.action.SEARCH -n {YT}/"
                            "com.google.android.apps.youtube.tv.activity.ShellActivity "
                            f"--es query {shlex.quote(q)}")
            return {"ok": rc == 0 and "Error" not in out, "out": out}
        if path == "/api/board/open":
            return show_on_tv()
        if path.startswith("/api/game/"):
            return self.game_route(path[len("/api/game/"):], b)
        if path == "/api/sketch/points":
            sid = str(b["id"])[:40]
            color = str(b["color"])
            if not COLOR_RE.match(color):
                raise ValueError("color must be #rrggbb")
            width = max(1, min(80, int(b["width"])))
            SKETCH.add_points(sid, color, width, check_points(b["points"]))
            return {"ok": True}
        if path == "/api/sketch/undo":
            SKETCH.undo()
            return {"ok": True}
        if path == "/api/sketch/clear":
            bg = b.get("background")
            if bg is not None and not COLOR_RE.match(str(bg)):
                raise ValueError("background must be #rrggbb")
            SKETCH.clear(bg)
            return {"ok": True}
        if path == "/api/sketch/note":
            SKETCH.set_note(str(b.get("note", ""))[:120])
            return {"ok": True}
        return None

    # ---- desktop page: the TV shows it, this phone is its mouse and keyboard. It can hold private writing,
    # so unlike the board and the games nobody else on the network can see it.
    def desk_get(self, path, query):
        if not self.is_local() and not self.is_tv():
            return self.send(403, {"error": "only the TV and the phone running the server can open this"})
        arg = lambda k: (query.get(k) or [""])[0]
        if path == "/board":
            return self.page("desk_tv.html")
        if path == "/desk/tv.js":
            with open(os.path.join(HERE, "web", "desk_tv.js"), "rb") as f:
                return self.send(200, f.read(), "text/javascript")
        if path == "/desk/app.html":
            if not os.path.exists(DESK.app):
                return self.send(404, "No page added yet", "text/plain")
            return self.send(200, DESK.app_html(), "text/html")
        if path == "/api/desk/events":
            return self.desk_events("phone" if arg("who") == "phone" else "tv")
        if path == "/api/desk/info":
            return self.send(200, DESK.info())
        if path == "/api/desk/backup":
            return self.send(200, DESK.backup())
        try:
            if path == "/api/desk/blob":
                return self.send_raw(DESK.blob(arg("id")))
            if path == "/api/desk/file":
                return self.send_raw(DESK.outbox(arg("id")))
        except ValueError as e:
            return self.send(400, {"error": str(e)})
        if path.startswith("/desk/download/") and self.is_local():
            name = unquote(path[len("/desk/download/"):])
            return self.send_raw(DESK.download(name), name)
        self.send(404, {"error": "not found"})

    def send_raw(self, fn, name=None):
        try:
            f = open(fn, "rb")
        except OSError:
            return self.send(404, {"error": "not found"})
        with f:
            self.send_response(200)
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Content-Length", str(os.fstat(f.fileno()).st_size))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            if name:
                self.send_header("Content-Disposition", "attachment; filename*=UTF-8''" + quote(name, safe=""))
            self.end_headers()
            shutil.copyfileobj(f, self.wfile, 1 << 16)

    def desk_events(self, who):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "close")
        self.close_connection = True
        self.end_headers()

        def write(ev):
            self.wfile.write(b": keepalive\n\n" if ev is None else f"data: {json.dumps(ev)}\n\n".encode())
            self.wfile.flush()
        try:
            DESK.stream(who, write)
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass

    def body_to_file(self, limit):
        """Save the request body straight to disk (photos and PDFs would be heavy in memory)."""
        left = int(self.headers.get("Content-Length") or 0)
        if not 0 <= left <= limit:
            raise ValueError(f"That file is too big (the limit is {limit >> 20} MB).")
        fn = os.path.join(DESK.dir("tmp"), uuid.uuid4().hex)
        with open(fn, "wb") as f:
            while left:
                chunk = self.rfile.read(min(left, 1 << 16))
                if not chunk:
                    break
                f.write(chunk)
                left -= len(chunk)
        if left:
            os.remove(fn)
            raise ValueError("The upload was cut off. Try again.")
        return fn

    def desk_post(self, action, query):
        origin = self.headers.get("Origin")
        same_site = not origin or urlparse(origin).netloc == self.headers.get("Host")
        tv_may = action in ("state", "backup", "blob", "download")
        if not same_site or not (self.is_local() or (tv_may and self.is_tv())):
            self.close_connection = True
            return self.send(403, {"error": "only the phone running the server can do this"})
        arg = lambda k: (query.get(k) or [""])[0]
        tmp = None
        try:
            if action in ("input", "state", "open"):
                n = int(self.headers.get("Content-Length") or 0)
                if n > 1000000:
                    raise ValueError("too much text at once")
                b = json.loads(self.rfile.read(n) or b"{}")
                if action == "open":
                    if not os.path.exists(DESK.app):
                        raise ValueError("Add the page first.")
                    out = show_on_tv("desk")
                    return self.send(200 if out["ok"] else 502, out)
                DESK.send("tv" if action == "input" else "phone", b)
                return self.send(200, {"ok": True, "tv": bool(DESK.subs["tv"])})
            if action not in ("app", "backup", "blob", "file", "download"):
                self.close_connection = True
                return self.send(404, {"error": "not found"})
            tmp = self.body_to_file((60 if action in ("app", "backup") else 300) << 20)
            out = {"ok": True}
            if action == "app":
                DESK.check_app(tmp)
                os.replace(tmp, DESK.app)
                out["name"] = DESK.title()
                DESK.send("tv", {"t": "reload"})
            elif action == "backup":
                DESK.save_backup(tmp)
            elif action == "blob":
                os.replace(tmp, DESK.blob(arg("id")))
            elif action == "file":
                out["id"] = DESK.add_file(tmp)
            elif action == "download":
                out["name"] = DESK.add_download(tmp, arg("name"))
                DESK.send("phone", {"t": "download", "name": out["name"]})
            self.send(200, out)
        except (ValueError, TypeError, KeyError, AttributeError) as e:
            self.close_connection = True
            self.send(400, {"ok": False, "error": str(e)})
        finally:
            if tmp and os.path.exists(tmp):
                os.remove(tmp)

    def game_route(self, action, b):
        t = b.get("t")
        if action == "join":
            return {"ok": True, **GAMES.join(b.get("name", ""), b.get("token"))}
        if action == "leave":
            GAMES.leave(t)
            return {"ok": True}
        if action == "guess":
            return GAMES.guess(t, b["text"])
        if action == "answer":
            return GAMES.answer(t, b["choice"])
        if action == "draw":
            color = str(b["color"])
            if not COLOR_RE.match(color):
                raise ValueError("color must be #rrggbb")
            return GAMES.draw(t, str(b["id"])[:40], color, max(1, min(80, int(b["width"]))),
                              check_points(b["points"]))
        if action == "race/input":
            return GAMES.race_input(t, b)
        if action == "race/action":
            return GAMES.race_action(t, b.get("action"))
        if action == "tug/tap":
            return GAMES.tug_tap(t, b.get("n", 1))
        if action == "tug/team":
            return GAMES.tug_team(t, b.get("team"))
        if action == "tug/rename":
            # a player renames their own team; only the host phone (no token) can rename either
            if not t and not self.is_local():
                raise PermissionError("Join the game first")
            return GAMES.tug_rename(b.get("team"), b.get("name", ""), t or None)
        if action == "tag/shot":
            m = b.get("marker")
            return GAMES.tag_shot(t, None if m is None else int(m), b.get("pid"))
        if action == "ducks/shot":
            return GAMES.ducks_shot(t, int(b.get("slot", -1)))
        if action == "tag/look":
            return GAMES.tag_look(t, b.get("look"))
        if action == "boat/toot":
            return GAMES.boat_toot(t, b.get("seat", -1), b.get("power", 0.5))
        if action == "boat/hud":
            return GAMES.boat_hud(b.get("hud"))
        if action == "boat/result":
            return GAMES.boat_result(b.get("result"))
        if action == "race/hud":
            return GAMES.race_hud(b.get("hud"))
        if action == "race/result":
            return GAMES.race_result(b.get("standings"))
        if action == "draw/edit":
            if b.get("action") not in ("undo", "clear", "skip"):
                raise ValueError("bad action")
            return GAMES.draw_edit(t, b["action"])
        # host only (other phones are stopped by PLAYER_POSTS in do_POST)
        if action == "open":
            GAMES.open(b["mode"], b.get("settings"), b.get("words"), b.get("questions"), b.get("teams"))
            shown = show_on_tv("game")
            return {"ok": True, "out": "Game open on the TV" if shown["ok"] else shown["out"]}
        if action == "show":
            return show_on_tv("game")
        if action == "start":
            GAMES.start()
            return {"ok": True}
        if action == "skip":
            GAMES.skip()
            return {"ok": True}
        if action == "end":
            GAMES.end()
            return {"ok": True}
        if action == "kick":
            GAMES.kick(str(b["id"]))
            return {"ok": True}
        return None

    def game_events(self, token):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "close")
        self.close_connection = True
        self.end_headers()

        def write(ev):
            self.wfile.write(b": keepalive\n\n" if ev is None else f"data: {json.dumps(ev)}\n\n".encode())
            self.wfile.flush()
        try:
            GAMES.stream(token, write, join_url())
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass

    def events(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "close")
        self.close_connection = True
        self.end_headers()
        try:
            seq, state = SKETCH.snapshot()
            self.wfile.write(f"data: {json.dumps({'type': 'reset', 'state': state})}\n\n".encode())
            self.wfile.flush()
            while True:
                evs, new_seq = SKETCH.wait(seq)
                if evs is None:
                    new_seq, state = SKETCH.snapshot()
                    evs = [{"type": "reset", "state": state}]
                for ev in evs:
                    self.wfile.write(f"data: {json.dumps(ev)}\n\n".encode())
                if not evs:
                    self.wfile.write(b": keepalive\n\n")
                self.wfile.flush()
                seq = new_seq
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass


class QuietServer(ThreadingHTTPServer):
    """A browser that closes a page or reloads mid-reply drops its connection; that's normal, so don't print a
    traceback for it. Anything else is still reported."""
    def handle_error(self, request, client_address):
        if isinstance(sys.exc_info()[1], (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, TimeoutError)):
            return
        super().handle_error(request, client_address)


def main():
    os.makedirs(STATE, exist_ok=True)
    srv = QuietServer(("0.0.0.0", PORT), Handler)
    srv.daemon_threads = True
    try:
        ip = local_ip()
    except OSError:
        ip = "<this-device-ip>"
    try:
        tls = ip[0].isdigit() and start_tls(ip)
    except (OSError, ssl.SSLError) as e:
        sys.stderr.write(f"Secure page not available: {e}\n")
        tls = False
    print(f"TV remote for {SERIAL}" + ("" if adb("get-state")[0] == 0 else
          "  (TV not reachable right now; the remote reconnects when it's back.\n"
          "   If it stays unreachable, check the TV's IP in its network settings and run: bash tv.sh connect <tv-ip>)"))
    print(f"  remote and sketch pad: http://127.0.0.1:{PORT}  (open in this phone's browser)")
    print(f"  board for the TV:      http://{ip}:{PORT}/board")
    print(f"  games: players join at http://{ip}:{PORT}/play")
    print(f"  Neon Tag, Pixel Ducks (camera): https://{ip}:{TLS_PORT}/play" if tls else
          "  Neon Tag needs openssl for its secure page. In Termux: pkg install openssl-tool")
    threading.Thread(target=fetch_mediapipe, daemon=True).start()
    print("  Ctrl-C to stop")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
