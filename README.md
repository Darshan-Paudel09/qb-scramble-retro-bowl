# QB Scramble Retro Bowl

A Tampermonkey userscript that adds keyboard quarterback control to a locally served copy of the game.

**Author:** Darshan Paudel / Lehigh University

## Features
- **Pocket movement:** WASD or the arrow keys move the QB at any point during an active play.
- **Passing behind the line:** you can aim and throw while moving, as long as the QB is behind the line of scrimmage.
  Crossing the line turns the QB into a runner, and aiming and throwing turn off.
- **Speed scaling:** movement goes through the game's own player physics, so top speed comes from the QB's speed rating.
  Key-steered scrambles get a ~10% boost over pocket movement.
- **Distance-based stamina:** the QB tires in proportion to the distance they run, faster with a low stamina rating,
  and never below the game's own minimum speed.
- **Smooth stride animation:** the run cycle is reused in the pocket and stepped on a timer. By default its speed
  scales with the QB's current speed (about 9–16 fps); `ANIMATION.mode = 'time'` gives a fixed ~0.25s per frame.
- **No key held, no change:** without a movement key the game runs exactly as normal (dropback, drag-back scramble, touch steering).

## Files
| File | Purpose |
|---|---|
| `qb-scramble-retro-bowl.user.js` | The userscript (Tampermonkey header + the mod) |
| `game.js` | The same mod without the header, loaded directly by `index.html` for local testing |
| `NOTES.md` | Technical notes: hooked game functions, state machine, physics, animation timing |
| `index.html` | Local page that loads the game, plus `game.js` |

## Install
1. Install the [Tampermonkey](https://www.tampermonkey.net/) browser extension.
2. Open the Tampermonkey dashboard, choose **Create a new script**, paste the contents of
   `qb-scramble-retro-bowl.user.js` and save. Or drag the file into the browser with Tampermonkey enabled.
3. Serve this folder locally: `python -m http.server 8000`.
4. Open `http://localhost:8000/`. The console should show `[qb-mod] installed (physics 1, draw 1 object event(s) patched)`.

The script matches `http://localhost/*` and `http://127.0.0.1/*`. It installs only once per page, so loading it
both as a userscript and through the `game.js` tag in `index.html` is safe. To test the userscript on its own, remove that tag.

### Timing note
The mod must run after the game script loads but **before** the game initialises on `window.onload`. That's when the
game reads its object table, which the mod patches. The header has no `@run-at`, so Tampermonkey uses its default
(`document-idle`), which usually but not always runs in time. If the keys do nothing even though the console shows the
mod installed, add `// @run-at document-end` to the header.

## Controls
| Input | Action |
|---|---|
| WASD / arrow keys | Move the QB during the play (pocket or scramble) |
| Mouse/touch drag | Aim and throw, as normal |

## Configuration
These live at the top of the script:
- `SCRAMBLE_BOOST` (default `1.1`): scramble speed relative to pocket movement.
- `ANIMATION.mode`: `'speed'` (default), `'time'` or `'distance'`.
- `ANIMATION.fpsPerSpeed` / `maxFps`: run-cycle speed in speed mode.
- `ANIMATION.secondsPerFrame` (default `0.25`): step interval in time mode.

## Credits
Created by **Darshan Paudel / Lehigh University**. This is a personal, local-use modification that patches the
game at runtime. It contains none of the game's code or assets.
