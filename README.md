# tv.sh: clean up and control an Android TV over ADB

One script, run from your computer, that cleans ads and bloat off an Android TV
without uninstalling anything, makes it feel faster, installs open-source apps
from their official GitHub releases, and plays a YouTube video with real remote
key presses. Every change is recorded and can be undone.

## Your TV

From the Settings → About photo:

| | |
|---|---|
| Model | "Smart TV": a white-label set, no brand model name |
| OS | **Android TV OS 11**, build RP1A.200622.001 (not Google TV) |
| Security patch | 5 December 2024 |
| Kernel | 4.14.187 |
| Firmware | V8-R51AT01-LF1V126.020732 (likely a Realtek RTD2851-based board; `./tv.sh info` prints the real chip) |

It runs Android TV, so ADB works and everything below applies.

**More than one TV?** Each TV keeps its own backups and undo list in `state/tvs/<model>-<android id>/`, chosen
automatically when you connect, so `backup`, `scan`, `apply` and `undo` always act on the TV you're connected to.
Switch TVs with `./tv.sh connect <other-tv-ip>`. Backups made before this change move into their TV's folder the
next time that TV is connected.

## 1. On the TV, with the remote

1. **Turn on Developer options:** press **Settings** (gear) → **Device Preferences** → **About**,
   scroll down to **Android TV OS build** and press **OK 7 times** until it says "You are now a developer".
2. Press **Back** once → **Developer options** (now in Device Preferences) → turn on **USB debugging**.
   If the list also has **Wireless debugging** or **Network debugging**, turn that on too.
3. **Find the IP:** **Settings** → **Network & Internet** → select your Wi-Fi network → note the **IP address**
   (or **Device Preferences → About → Status → IP address**).

## 2. On your computer (macOS or Linux; on Windows use WSL or Git Bash)

```bash
./tv.sh install-adb            # only if adb is missing; downloads Google's platform-tools
./tv.sh monitor                # in a second terminal: live command log + logcat
./tv.sh connect 192.168.1.23   # use your TV's IP; then press OK on "Allow USB debugging?"
```

- **Connection refused?** On the TV: Developer options → **Wireless debugging** → **Pair device with pairing code**, then
  `./tv.sh pair <ip:pairing-port> <code>` and `./tv.sh connect <ip:port>` with the port shown under *IP address & Port*.
- **macOS "No route to host"?** System Settings → Privacy & Security → **Local Network** → turn on your terminal app,
  quit and reopen it, retry.

## 3. Clean up (nothing changes until you type APPLY)

```bash
./tv.sh backup    # saves the package list, every setting it will touch, and state/undo.sh
./tv.sh scan      # prints the proposal; nothing changes
./tv.sh apply     # shows the plan again and waits for you to type APPLY
```

What `scan` proposes:

- **Disable** (`pm disable-user`, never uninstall) packages that are ad, recommendation, feedback or demo apps:
  Google Feedback, the TV recommendations services, retail demo, and vendor packages whose names say ads/demo/feedback.
- **Never touched:** live TV, tuner and TV-input apps, content providers, the launcher, Play Services and Play Store,
  keyboards and input methods, voice search, setup, System UI, Settings, remotes, Bluetooth, WebView, updaters,
  and **anything it can't identify** (those go to `state/kept.txt`).
- **Settings:** window, transition and animator animation scales to **0.5**; Private DNS to **dns.adguard-dns.com**
  (blocks ad domains). If the TV loses internet after the DNS change, `apply` puts the old DNS setting back by itself.

Each proposed package shows its version, whether it's a system or user-installed app, its installer and first install date.
For anything in `state/kept.txt` you're curious about: `./tv.sh pkg-info <package>`.

Edit `state/proposal.tsv` to remove any line you want to keep before running `apply`.

## 4. Apps and YouTube

```bash
./tv.sh install-app                        # TV Bro browser, latest release from github.com/truefedex/tv-bro
./tv.sh install-app owner/repo [pattern]   # any other project's official GitHub release APK
./tv.sh play "lofi hip hop radio"          # opens YouTube, searches, plays
./tv.sh play --profile 2 "..."             # picks the 2nd profile on "Who's watching?"
./tv.sh play-url https://www.youtube.com/watch?v=...
```

`install-app` only accepts URLs under `https://github.com/<owner>/<repo>/releases/download/`, picks the APK
matching the TV's CPU, and checks the SHA-256 against GitHub's published digest when the release has one.

`play` steps you can watch on the TV: **Wake → Home → open YouTube → "Who's watching?" → Search → type → Enter →
check results → OK → confirm playing**. Before every OK it reads the screen (UI tree, or OCR with `tesseract` if installed);
when it can't confirm, it saves a screenshot, opens it, and asks you. Playback is confirmed from Android's media
session, because screenshots of a playing video are black (DRM). If YouTube asks you to sign in, it stops; it never
signs in or types passwords.

## 5. Phone remote and sketch board

A remote for your phone, plus a drawing board on the TV that updates live as you draw.

```bash
pkg install python                                    # Termux, once
bash tv.sh install-app guptamanas8-eng/Rea sketchboard # the TV app, once
bash tv.sh remote                                     # start the remote; leave it running
```

Open **http://127.0.0.1:8765** in the phone's browser and use **Add to Home screen** to make it an app icon.

- **Remote tab:** arrows (hold to repeat), OK, Back, Home, media and volume keys, typing into the TV's focused text box,
  YouTube search, which app is open (with **Close app** and **Recent**), and a searchable button for every app,
  including phone apps installed on the TV (📱), which Google TV's home screen hides.
- **Screen tab:** a live picture of the TV. Tap it to tap on the TV, swipe to scroll, hold for a long press; handy for
  phone apps that expect touch. Video areas show black (copy protection) though the TV plays them normally.
- **Sketch tab:** draw with colours, sizes and an eraser; undo, clear and change the background; add a note line at the top.
  **Show board on TV** opens the Sketch Board app on the TV and tells it where your phone is. After that, open
  Sketch Board from the TV's home screen any time (press **OK** in it to reload).
- **Put it on the home screen:** Google TV doesn't let other apps add rows to its home screen, so the closest is the
  favourites row: go to **Apps**, highlight **Sketch Board**, **hold OK** → **Add to favourites**, then hold OK on it
  again → **Move** it to the front.
- **Desktop tab:** puts a desktop web page (one self-contained `.html` file, such as Lamplight) full screen on the TV and
  turns the phone into its mouse and keyboard. Choose the file once, tap **Open on TV**, then slide on the pad to move
  the cursor, tap to click, use two fingers to scroll, and type in the box. File choosing, downloads and copying happen
  on the phone. The page stays in `state/desk/` (not in this repo), only the TV and this phone can open it, and what you
  save in it is copied to `state/desk/` so it survives a change of IP address. The TV app also adds a **Lamplight** icon
  that opens it directly while the remote is running.
- Only the phone running the server can press keys or draw. Other devices on your Wi-Fi can view the board but get
  "403" for everything else. The drawing is saved in `state/sketch.json` and comes back after a restart.
- The phone's IP can change when it reconnects to Wi-Fi; tap **Show board on TV** again if the board says it can't
  reach your phone.

Sketch Board (`sketchboard/`) is built from this repo by GitHub Actions and published as a release here, so
`install-app` installs it the same way as any other app. It is signed with `sketchboard/debug.keystore`, a deliberately
public key whose only job is letting new builds install over old ones. Uninstall: `adb uninstall com.guptamanas8.sketchboard`.

## 6. Family games on the TV

Party games, with everyone's phone as the controller. Players need nothing installed, only the same Wi-Fi.

1. On the phone running `bash tv.sh remote`, open the **Games** tab, pick **Draw & Guess** or **Quiz Buzzer**, then
   **Open on TV**.
2. Everyone scans the QR code on the TV (or types the address under it) and enters a name. To play on the host phone
   too, tap **Play on this phone too**.
3. Tap **Start**. **Skip** moves on, **Play again** restarts with the same players, **End** closes the game.

- **Draw & Guess** (2+ players): each player takes turns drawing a secret word on their phone; it appears on the TV
  while the others type guesses. Faster guesses score more, the drawer scores for each correct guess, and letters
  appear as hints halfway through. Near-miss guesses ("so close!") are only shown to the person who typed them.
- **Quiz Buzzer** (1+ players): a question with four answers on the TV; everyone taps an answer on their phone. Right
  answers score 500–1000 depending on speed, plus 100 for the fastest.
- **Highway Brawl** (1–4 players): an original retro motorbike racer in the style of the 90s classics. Race computer
  rivals along a winding country road and punch or kick riders next to you; health runs out and you're knocked off
  for a few seconds. Two or more players race in split screen on the TV. Phones show the controls (steer, gas, brake,
  punch, kick, optional auto-accelerate) plus your place, lap, speed and health. Points go by finishing place, plus 10
  per knockout. Choose laps and how many computer rivals in the Games tab; **End race** stops early.
- **Toot Boat** (1–4 players, co-op): everyone sits around the rim of one round inflatable raft on a winding river
  and pushes it by tooting big green gas clouds. Toot together and the raft goes straight; toot alone and it turns.
  Toots a moment apart get an **IN SYNC** boost. Hold your phone's button a full second (it glows **MEGA!**) for a
  **MEGA TOOT**: a gas shockwave, screen shake and a big dash forward that costs half a tank. Grab beans to refill gas
  and stars for points, and dodge rocks, drifting logs, whirlpools, bouncy mushroom bumpers, swinging spiked bars and
  the spiky rails along the banks. A solo
  player gets both seats (left and right buttons). The whole crew shares one score from speed and stars. Toot sounds
  play on the TV and on each phone. Each player has their own recorded toot (`remote/web/sfx/`: a big wet one, a
  squeak and a muffled one, repeating from the fourth player). How hard you toot (how long you hold, or how firmly
  you press on phones that report it) sets how long, loud and deep it is and the cloud: a soft toot is a little
  yellow puff, a hard one a big lime cloud. An original game inspired by co-op "steer it together" party games.
  **Playing alone:** join on your own phone (you get LEFT and RIGHT toots), and/or add 1–3 **computer crewmates**
  in the Games tab, who toot from their seats to help steer. The first player can also toot with the **TV remote**:
  hold ◀, ▶ or ▲ (all your seats) to charge and let go to toot.
  Toot Boat draws in 3D (three.js, bundled in `remote/web/vendor/` under its MIT licence) when the TV supports WebGL,
  and falls back to the flat top-down view when it doesn't. Until the recordings load, toots are synthesised (`remote/web/toot.js`).
- **Tug of War** (2–6 players, 1–3 a side): two teams with names you choose (in the Games tab, or any player renames
  their own team in the lobby). Players pick a side on their phone and everyone's name shows in the arena. Tap the big
  PULL button as fast as you can; the first team to drag the yellow marker over their own white line wins the round,
  and the match goes to the first team to win 1, 2 or 3 rounds. Every tap by a teammate buzzes your phone and pulses
  your button, so you feel your team pulling together. "Even out smaller teams" (on by default) makes a lone player's
  taps count as much as a bigger team's; taps are capped at a human rate, so auto-clickers don't win.
- **Neon Tag** (1–10 players): an original camera laser-tag game. Phones become blasters: the camera view fills the
  screen with a crosshair and a pistol, the phone finds the people in view (no outlines: the crosshair turns red and shows
  the name on someone), and you aim at a person and tap to
  fire. Every hit takes 25 health; at zero you're tagged out for 6 seconds, then come back with 2 seconds of
  protection. A hit leaves a bullet hole (with a soot smudge and a burst of sparks) for a few seconds; getting hit cracks
  your screen briefly. 20 shots, then RELOAD. The game plays in landscape, full screen: on Android the first tap switches to full-screen
  landscape; on iPhone, turn the phone sideways (with Portrait Orientation Lock off). The shot sound is
  synthesised (`tag_fx.js`). The TV shows the scoreboard, hit feed and countdown, and now and then a **bonus
  target** appears on the TV itself: shoot it first for extra points, a shield or double damage. Modes:
  **free-for-all**, **teams** (red vs blue, no friendly fire) and **survival** (limited lives). Pick the mode,
  minutes and lives in the Games tab. Points: 10 per hit, 50 per tag-out.
  - **Scan your outfit:** in the lobby each player taps **Scan my outfit** and holds the phone at arm's length with
    their top in view. That's how the other phones tell who they're aiming at, so different coloured tops work
    best. With only two players, a hit always counts for the other one. **Practise with the camera** shows names
    over people before the match.
  - **Person detector:** MediaPipe's pose model (Apache-2.0) runs on each phone. The host phone downloads it once
    (about 25 MB, from npm and Google's model storage) into `state/mediapipe/` the first time the remote starts, and
    serves it to the other phones.
  - **Secure link:** phone browsers only allow the camera on a secure (https) page, so while Neon Tag is open the
    QR code points to `https://<phone-ip>:8766/play`. It uses a certificate the remote makes itself, so each phone
    sees a warning once: on Android tap **Advanced → Proceed**, on iPhone tap **Show Details → visit this website**.
    `tv.sh remote` installs `openssl` in Termux for this the first time.
  - Works on Android Chrome and iPhone Safari. Play in good light, with players clearly in view (not too far away).
    The TV's bonus target is read with js-aruco2 (MIT, bundled in `remote/web/vendor/`).
- **Pixel Ducks** (1–8 players): an original retro duck shoot on the TV, drawn at 320×180 with chunky pixels: a dusk
  lake with reeds, a pier and a setting sun. Ducks fly in from every side, zig-zag across the whole sky and fly away if nobody gets
  them. Each phone is the same gun as Neon Tag (pistol, shot sound, 20 shots and reload, bullet holes, full-screen
  landscape): point it at a duck on the TV and tap. Most ducks wins; a rare **golden duck** is faster and worth 2.
  - **How the phone knows what it hit:** each flying duck sits in a glowing ring of its own colour (green, cyan or
    blue, colours the lake scene doesn't use). When you tap, the phone reads the colour under its crosshair from the
    camera and tells the remote, which gives that duck to you. The TV picture never changes. Aim at the TV screen
    itself, from where you can see all of it.
  - **Difficulty:** Easy (one duck at a time, slow, 8 per round), Normal (two at a time, 10 per round) and Hard (three
    at a time, fast, 12 per round). Every round is a little faster. Pick 3–10 rounds in the Games tab.
  - Uses the same secure link as Neon Tag (the camera needs it), but no outfit scan and no download.
  - Tips: turn the TV brightness up, and don't sit too far back. In the lobby the passing ducks have rings too, so
    **Turn on the camera** and practise on them. Text on the TV uses the Press Start 2P font (SIL Open Font License,
    `remote/web/fonts/`).
- **Your own content:** add family words, or questions as `Question | right answer | wrong | wrong | wrong`, one
  per line. They're used first, topped up from the built-in lists in `remote/games_data.py`.
- Other phones can only join and play. They can't press TV keys, open apps or control the game.

## Cheat sheet

| Command | Does |
|---|---|
| `./tv.sh info` | model, chip, Android version, memory |
| `./tv.sh pkg-info <package>` | version, system/user app, installer, install date |
| `./tv.sh status` | what tv.sh has changed, current setting values |
| `./tv.sh key HOME` | press a remote key (`DPAD_UP/DOWN/LEFT/RIGHT`, `DPAD_CENTER`, `BACK`, `HOME`, `MEDIA_PLAY_PAUSE`, `VOLUME_UP`, `POWER`…) |
| `./tv.sh screenshot` | save what the TV shows |
| `./tv.sh reboot` | restart the TV |
| `TV=192.168.1.40:5555 ./tv.sh …` | target a different TV |
| `STEP_DELAY=3 ./tv.sh play "…"` | slower key presses |

## Undo

```bash
./tv.sh undo        # shows the commands, asks, then re-enables every disabled package,
                    # uninstalls apps tv.sh installed, and restores the original settings
bash state/undo.sh  # the same commands as a plain script
```

By hand, for one package or setting:

```bash
adb shell pm enable --user 0 <package>
adb shell settings put global window_animation_scale 1.0     # also transition_animation_scale, animator_duration_scale
adb shell settings put global private_dns_mode opportunistic # Android's default ("Automatic")
adb uninstall <package-you-installed>
```

To stop ADB access entirely: Settings → Device Preferences → Developer options → turn off USB debugging.

`state/` (backups, undo script, screenshots, logs) stays on your computer and is not committed.
