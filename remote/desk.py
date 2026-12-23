"""A desktop-style web page (one HTML file) on the TV, driven by a cursor on the phone.

The page itself is added from the phone and stays in state/desk/, never in the repo. The TV shows it in
/board?view=desk; the phone's trackpad and keyboard events are streamed to that page. Whatever the page
saves in the TV's browser is also copied here, because the TV ties browser storage to this phone's IP
address: when the router hands out a new one, the TV page restores itself from this copy.
"""
import hashlib
import html
import json
import os
import queue
import re
import shutil
import threading
import time
import uuid

# Lamplight keeps its 3D renderer private. This hands it to the TV page so a weak TV can draw less often and at a
# lower resolution. It changes only what is sent to the TV; without this exact text nothing is changed.
LIGHTEN = (b"window.__lamplight={hold:!1,",
           b"window.__lamplight={hold:!1,gl:Aa,scene:Ra,res(v){ud=v;eo=0;Cd()},")
HOOK = b"<script>parent.deskHook&&parent.deskHook(window)</script>"


def safe_name(name):
    name = re.sub(r'[\x00-\x1f/\\:*?"<>|]', "_", str(name)).strip(" .")[:120]
    return name or "file"


class Desk:
    def __init__(self, root):
        self.root = root
        self.app = os.path.join(root, "app.html")
        self.lock = threading.Lock()
        self.subs = {"tv": set(), "phone": set()}

    def dir(self, name):
        d = os.path.join(self.root, name)
        os.makedirs(d, exist_ok=True)
        return d

    # ---- the page
    def title(self):
        try:
            with open(self.app, "rb") as f:
                head = f.read(65536).decode("utf-8", "replace")
        except OSError:
            return None
        m = re.search(r"<title[^>]*>(.*?)</title>", head, re.I | re.S)
        return (html.unescape(m.group(1)).strip()[:60] if m else "") or "Desktop page"

    def check_app(self, tmp):
        with open(tmp, "rb") as f:
            head = f.read(4096).lower()
        if b"<html" not in head and b"<!doctype html" not in head:
            raise ValueError("That isn't a web page. Pick the .html file.")

    def app_html(self):
        """The page with one line added first, so the TV page can connect the cursor before it starts."""
        with open(self.app, "rb") as f:
            data = f.read()
        m = re.search(rb"<head[^>]*>", data[:65536], re.I) or re.search(rb"<html[^>]*>", data[:65536], re.I)
        at = m.end() if m else 0
        if data.count(LIGHTEN[0]) == 1:
            data = data.replace(*LIGHTEN)
        return data[:at] + HOOK + data[at:]

    def info(self):
        d = os.path.join(self.root, "downloads")
        files = sorted(os.listdir(d), key=lambda n: -os.path.getmtime(os.path.join(d, n))) if os.path.isdir(d) else []
        saved = os.path.join(self.root, "backup.json")
        return {"name": self.title(), "tv": bool(self.subs["tv"]), "downloads": files[:10],
                "saved": int(os.path.getmtime(saved)) if os.path.exists(saved) else None}

    # ---- live events
    def send(self, who, ev):
        with self.lock:
            for q in self.subs[who]:
                q.put(ev)

    def stream(self, who, write):
        q = queue.Queue()
        with self.lock:
            self.subs[who].add(q)
        try:
            if who == "tv":
                self.send("phone", {"t": "tv", "on": True})
            write({"t": "hello"})
            while True:
                try:
                    write(q.get(timeout=10))
                except queue.Empty:
                    write(None)
        finally:
            with self.lock:
                self.subs[who].discard(q)
            if who == "tv":
                self.send("phone", {"t": "tv", "on": bool(self.subs["tv"])})

    # ---- what the page saved
    def blob(self, bid):
        return os.path.join(self.dir("blobs"), hashlib.sha256(bid.encode()).hexdigest())

    def backup(self):
        try:
            with open(os.path.join(self.root, "backup.json"), "rb") as f:
                return f.read()
        except OSError:
            return b"null"

    def save_backup(self, tmp):
        with open(tmp, "rb") as f:
            new = json.load(f)
        if not isinstance(new, dict) or not isinstance(new.get("rev"), (int, float)):
            raise ValueError("not a backup")
        cur, prev = (os.path.join(self.root, n) for n in ("backup.json", "backup.prev.json"))
        with self.lock:
            old = json.loads(self.backup()) or {}
            if old.get("rev", 0) > new["rev"]:
                raise ValueError("a newer copy is already saved")
            if old:
                shutil.copyfile(cur, prev)
            os.replace(tmp, cur)
            keep = {os.path.basename(self.blob(b)) for v in (old, new) for b in v.get("blobs", [])}
            d = self.dir("blobs")
            for n in os.listdir(d):
                if n not in keep:
                    os.remove(os.path.join(d, n))

    # ---- files going each way
    def add_file(self, tmp):
        d = self.dir("outbox")
        for n in os.listdir(d):      # the TV fetches these within seconds; clear out earlier ones
            if time.time() - os.path.getmtime(os.path.join(d, n)) > 3600:
                os.remove(os.path.join(d, n))
        fid = uuid.uuid4().hex
        os.replace(tmp, os.path.join(self.dir("outbox"), fid))
        return fid

    def outbox(self, fid):
        if not re.fullmatch(r"[0-9a-f]{32}", fid):
            raise ValueError("bad file id")
        return os.path.join(self.dir("outbox"), fid)

    def add_download(self, tmp, name):
        d, name = self.dir("downloads"), safe_name(name)
        base, ext = os.path.splitext(name)
        n = 1
        while os.path.exists(os.path.join(d, name)):
            n += 1
            name = f"{base} ({n}){ext}"
        os.replace(tmp, os.path.join(d, name))
        return name

    def download(self, name):
        return os.path.join(self.dir("downloads"), safe_name(name))
