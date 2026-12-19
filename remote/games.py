"""Draw & Guess, Quiz buzzer, Highway Brawl, Toot Boat, Tug of War and Neon Tag: the TV shows the game, phones on the same Wi-Fi are the controllers.

One game at a time. The host (the phone running server.py) picks the game and
starts it from the remote's Games tab; players join from /play with a name and
get a secret token. Each connected screen gets its own view over a
Server-Sent Events stream, so the drawer's word never reaches guessers or the TV.
"""
import random
import re
import secrets
import threading
import time
import unicodedata

from games_data import QUESTIONS, WORDS

PLAYER_COLORS = ["#e53935", "#1e88e5", "#43a047", "#fb8c00", "#8e24aa", "#00897b",
                 "#d81b60", "#6d4c41", "#3949ab", "#c0ca33"]
MAX_PLAYERS = 10
REVEAL_SECONDS = 6
TUG_TEAM_MAX = 3
TUG_PULL = 0.022          # rope travel per (balanced) tap; the marker has to travel 1.0 to a team's line
TUG_MAX_RATE = 16         # taps per second a phone may count, so an auto-clicker can't win
# Neon Tag: phones are camera blasters, players wear printed square tags (ArUco MIP 36h12 markers)
TAG_DRONE = 33            # the bonus target the TV shows now and then
TAG_DAMAGE = 25           # four hits take you down (two while overcharged)
TAG_RESPAWN = 6.0
# Pixel Ducks, by difficulty (easy, normal, hard)
DUCK_PER_ROUND = (8, 10, 12)  # ducks per round
DUCK_CAP = (1, 2, 3)          # most ducks in the air at once (up to 4 target colours)
DUCK_LIFE = (8.0, 6.0, 4.2)   # seconds before a duck flies away
DUCK_SPEED = (38, 56, 78)     # TV pixels per second, on the 320x180 screen
DUCK_GAP = (1.6, 1.1, 0.7)    # seconds between take-offs
DUCK_GOLD = 0.1               # chance of a golden duck: faster, leaves sooner, worth 2
DUCK_BREAK = 4.5              # seconds between rounds
DUCK_SHOT_WINDOW = 1.6        # a phone must report what it saw this soon after its shot
TAG_SPAWN_SAFE = 2.0      # seconds of protection after coming back
TAG_MIN_GAP = 0.16        # fastest a phone may fire


def _norm(s):
    s = unicodedata.normalize("NFKD", s.lower())
    return "".join(c for c in s if c.isalnum())


def _close(a, b):
    """One letter off (typo-level) for words of 4+ letters."""
    if min(len(a), len(b)) < 4 or abs(len(a) - len(b)) > 1:
        return False
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return prev[-1] == 1


def parse_words(text):
    return [w.strip()[:30] for w in re.split(r"[,\n]", text or "") if w.strip()][:300]


def parse_questions(text):
    """One per line: Question | correct answer | wrong answer | wrong answer | wrong answer."""
    out = []
    for line in (text or "").splitlines():
        parts = [p.strip()[:80] for p in line.split("|") if p.strip()]
        if len(parts) >= 3:
            out.append(tuple(parts[:5]))
    return out[:200]


class Games:
    def __init__(self):
        self.cond = threading.Condition()
        self.seq = 0
        self.events = []          # (seq, event) for drawing strokes; "state" means re-render views
        self.players = {}         # token -> player
        self.mode = None          # "draw" | "quiz"
        self.phase = "idle"       # idle | lobby | turn | question | reveal | over
        self.settings = {"draw_rounds": 2, "draw_seconds": 80, "quiz_count": 10, "quiz_seconds": 20,
                         "race_laps": 2, "race_ai": 5, "boat_length": 2, "boat_bots": 0,
                         "tug_first_to": 2, "tug_balance": 1, "tag_minutes": 4, "tag_style": 0, "tag_lives": 3,
                         "duck_level": 1, "duck_rounds": 5}
        self.tug_names = {"A": "Team Blue", "B": "Team Red"}
        self.custom_words, self.custom_questions = [], []
        self.feed = []
        self.deadline = None
        self.connections = {}     # token -> open event streams
        threading.Thread(target=self._ticker, daemon=True).start()

    # ------------------------------------------------------------- plumbing
    def _publish(self, ev=None):
        self.seq += 1
        self.events.append((self.seq, ev or {"type": "state"}))
        del self.events[:-2000]
        self.cond.notify_all()

    def _say(self, text, kind="info"):
        self.feed.append({"text": text, "kind": kind})
        del self.feed[:-8]

    def _player(self, token):
        p = self.players.get(str(token or ""))
        if not p:
            raise PermissionError("You're not in the game; join again.")
        return p

    def _seconds_left(self):
        return max(0, round(self.deadline - time.time())) if self.deadline else None

    def _ticker(self):
        while True:
            time.sleep(0.05)
            with self.cond:
                if self.phase == "tug":
                    self._tug_tick()
                elif self.phase == "tag":
                    self._tag_tick()
                elif self.phase == "ducks":
                    self._ducks_tick()
                if self.deadline and time.time() >= self.deadline:
                    self.deadline = None
                    self._timeout()
                elif self.phase == "turn":
                    self._maybe_hint()

    def _timeout(self):
        if self.phase == "turn":
            self._end_turn()
        elif self.phase == "question":
            self._end_question()
        elif self.phase == "reveal":
            self._next()
        elif self.phase in ("race", "boat"):  # the TV never reported back (closed?), so stop waiting
            self._finish()

    # -------------------------------------------------------------- players
    def join(self, name, token=None):
        with self.cond:
            if token and token in self.players:
                return {"token": token, "id": self.players[token]["id"]}
            if self.phase == "idle":
                raise ValueError("No game is open yet; ask the host to pick one on the TV.")
            name = re.sub(r"[\x00-\x1f<>]", "", str(name)).strip()[:16]
            if not name:
                raise ValueError("Type your name")
            if len(self.players) >= MAX_PLAYERS:
                raise ValueError("The game is full")
            taken = {p["name"].lower() for p in self.players.values()}
            base, n = name, 2
            while name.lower() in taken:
                name, n = f"{base} {n}", n + 1
            token = secrets.token_urlsafe(16)
            used = {p["color"] for p in self.players.values()}
            color = next((c for c in PLAYER_COLORS if c not in used), PLAYER_COLORS[0])
            used_tags = {p.get("tag") for p in self.players.values()}
            self.players[token] = {"id": secrets.token_hex(4), "name": name, "score": 0, "color": color,
                                   "joined": time.time(), "last_guess": 0, "team": None,
                                   "tag": next(i for i in range(1, MAX_PLAYERS + 2) if i not in used_tags)}
            if self.mode == "tug":
                self.players[token]["team"] = self._tug_open_team()   # smaller side with room, else watch
            self._say(f"{name} joined", "join")
            self._publish()
            return {"token": token, "id": self.players[token]["id"]}

    def leave(self, token):
        with self.cond:
            p = self.players.pop(str(token), None)
            if p:
                self._say(f"{p['name']} left", "join")
                self._player_gone(token)
                self._publish()

    def kick(self, pid):
        with self.cond:
            token = next((t for t, p in self.players.items() if p["id"] == pid), None)
            if token:
                self.leave(token)

    def _player_gone(self, token):
        if self.phase == "tag":
            getattr(self, "tagg", {}).get("st", {}).pop(token, None)
        if self.phase == "ducks":
            getattr(self, "duckg", {}).get("st", {}).pop(token, None)
        if self.phase == "tug":
            getattr(self, "tug", {}).get("pending", {}).pop(token, None)
        if self.phase == "turn":
            if token == self.drawer:
                self._say("The drawer left; next turn", "info")
                self._end_turn()
            elif self._all_guessed():
                self._end_turn()
        elif self.phase == "question" and self._all_answered():
            self._end_question()

    # ----------------------------------------------------------------- host
    def open(self, mode, settings=None, words=None, questions=None, teams=None):
        if mode not in ("draw", "quiz", "race", "boat", "tug", "tag", "ducks"):
            raise ValueError("unknown game")
        with self.cond:
            self.mode, self.phase, self.deadline = mode, "lobby", None
            for k, v in (settings or {}).items():
                if k in self.settings:
                    self.settings[k] = int(v)
            s = self.settings
            s["draw_rounds"] = max(1, min(5, s["draw_rounds"]))
            s["draw_seconds"] = max(30, min(180, s["draw_seconds"]))
            s["quiz_count"] = max(3, min(30, s["quiz_count"]))
            s["quiz_seconds"] = max(5, min(60, s["quiz_seconds"]))
            s["race_laps"] = max(1, min(3, s["race_laps"]))
            s["race_ai"] = max(0, min(7, s["race_ai"]))
            s["boat_length"] = max(1, min(3, s["boat_length"]))
            s["boat_bots"] = max(0, min(3, s["boat_bots"]))
            s["tug_first_to"] = max(1, min(3, s["tug_first_to"]))
            s["tug_balance"] = 1 if s["tug_balance"] else 0
            s["tag_minutes"] = max(2, min(10, s["tag_minutes"]))
            s["tag_style"] = max(0, min(2, s["tag_style"]))
            s["tag_lives"] = max(1, min(9, s["tag_lives"]))
            s["duck_level"] = max(0, min(2, s["duck_level"]))
            s["duck_rounds"] = max(1, min(10, s["duck_rounds"]))
            if isinstance(teams, dict):
                for k in ("A", "B"):
                    if teams.get(k):
                        self.tug_names[k] = self._clean_team_name(teams[k])
            if mode == "tug":   # sort anyone already here into teams
                for p in self.players.values():
                    p["team"] = None
                for t in sorted(self.players, key=lambda t: self.players[t]["joined"]):
                    self.players[t]["team"] = self._tug_open_team()
            if words is not None:
                self.custom_words = parse_words(words)
            if questions is not None:
                self.custom_questions = parse_questions(questions)
            for p in self.players.values():
                p["score"] = 0
            self.feed = []
            self._say("Scan the code to join", "info")
            self._publish()

    def start(self):
        with self.cond:
            if self.phase not in ("lobby", "over"):
                raise ValueError("A game is already running")
            need = 2 if self.mode == "draw" else 1
            if len(self.players) < need:
                raise ValueError(f"Need at least {need} players")
            if self.mode in ("race", "boat") and len(self.players) > 4:
                raise ValueError("This game has room for 4 players; remove someone first")
            for p in self.players.values():
                p["score"] = 0
            self.feed = []
            if self.mode == "draw":
                order = sorted(self.players, key=lambda t: self.players[t]["joined"])
                self.turns = order * self.settings["draw_rounds"]
                self.turn_i = -1
                pool = self.custom_words or WORDS
                self.word_pool = random.sample(pool, len(pool))
            elif self.mode == "race":
                order = sorted(self.players.items(), key=lambda kv: kv[1]["joined"])
                self.race = {"id": secrets.token_hex(4), "seed": random.randint(1, 2 ** 31 - 1),
                             "laps": self.settings["race_laps"], "ai": self.settings["race_ai"],
                             "racers": [{"id": p["id"], "name": p["name"], "color": p["color"]} for _, p in order],
                             "hud": {}, "standings": None}
                self.phase = "race"
                self.deadline = time.time() + 15 * 60
                self._publish()
                return
            elif self.mode == "tug":
                if not self._tug_members("A") or not self._tug_members("B"):
                    raise ValueError("Each team needs at least one player")
                self.tug = {"id": secrets.token_hex(4), "score": {"A": 0, "B": 0}, "round": 1, "p": 0.0,
                            "stage": "countdown", "stage_end": time.time() + 3.5, "winner": None,
                            "pending": {}, "last": {}, "champion": None}
                self.phase = "tug"
                self._publish()
                return
            elif self.mode == "tag":
                self._tag_start()
                return
            elif self.mode == "ducks":
                self._ducks_start()
                return
            elif self.mode == "boat":
                order = sorted(self.players.items(), key=lambda kv: kv[1]["joined"])
                self.boat = {"id": secrets.token_hex(4), "seed": random.randint(1, 2 ** 31 - 1),
                             "length": {1: 6000, 2: 9000, 3: 13000}[self.settings["boat_length"]],
                             "bots": min(self.settings["boat_bots"], 4 - len(order)),
                             "crew": [{"id": p["id"], "name": p["name"], "color": p["color"]} for _, p in order],
                             "hud": {}, "result": None}
                self.phase = "boat"
                self.deadline = time.time() + 15 * 60
                self._publish()
                return
            else:
                qs = list(self.custom_questions) or []
                if len(qs) < self.settings["quiz_count"]:
                    extra = [q for q in QUESTIONS if q not in qs]
                    qs += random.sample(extra, min(len(extra), self.settings["quiz_count"] - len(qs)))
                random.shuffle(qs)
                self.questions = qs[:self.settings["quiz_count"]]
                self.q_i = -1
            self._next()

    def skip(self):
        with self.cond:
            if self.phase == "turn":
                self._end_turn()
            elif self.phase == "question":
                self._end_question()
            elif self.phase == "reveal":
                self._next()
            elif self.phase in ("race", "boat"):
                self._finish()
            elif self.phase == "tug":
                self._finish()
            elif self.phase == "tag":
                self._tag_over()
            elif self.phase == "ducks":
                self.duckg["stage"] = "over"
                self._finish()

    def end(self):
        with self.cond:
            self.mode, self.phase, self.deadline = None, "idle", None
            self.players.clear()
            self.feed = []
            self._publish()

    def _next(self):
        if self.mode == "draw":
            self._next_turn()
        else:
            self._next_question()

    def _finish(self):
        self.phase, self.deadline = "over", None
        ranked = sorted(self.players.values(), key=lambda p: -p["score"])
        if ranked:
            self._say(f"🏆 {ranked[0]['name']} wins!", "win")
        self._publish()

    # --------------------------------------------------------- draw & guess
    def _next_turn(self):
        while True:
            self.turn_i += 1
            if self.turn_i >= len(self.turns):
                return self._finish()
            if self.turns[self.turn_i] in self.players:
                break
        if not self.word_pool:
            pool = self.custom_words or WORDS
            self.word_pool = random.sample(pool, len(pool))
        self.drawer = self.turns[self.turn_i]
        self.word = self.word_pool.pop()
        self.guessed = {}
        self.strokes = []
        self.hints = set()
        self.skips_left = 2
        self.turn_points = {}
        self.phase = "turn"
        self.started = time.time()
        self.deadline = self.started + self.settings["draw_seconds"]
        self._say(f"{self.players[self.drawer]['name']} is drawing", "info")
        self._publish({"type": "strokes", "strokes": []})
        self._publish()

    def _hint_text(self, reveal_all=False):
        return " ".join("  " if c == " " else (c.upper() if reveal_all or i in self.hints or not c.isalpha() else "_")
                        for i, c in enumerate(self.word))

    def _maybe_hint(self):
        total = self.settings["draw_seconds"]
        elapsed = time.time() - self.started
        letters = [i for i, c in enumerate(self.word) if c.isalpha() and i not in self.hints]
        want = (elapsed > total * 0.5) + (elapsed > total * 0.75)
        if len(self.hints) < want and len(letters) > 2:
            self.hints.add(random.choice(letters))
            self._publish()

    def _all_guessed(self):
        guessers = [t for t in self.players if t != self.drawer]
        return bool(guessers) and all(t in self.guessed for t in guessers)

    def guess(self, token, text):
        with self.cond:
            p = self._player(token)
            if self.phase != "turn":
                return {"ok": False, "out": "Not guessing right now"}
            if token == self.drawer:
                return {"ok": False, "out": "You're drawing!"}
            if token in self.guessed:
                return {"ok": False, "out": "You already got it"}
            now = time.time()
            if now - p["last_guess"] < 0.3:
                return {"ok": False, "out": "Slow down a little"}
            p["last_guess"] = now
            text = re.sub(r"[\x00-\x1f]", "", str(text)).strip()[:40]
            if not text:
                return {"ok": False, "out": "Type a guess"}
            g, w = _norm(text), _norm(self.word)
            if g == w:
                left = max(0.0, self.deadline - now) / self.settings["draw_seconds"]
                pts = max(20, round(100 * left)) + (20 if not self.guessed else 0)
                self.guessed[token] = pts
                p["score"] += pts
                self.players[self.drawer]["score"] += 30
                self.turn_points[token] = self.turn_points.get(token, 0) + pts
                self.turn_points[self.drawer] = self.turn_points.get(self.drawer, 0) + 30
                self._say(f"✔ {p['name']} guessed it! +{pts}", "correct")
                if self._all_guessed():
                    self._end_turn()
                else:
                    self._publish()
                return {"ok": True, "result": "correct", "points": pts}
            if _close(g, w):  # near misses stay private, or everyone else would get the word
                return {"ok": True, "result": "close"}
            self._say(f"{p['name']}: {text}", "guess")
            self._publish()
            return {"ok": True, "result": "wrong"}

    def draw(self, token, sid, color, width, points):
        with self.cond:
            self._player(token)
            if self.phase != "turn" or token != self.drawer:
                return {"ok": False, "out": "It's not your turn to draw"}
            stroke = next((s for s in reversed(self.strokes) if s["id"] == sid), None)
            if stroke is None:
                if len(self.strokes) >= 2000:
                    return {"ok": False, "out": "That's a lot of drawing! Clear some first."}
                stroke = {"id": sid, "color": color, "width": width, "points": []}
                self.strokes.append(stroke)
            if len(stroke["points"]) + len(points) > 5000:
                return {"ok": False, "out": "Line too long; lift your finger and keep going"}
            stroke["points"].extend(points)
            self._publish({"type": "points", "id": sid, "color": stroke["color"], "width": stroke["width"],
                           "points": points})
            return {"ok": True}

    def draw_edit(self, token, action):
        with self.cond:
            self._player(token)
            if self.phase != "turn" or token != self.drawer:
                return {"ok": False, "out": "It's not your turn to draw"}
            if action == "undo" and self.strokes:
                self.strokes.pop()
            elif action == "clear":
                self.strokes = []
            elif action == "skip":
                if self.skips_left <= 0:
                    return {"ok": False, "out": "No skips left"}
                self.skips_left -= 1
                if not self.word_pool:
                    self.word_pool = random.sample(self.custom_words or WORDS, len(self.custom_words or WORDS))
                self.word = self.word_pool.pop()
                self.hints = set()
                self.strokes = []
                self._publish()
            self._publish({"type": "strokes", "strokes": self.strokes})
            return {"ok": True}

    def _end_turn(self):
        self.phase = "reveal"
        self.deadline = time.time() + REVEAL_SECONDS
        self._say(f"The word was {self.word.upper()}", "reveal")
        self._publish()

    # ---------------------------------------------------------- quiz buzzer
    def _next_question(self):
        self.q_i += 1
        if self.q_i >= len(self.questions):
            return self._finish()
        q = self.questions[self.q_i]
        options = list(q[1:])
        random.shuffle(options)
        self.q = {"text": q[0], "options": options, "answer": options.index(q[1])}
        self.answers = {}
        self.turn_points = {}
        self.phase = "question"
        self.started = time.time()
        self.deadline = self.started + self.settings["quiz_seconds"]
        self._publish()

    def _all_answered(self):
        return bool(self.players) and all(t in self.answers for t in self.players)

    def answer(self, token, choice):
        with self.cond:
            self._player(token)
            if self.phase != "question":
                return {"ok": False, "out": "No question right now"}
            if token in self.answers:
                return {"ok": False, "out": "Answer locked in"}
            choice = int(choice)
            if not 0 <= choice < len(self.q["options"]):
                raise ValueError("bad choice")
            self.answers[token] = (choice, time.time())
            if self._all_answered():
                self._end_question()
            else:
                self._publish()
            return {"ok": True}

    def _end_question(self):
        total = self.settings["quiz_seconds"]
        right = sorted((t for t, (c, _) in self.answers.items() if c == self.q["answer"] and t in self.players),
                       key=lambda t: self.answers[t][1])
        for i, t in enumerate(right):
            left = max(0.0, self.started + total - self.answers[t][1]) / total
            pts = 500 + round(500 * left) + (100 if i == 0 else 0)
            self.players[t]["score"] += pts
            self.turn_points[t] = pts
        self.fastest = right[0] if right else None
        self.phase = "reveal"
        self.deadline = time.time() + REVEAL_SECONDS
        self._publish()

    # -------------------------------------------------------- highway brawl
    def race_input(self, token, inp):
        with self.cond:
            p = self._player(token)
            if self.phase != "race":
                return {"ok": False, "out": "No race running"}
            self._publish({"type": "race_input", "id": p["id"],
                           **{k: bool(inp.get(k)) for k in ("l", "r", "gas", "brake")}})
            return {"ok": True}

    def race_action(self, token, action):
        with self.cond:
            p = self._player(token)
            if self.phase != "race" or action not in ("punch", "kick"):
                return {"ok": False, "out": "No race running"}
            self._publish({"type": "race_action", "id": p["id"], "action": action})
            return {"ok": True}

    def race_hud(self, hud):
        """Positions, speed and health per rider, posted by the TV twice a second."""
        with self.cond:
            if self.phase != "race" or not isinstance(hud, dict):
                return {"ok": False}
            ids = {r["id"] for r in self.race["racers"]}
            self.race["hud"] = {k: {f: v.get(f) for f in ("pos", "of", "lap", "laps", "speed", "health", "status")}
                                for k, v in hud.items() if k in ids and isinstance(v, dict)}
            self._publish()
            return {"ok": True}

    def race_result(self, standings):
        """Final order from the TV: points by place, plus 10 per knockout."""
        with self.cond:
            if self.phase != "race" or not isinstance(standings, list):
                return {"ok": False}
            by_id = {p["id"]: p for p in self.players.values()}
            clean = []
            for s in standings[:12]:
                pos = int(s.get("pos", 99))
                clean.append({"name": str(s.get("name", ""))[:16], "pos": pos, "human": s.get("id") in by_id,
                              "time": s.get("time"), "ko": int(s.get("ko") or 0)})
                p = by_id.get(s.get("id"))
                if p:
                    p["score"] += max(0, 100 - (pos - 1) * 12) + 10 * int(s.get("ko") or 0)
            self.race["standings"] = clean
            self._finish()
            return {"ok": True}

    # ------------------------------------------------------------- toot boat
    def boat_toot(self, token, seat, power):
        with self.cond:
            p = self._player(token)
            if self.phase != "boat":
                return {"ok": False, "out": "No boat trip running"}
            self._publish({"type": "boat_toot", "id": p["id"], "seat": int(seat),
                           "power": max(0.0, min(1.0, float(power)))})
            return {"ok": True}

    def boat_hud(self, hud):
        """Gas per seat, progress, time and stars, posted by the TV a few times a second."""
        with self.cond:
            if self.phase != "boat" or not isinstance(hud, dict):
                return {"ok": False}
            ids = {c["id"] for c in self.boat["crew"]}
            seats = [{"owner": s.get("owner"), "gas": float(s.get("gas") or 0)} for s in hud.get("seats", [])[:4]
                     if isinstance(s, dict) and s.get("owner") in ids]
            self.boat["hud"] = {"seats": seats, "progress": float(hud.get("progress") or 0),
                                "time": float(hud.get("time") or 0), "stars": int(hud.get("stars") or 0),
                                "status": str(hud.get("status") or "")[:12]}
            self._publish()
            return {"ok": True}

    def boat_result(self, result):
        """Co-op: the whole crew shares one score from finishing, speed and stars."""
        with self.cond:
            if self.phase != "boat" or not isinstance(result, dict):
                return {"ok": False}
            done, t = bool(result.get("finished")), result.get("time")
            stars, total = int(result.get("stars") or 0), int(result.get("total") or 0)
            pts = stars * 20 + ((300 + max(0, 300 - int(float(t)))) if done and t is not None else 0)
            for p in self.players.values():
                if any(c["id"] == p["id"] for c in self.boat["crew"]):
                    p["score"] += pts
            self.boat["result"] = {"finished": done, "time": float(t) if t is not None else None,
                                   "stars": stars, "total": total, "points": pts}
            self._finish()
            return {"ok": True}

    # ------------------------------------------------------------ tug of war
    @staticmethod
    def _clean_team_name(name):
        name = re.sub(r"[\x00-\x1f<>]", "", str(name)).strip()[:18]
        if not name:
            raise ValueError("Type a team name")
        return name

    def _tug_members(self, team):
        return [t for t, p in sorted(self.players.items(), key=lambda kv: kv[1]["joined"]) if p.get("team") == team]

    def _tug_open_team(self):
        a, b = len(self._tug_members("A")), len(self._tug_members("B"))
        if a >= TUG_TEAM_MAX and b >= TUG_TEAM_MAX:
            return None
        if a >= TUG_TEAM_MAX:
            return "B"
        if b >= TUG_TEAM_MAX:
            return "A"
        return "A" if a <= b else "B"

    def tug_team(self, token, team):
        """Switch sides (or sit out with team None) before a match starts."""
        with self.cond:
            p = self._player(token)
            if self.mode != "tug" or self.phase not in ("lobby", "over"):
                return {"ok": False, "out": "You can switch teams before the match starts"}
            if team not in ("A", "B", None):
                raise ValueError("bad team")
            if team and team != p["team"] and len(self._tug_members(team)) >= TUG_TEAM_MAX:
                return {"ok": False, "out": f"{self.tug_names[team]} is full ({TUG_TEAM_MAX} players)"}
            p["team"] = team
            self._publish()
            return {"ok": True}

    def tug_rename(self, team, name, token=None):
        """Players rename their own team; the host (token None) can rename either."""
        with self.cond:
            if token is not None:
                p = self._player(token)
                if p.get("team") != team:
                    return {"ok": False, "out": "You can only rename your own team"}
            if team not in ("A", "B"):
                raise ValueError("bad team")
            self.tug_names[team] = self._clean_team_name(name)
            self._publish()
            return {"ok": True}

    def tug_tap(self, token, count):
        """A batch of taps from one phone (sent every ~100 ms), capped to a human tapping rate."""
        with self.cond:
            p = self._player(token)
            if self.phase != "tug" or self.tug["stage"] != "pull" or p.get("team") not in ("A", "B"):
                return {"ok": False}
            now = time.time()
            since = now - self.tug["last"].get(token, now - 0.25)
            self.tug["last"][token] = now
            allowed = max(1, int(since * TUG_MAX_RATE + 1.5))
            n = max(0, min(int(count), allowed, 30))
            self.tug["pending"][token] = self.tug["pending"].get(token, 0) + n
            return {"ok": True}

    def _tug_tick(self):
        g, now = self.tug, time.time()
        if g["stage"] == "countdown":
            if now >= g["stage_end"]:
                g["stage"] = "pull"
                g["last"] = {}
                self._publish()
            return
        if g["stage"] == "roundover":
            if now >= g["stage_end"]:
                if g["score"][g["winner"]] >= self.settings["tug_first_to"]:
                    g["champion"] = g["winner"]
                    self.feed = []
                    self._say(f"🏆 {self.tug_names[g['winner']]} win the match!", "win")
                    self.phase, self.deadline = "over", None
                    self._publish()
                else:
                    g.update(round=g["round"] + 1, p=0.0, stage="countdown", stage_end=now + 3.5, winner=None)
                    self._publish()
            return
        # pulling: every teammate's taps add up; with "balance" on, a smaller team's taps count for more
        members = {k: self._tug_members(k) for k in ("A", "B")}
        if not members["A"] or not members["B"]:
            return self._tug_round_won("B" if not members["A"] else "A")
        taps = {"A": 0, "B": 0}
        by_id = {}
        for token, n in g["pending"].items():
            p = self.players.get(token)
            if p and p.get("team") in taps and n:
                taps[p["team"]] += n
                by_id[p["id"]] = n
        g["pending"] = {}
        if not by_id:
            return
        if self.settings["tug_balance"]:
            avg = (len(members["A"]) + len(members["B"])) / 2
            force = {k: taps[k] * avg / len(members[k]) for k in taps}
        else:
            force = taps
        g["p"] = max(-1.0, min(1.0, g["p"] + (force["A"] - force["B"]) * TUG_PULL))
        self._publish({"type": "tug", "p": round(g["p"], 4), "taps": by_id,
                       "team_taps": taps})
        if g["p"] >= 1:
            self._tug_round_won("A")
        elif g["p"] <= -1:
            self._tug_round_won("B")

    def _tug_round_won(self, team):
        g = self.tug
        g["score"][team] += 1
        g["winner"], g["stage"], g["stage_end"] = team, "roundover", time.time() + 3.5
        for t in self._tug_members(team):
            self.players[t]["score"] += 100
        self._say(f"{self.tug_names[team]} win round {g['round']}!", "win")
        self._publish()

    # -------------------------------------------------------------- neon tag
    def _tag_start(self):
        order = sorted(self.players, key=lambda t: self.players[t]["joined"])
        style = self.settings["tag_style"]
        if style == 1 and len(order) < 2:
            raise ValueError("Team play needs at least 2 players")
        for i, t in enumerate(order):
            self.players[t]["team"] = ("A" if i % 2 == 0 else "B") if style == 1 else None
        now = time.time()
        self.tagg = {"id": secrets.token_hex(4), "stage": "countdown", "stage_end": now + 5, "end": None,
                     "drone": None, "next_drone": now + 25, "team_score": {"A": 0, "B": 0},
                     "st": {t: self._tag_fresh() for t in order}}
        self.phase, self.deadline = "tag", None
        self._publish()

    def _tag_fresh(self):
        return {"hp": 100, "shield": 0, "down_until": 0, "spawn_until": 0, "boost_until": 0, "kills": 0, "deaths": 0,
                "hits": 0, "shots": 0, "lives": self.settings["tag_lives"], "out": False, "last_shot": 0, "by": None}

    def _tag_tick(self):
        g, now = self.tagg, time.time()
        if g["stage"] == "countdown":
            if now >= g["stage_end"]:
                g["stage"], g["end"] = "play", now + self.settings["tag_minutes"] * 60
                g["next_drone"] = now + random.uniform(15, 25)
                self._publish({"type": "tag_fx", "kind": "go"})
                self._publish()
            return
        if g["stage"] != "play":
            return
        changed = False
        for t, st in g["st"].items():
            if st["down_until"] and now >= st["down_until"] and not st["out"]:
                st.update(hp=100, down_until=0, spawn_until=now + TAG_SPAWN_SAFE, by=None)
                changed = True
                p = self.players.get(t)
                if p:
                    self._publish({"type": "tag_fx", "kind": "respawn", "to": p["id"]})
        d = g["drone"]
        if d and now >= d["until"]:
            g["drone"], g["next_drone"], changed = None, now + random.uniform(18, 30), True
        elif not d and now >= g["next_drone"]:
            g["drone"] = {"id": TAG_DRONE, "kind": random.choice(["shield", "overcharge", "points"]), "until": now + 9,
                          "x": round(random.uniform(0.3, 0.7), 2), "y": round(random.uniform(0.38, 0.62), 2)}
            self._publish({"type": "tag_fx", "kind": "drone"})
            changed = True
        if changed:
            self._publish()
        if now >= g["end"]:
            self._tag_over()
        elif self.settings["tag_style"] == 2 and len(g["st"]) > 1:
            alive = [t for t, st in g["st"].items() if not st["out"] and t in self.players]
            if len(alive) <= 1:
                self._tag_over()

    def _tag_over(self):
        g = self.tagg
        g["stage"], g["drone"] = "over", None
        self.feed = []
        if self.settings["tag_style"] == 1:
            a, b = g["team_score"]["A"], g["team_score"]["B"]
            self._say("🤝 It's a draw!" if a == b else f"🏆 Team {'Blue' if a > b else 'Red'} wins {max(a, b)}–{min(a, b)}!", "win")
            self.phase, self.deadline = "over", None
            self._publish()
        else:
            self._finish()

    def tag_look(self, token, look):
        """A player's outfit colours, from their selfie scan: how other phones tell who they're aiming at."""
        with self.cond:
            p = self._player(token)
            if not isinstance(look, list) or not 8 <= len(look) <= 64:
                raise ValueError("bad outfit scan")
            p["look"] = [round(max(0.0, min(1.0, float(x))), 3) for x in look]
            self._publish()
            return {"ok": True}

    def tag_shot(self, token, marker, pid=None):
        """A trigger pull from one phone: `pid` is the player its camera recognised under the crosshair,
        `marker` the bonus target on the TV, both None for a miss."""
        with self.cond:
            p = self._player(token)
            g = getattr(self, "tagg", None)
            if self.phase != "tag" or not g or g["stage"] != "play" or token not in g["st"]:
                return {"ok": True, "hit": False, "why": "not playing"}
            me, now = g["st"][token], time.time()
            if me["out"] or me["down_until"]:
                return {"ok": True, "hit": False, "why": "down"}
            if now - me["last_shot"] < TAG_MIN_GAP:
                return {"ok": True, "hit": False, "why": "too fast"}
            me["last_shot"] = now
            me["shots"] += 1
            me["spawn_until"] = 0          # shooting ends your spawn protection
            if marker is None and not pid:
                return {"ok": True, "hit": False}
            if marker is not None and int(marker) == TAG_DRONE:
                d = g["drone"]
                if not d:
                    return {"ok": True, "hit": False}
                g["drone"], g["next_drone"] = None, now + random.uniform(18, 30)
                me["hits"] += 1
                if d["kind"] == "shield":
                    me["shield"] = 50
                elif d["kind"] == "overcharge":
                    me["boost_until"] = now + 12
                else:
                    p["score"] += 60
                p["score"] += 20
                self._say(f"{p['name']} grabbed the {d['kind']}!", "correct")
                self._publish({"type": "tag_fx", "kind": "drone_hit", "by": p["id"], "bonus": d["kind"]})
                self._publish()
                return {"ok": True, "hit": True, "drone": d["kind"]}
            if pid:
                victim_t = next((t for t, q in self.players.items() if q["id"] == pid and t in g["st"]), None)
            else:
                victim_t = None
            if not victim_t or victim_t == token:
                return {"ok": True, "hit": False}
            v, vs = self.players[victim_t], g["st"][victim_t]
            if self.settings["tag_style"] == 1 and v.get("team") == p.get("team"):
                return {"ok": True, "hit": False, "why": "teammate", "name": v["name"]}
            if vs["out"] or vs["down_until"]:
                return {"ok": True, "hit": False, "why": "already down", "name": v["name"]}
            if now < vs["spawn_until"]:
                return {"ok": True, "hit": False, "why": "protected", "name": v["name"]}
            dmg = TAG_DAMAGE * (2 if now < me["boost_until"] else 1)
            soak = min(vs["shield"], dmg)
            vs["shield"] -= soak
            vs["hp"] = max(0, vs["hp"] - (dmg - soak))
            me["hits"] += 1
            p["score"] += 10
            ko = vs["hp"] <= 0
            if ko:
                me["kills"] += 1
                vs["deaths"] += 1
                vs["by"] = p["name"]
                p["score"] += 50
                if self.settings["tag_style"] == 1 and p.get("team") in ("A", "B"):
                    g["team_score"][p["team"]] += 1
                if self.settings["tag_style"] == 2:
                    vs["lives"] -= 1
                    vs["out"] = vs["lives"] <= 0
                vs["down_until"] = now + TAG_RESPAWN if not vs["out"] else 0
                self._say(f"{p['name']} ⚡ {v['name']}" + (" (out!)" if vs["out"] else ""), "win")
            self._publish({"type": "tag_hit", "by": p["id"], "to": v["id"], "dmg": dmg, "ko": ko,
                           "hp": vs["hp"], "shield": vs["shield"], "by_name": p["name"], "to_name": v["name"]})
            self._publish()
            return {"ok": True, "hit": True, "ko": ko, "name": v["name"], "hp": vs["hp"], "out": vs["out"]}

    def _tag_view(self, me_token):
        g = getattr(self, "tagg", None)
        out = {"style": self.settings["tag_style"], "minutes": self.settings["tag_minutes"], "lives": self.settings["tag_lives"],
               "drone_tag": TAG_DRONE, "respawn": TAG_RESPAWN}
        now = time.time()
        roster = []
        for t, p in sorted(self.players.items(), key=lambda kv: kv[1]["joined"]):
            r = {"id": p["id"], "name": p["name"], "color": p["color"], "tag": p.get("tag"), "team": p.get("team"), "score": p["score"],
                 "look": p.get("look")}
            st = g["st"].get(t) if g and self.phase in ("tag", "over") else None
            if st:
                r.update(hp=st["hp"], shield=st["shield"], kills=st["kills"], deaths=st["deaths"], lives=st["lives"], out=st["out"],
                         down=round(max(0, st["down_until"] - now), 1) if st["down_until"] else 0,
                         safe=now < st["spawn_until"], boost=round(max(0, st["boost_until"] - now), 1), by=st["by"],
                         acc=round(100 * st["hits"] / st["shots"]) if st["shots"] else None)
            roster.append(r)
        out["roster"] = roster
        if g and self.phase in ("tag", "over"):
            d = g["drone"]
            out.update(id=g["id"], stage=g["stage"], team_score=g["team_score"],
                       left=round(max(0, (g["stage_end"] if g["stage"] == "countdown" else g["end"] or now) - now), 1),
                       drone=dict(d, left=round(d["until"] - now, 1)) if d else None)
        if me_token and me_token in self.players:
            out["you_tag"] = self.players[me_token].get("tag")
        return out

    # ------------------------------------------------------------ pixel ducks
    # Ducks fly on the TV; players aim their phone cameras at them. When someone fires, the TV flashes black with
    # a bright coloured box over each live duck (one colour per duck), and the phone reports the colour under its
    # crosshair. Most ducks wins.
    def _ducks_start(self):
        lvl = self.settings["duck_level"]
        now = time.time()
        self.duckg = {"id": secrets.token_hex(4), "stage": "countdown", "stage_end": now + 5, "round": 1,
                      "rounds": self.settings["duck_rounds"], "per_round": DUCK_PER_ROUND[lvl], "spawned": 0,
                      "live": {}, "next_spawn": 0, "next_id": 1, "round_hits": 0, "round_tally": {},
                      "st": {t: {"hits": 0, "shots": 0, "shot": None} for t in self.players}}
        self.phase, self.deadline = "ducks", None
        self._publish()

    def _duck_rules(self):
        g, lvl = self.duckg, self.settings["duck_level"]
        k = 1 + 0.08 * (g["round"] - 1)                    # every round a little faster and shorter-lived
        return {"life": DUCK_LIFE[lvl] / k, "speed": round(DUCK_SPEED[lvl] * k, 1), "cap": DUCK_CAP[lvl],
                "gap": DUCK_GAP[lvl] / k}

    def _ducks_tick(self):
        g, now = self.duckg, time.time()
        if g["stage"] in ("countdown", "break"):
            if now >= g["stage_end"]:
                if g["stage"] == "break":
                    g["round"] += 1
                g.update(stage="play", spawned=0, round_hits=0, round_tally={}, next_spawn=now + 0.6)
                self._publish({"type": "duck_fx", "kind": "round", "round": g["round"]})
                self._publish()
            return
        if g["stage"] != "play":
            return
        changed = False
        for did, d in list(g["live"].items()):
            if now >= d["until"]:
                del g["live"][did]
                self._publish({"type": "duck_fx", "kind": "escape", "duck": did})
                changed = True
        r = self._duck_rules()
        if g["spawned"] < g["per_round"] and len(g["live"]) < r["cap"] and now >= g["next_spawn"]:
            used = {d["slot"] for d in g["live"].values()}
            slot = next(i for i in range(4) if i not in used)
            gold = random.random() < DUCK_GOLD
            did, g["next_id"] = g["next_id"], g["next_id"] + 1
            g["live"][did] = {"id": did, "slot": slot, "seed": random.randint(1, 2 ** 31 - 1), "born": now,
                              "until": now + r["life"] * (0.75 if gold else 1), "speed": r["speed"] * (1.3 if gold else 1),
                              "gold": gold}
            g["spawned"] += 1
            g["next_spawn"] = now + r["gap"] * random.uniform(0.7, 1.3)
            self._publish({"type": "duck_fx", "kind": "spawn", "duck": did})
            changed = True
        if g["spawned"] >= g["per_round"] and not g["live"]:
            self.feed = []
            if g["round"] >= g["rounds"]:
                g["stage"] = "over"
                self._finish()
                return
            g.update(stage="break", stage_end=now + DUCK_BREAK)
            changed = True
        if changed:
            self._publish()

    def ducks_shot(self, token):
        """A player pulled the trigger: flash the targets on the TV and remember which duck wore which colour."""
        with self.cond:
            p = self._player(token)
            if self.phase != "ducks" or self.duckg["stage"] != "play":
                return {"ok": False, "why": "not playing"}
            g, now = self.duckg, time.time()
            st = g["st"].setdefault(token, {"hits": 0, "shots": 0, "shot": None})
            if st["shot"] and now - st["shot"]["t"] < 0.15:
                return {"ok": False, "why": "too fast"}
            st["shots"] += 1
            sid = secrets.token_hex(3)
            st["shot"] = {"id": sid, "t": now, "slots": {d["slot"]: did for did, d in g["live"].items()}, "used": False}
            self._publish({"type": "duck_flash", "by": p["id"]})
            return {"ok": True, "shot": sid, "targets": len(g["live"])}

    def ducks_hit(self, token, shot, slot):
        """The phone saw a target colour under its crosshair during the flash after its shot."""
        with self.cond:
            p = self._player(token)
            if self.phase != "ducks":
                return {"ok": True, "hit": False, "why": "not playing"}
            g, now = self.duckg, time.time()
            st = g["st"].get(token)
            s = st and st["shot"]
            if not s or s["id"] != shot or s["used"] or now - s["t"] > DUCK_SHOT_WINDOW:
                return {"ok": True, "hit": False, "why": "late"}
            did = s["slots"].get(slot)
            if did is None:   # a duck that took off between the shot and the flash still counts
                did = next((i for i, d in g["live"].items() if d["slot"] == slot), None)
            d = g["live"].get(did) if did is not None else None
            if not d:
                return {"ok": True, "hit": False, "why": "gone"}
            s["used"] = True
            del g["live"][did]
            pts = 2 if d["gold"] else 1
            st["hits"] += 1
            p["score"] += pts
            g["round_hits"] += 1
            g["round_tally"][p["id"]] = g["round_tally"].get(p["id"], 0) + pts
            self._publish({"type": "duck_hit", "by": p["id"], "name": p["name"], "color": p["color"], "duck": did,
                           "gold": d["gold"], "pts": pts})
            self._publish()
            return {"ok": True, "hit": True, "pts": pts, "gold": d["gold"]}

    def _ducks_view(self, me_token):
        g = getattr(self, "duckg", None)
        lvl = self.settings["duck_level"]
        out = {"level": lvl, "rounds": self.settings["duck_rounds"], "per_round": DUCK_PER_ROUND[lvl]}
        now = time.time()
        roster = []
        for t, p in sorted(self.players.items(), key=lambda kv: kv[1]["joined"]):
            r = {"id": p["id"], "name": p["name"], "color": p["color"], "score": p["score"]}
            st = g["st"].get(t) if g and self.phase in ("ducks", "over") else None
            if st:
                r.update(hits=st["hits"], shots=st["shots"], acc=round(100 * st["hits"] / st["shots"]) if st["shots"] else None)
            roster.append(r)
        out["roster"] = roster
        if g and self.phase in ("ducks", "over"):
            stage = "over" if self.phase == "over" else g["stage"]
            out.update(id=g["id"], stage=stage, round=g["round"], spawned=g["spawned"], round_hits=g["round_hits"],
                       round_tally=g["round_tally"],
                       left=round(max(0, g["stage_end"] - now), 1) if stage in ("countdown", "break") else 0,
                       ducks=[{"id": d["id"], "slot": d["slot"], "seed": d["seed"], "speed": d["speed"], "gold": d["gold"],
                               "age": round(now - d["born"], 2), "left": round(d["until"] - now, 2)}
                              for d in g["live"].values()])
        return out

    # ---------------------------------------------------------------- views
    def _public_players(self):
        return [{"id": p["id"], "name": p["name"], "score": p["score"], "color": p["color"],
                 "online": self.connections.get(t, 0) > 0}
                for t, p in sorted(self.players.items(), key=lambda kv: -kv[1]["score"])]

    def view(self, token=None, join_url=None):
        """What one screen may see: the TV (no token) or a player."""
        with self.cond:
            v = {"mode": self.mode, "phase": self.phase, "seconds": self._seconds_left(),
                 "players": self._public_players(), "feed": self.feed[-8:], "join_url": join_url,
                 "settings": self.settings}
            me = self.players.get(token) if token else None
            if token and not me:
                v["you"] = None
                return v
            if me:
                v["you"] = {"id": me["id"], "name": me["name"], "score": me["score"], "color": me["color"]}
            if self.mode == "draw" and self.phase in ("turn", "reveal"):
                d = self.players.get(self.drawer)
                v["draw"] = {"drawer": d["name"] if d else "—", "drawer_id": d["id"] if d else None,
                             "hint": self._hint_text(reveal_all=self.phase == "reveal"),
                             "turn": self.turn_i + 1, "turns": len(self.turns),
                             "guessed": [self.players[t]["name"] for t in self.guessed if t in self.players],
                             "points": {self.players[t]["id"]: pts for t, pts in self.turn_points.items()
                                        if t in self.players}}
                if self.phase == "reveal":
                    v["draw"]["word"] = self.word
                if me:
                    v["draw"]["you_draw"] = token == self.drawer
                    v["draw"]["you_guessed"] = token in self.guessed
                    if token == self.drawer:
                        v["draw"]["word"] = self.word
                        v["draw"]["skips_left"] = self.skips_left
            if self.mode == "race" and self.phase in ("race", "over") and getattr(self, "race", None):
                r = self.race
                v["race"] = {"id": r["id"], "seed": r["seed"], "laps": r["laps"], "ai": r["ai"],
                             "racers": r["racers"], "standings": r["standings"]}
                if me:
                    v["race"]["hud"] = r["hud"].get(me["id"])
                    v["race"]["racing"] = any(x["id"] == me["id"] for x in r["racers"])
            if self.mode == "boat" and self.phase in ("boat", "over") and getattr(self, "boat", None):
                b = self.boat
                v["boat"] = {"id": b["id"], "seed": b["seed"], "length": b["length"], "crew": b["crew"], "bots": b["bots"],
                             "result": b["result"], "hud": b["hud"]}
                if me:
                    v["boat"]["aboard"] = any(c["id"] == me["id"] for c in b["crew"])
            if self.mode == "tug":
                roster = lambda k: [{"id": self.players[t]["id"], "name": self.players[t]["name"]} for t in self._tug_members(k)]
                g = getattr(self, "tug", None) if self.phase in ("tug", "over") else None
                v["tug"] = {"names": dict(self.tug_names), "A": roster("A"), "B": roster("B"),
                            "watching": [{"id": p["id"], "name": p["name"]} for p in self.players.values() if not p.get("team")],
                            "first_to": self.settings["tug_first_to"], "max": TUG_TEAM_MAX,
                            "balance": bool(self.settings["tug_balance"])}
                if g:
                    v["tug"].update(id=g["id"], score=g["score"], round=g["round"], p=g["p"], stage=g["stage"],
                                    winner=g["winner"], champion=g["champion"],
                                    stage_left=max(0, round(g["stage_end"] - time.time(), 1)))
                if me:
                    v["tug"]["you_team"] = me.get("team")
            if self.mode == "tag":
                v["tag"] = self._tag_view(token)
            if self.mode == "ducks":
                v["ducks"] = self._ducks_view(token)
            if self.mode == "quiz" and self.phase in ("question", "reveal"):
                v["quiz"] = {"index": self.q_i + 1, "total": len(self.questions), "question": self.q["text"],
                             "options": self.q["options"], "answered": len(self.answers),
                             "answered_ids": [self.players[t]["id"] for t in self.answers if t in self.players]}
                if self.phase == "reveal":
                    v["quiz"]["answer"] = self.q["answer"]
                    v["quiz"]["points"] = {self.players[t]["id"]: pts for t, pts in self.turn_points.items()
                                           if t in self.players}
                    f = self.players.get(self.fastest) if self.fastest else None
                    v["quiz"]["fastest"] = f["name"] if f else None
                if me and token in self.answers:
                    v["quiz"]["your_choice"] = self.answers[token][0]
            return v

    def strokes_now(self):
        with self.cond:
            return list(self.strokes) if self.mode == "draw" and self.phase in ("turn", "reveal") else []

    def stream(self, token, write, join_url):
        """Feed one screen until it disconnects. `write(dict)` sends one event."""
        with self.cond:
            seq = self.seq
            if token:
                self.connections[token] = self.connections.get(token, 0) + 1
                self._publish()
        try:
            write({"type": "view", "view": self.view(token, join_url)})
            write({"type": "strokes", "strokes": self.strokes_now()})
            last_beat = time.time()
            while True:
                with self.cond:
                    self.cond.wait_for(lambda: self.seq > seq, 1.0)
                    evs = [e for s, e in self.events if s > seq]
                    stale = self.events and seq < self.events[0][0] - 1
                    seq = self.seq
                if stale:
                    write({"type": "strokes", "strokes": self.strokes_now()})
                    evs = [e for e in evs if e["type"] == "state"][:1]
                state_changed = False
                for e in evs:
                    if e["type"] == "state":
                        state_changed = True
                    else:
                        write(e)
                # once a second the countdown changes, so refresh the view then too
                if state_changed or (self.deadline and time.time() - last_beat >= 1):
                    write({"type": "view", "view": self.view(token, join_url)})
                    last_beat = time.time()
                elif time.time() - last_beat >= 15:
                    write(None)  # keepalive
                    last_beat = time.time()
        finally:
            with self.cond:
                if token:
                    self.connections[token] = self.connections.get(token, 1) - 1
                    self._publish()
