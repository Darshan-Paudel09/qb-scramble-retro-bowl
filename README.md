# QB Scramble Retro Bowl

A Tampermonkey userscript that adds keyboard quarterback control to Retro Bowl in the browser, with or without an adblocker.

## Supported sites
| Site | Where the game really runs |
|---|---|
| [poki.com](https://poki.com/en/g/retro-bowl) (Retro Bowl and Retro Bowl College) | `*.gdn.poki.com` |
| [retrobowlfree.io](https://retrobowlfree.io/) | same site |
| [retrobowl26.com](https://retrobowl26.com/) | `freegamesunblocked76.github.io` |
| [retrobowl.me](https://retrobowl.me/) (Server 1, 2, 3 and College) | `play.retrobowl.me`, `g.w3technic.com` |
| [retrobowl.org](https://retrobowl.org/) | same site |
| [rbmod.tech](https://rbmod.tech/) | same site, under `/game/` |

Not supported: retrobowl.me's "Scratch" option (a different game) and "Server 4" (its page was offline when checked).
If a site moves its game to a new address, add a matching `@match` line at the top of the script.

**Author:** Darshan Paudel

## Features
- **Pocket movement:** WASD or the arrow keys move the QB at any point during an active play.
- **Dropbacks:** the game drops the QB back by itself until you press a movement key. After that he stays where you put him.
- **Passing behind the line:** you can aim and throw while moving, as long as the QB is behind the line of scrimmage.
  Crossing the line turns the QB into a runner, and aiming and throwing turn off.
- **Normal runner past the line:** the QB runs upfield by himself with the game's own controls, like a running back.
- **Speed scaling:** movement goes through the game's own player physics, so top speed comes from the QB's speed rating.
  Scrambles get a ~10% boost over pocket movement while you hold a movement key (past the line, the forward key).
- **Distance-based stamina:** the QB tires in proportion to the distance run (`hypot(dx, dy)` per tick), faster with a
  low stamina rating, and never below the game's own minimum speed.
- **Stride animation:** the run cycle is reused in the pocket, and its speed follows the QB's current speed (about 9–16 fps).
  `CONFIG.animation.mode = 'time'` gives a fixed ~0.25s step instead.
- **No key held, no change:** without a movement key the game runs exactly as normal (dropback, drag-back scramble, touch steering).
- **Fails safe:** if the site's game bundle changes and something can't be found, the script logs what's missing and leaves the game alone.

## Files
| File | Purpose |
|---|---|
| `qb-scramble-retro-bowl.user.js` | The userscript for the sites above. It finds every game hook at runtime, so nothing is tied to one build |
| `pocket-blocking.user.js` | Separate userscript for retrobowl.org: realistic pass protection (see below) |
| `game.js` | Earlier local-testing version with hard-coded hooks for one specific build, loaded by `index.html` |
| `NOTES.md` | Technical notes: state machine, physics, animation timing, and how each hook is found |
| `index.html` | Local test page (loads the game plus `game.js`) |

## Install
1. Install the [Tampermonkey](https://www.tampermonkey.net/) browser extension.
2. Open the Tampermonkey dashboard, choose **Create a new script**, paste the contents of
   `qb-scramble-retro-bowl.user.js` and save.
3. Open a supported site, start the game, and press F12 to open the console. You should see:
   `[qb-scramble] installed: controller 98; patched {physics: [...], draw: [...]}`
4. Start a match. When your QB has the ball, the console shows `QB has the ball; keyboard control active` (with `CONFIG.debug` on).

## Pocket blocking
`pocket-blocking.user.js` is a second script for [retrobowl.org](https://retrobowl.org/) that works with or without the QB mod.
Install it the same way. On passing plays:
- Edge rushers run a wide arc instead of straight at the QB.
- Tackles and blocking tight ends ride them upfield, past the pocket, and can't be knocked down for the first 3.5 seconds.
- The center and guards hold their ground, so the QB has room to step up.

Blitzing linebackers can still get through. The pocket's size and timing are set by the numbers at the top of the script.

## Controls
| Input | Action |
|---|---|
| WASD / arrow keys, behind the line | Move the QB |
| WASD / arrow keys, past the line | The game's runner moves: up/down sidestep, back stutter-step, forward dive |
| Mouse/touch drag | Aim and throw, as normal |

## Diagnostics
Console messages all start with `[qb-scramble]`:
- `waiting for game: …`: still looking for a piece of the game (retried every 0.5s for 60s).
- `installed …`: hooks are in place. `partial` means some hooks couldn't be patched.
- `gave up: could not find …`: the bundle changed. The game runs unmodified.

In the console, `__qbScramble` shows the status, where each hook was patched, and how many times each hook has run
(`__qbScramble.calls`). `__qbScramble.verify()` lists any references to the original game functions that are still
unpatched (it should return empty lists).

## Configuration
The `CONFIG` object at the top of the script:
- `scrambleBoost` (default `1.1`): scramble speed relative to pocket movement.
- `debug` (default `true`): per-play console messages.
- `animation.mode`: `'speed'` (default) or `'time'`.
- `animation.secondsPerFrame` (default `0.25`): stride step interval in time mode.
- `animation.fpsPerSpeed` / `maxFps`: stride rate in speed mode.

## Notes
- Most sites run the game in an iframe on another address. Tampermonkey runs scripts inside iframes by default, so the
  `@match` lines name the game's own address. `@all-frames true` is kept as requested; Tampermonkey ignores it.
  On those sites, pick the game's frame in the console's context dropdown before typing `__qbScramble`.
- The game's own runner keys are held back while you steer a scrambling QB behind the line, so he doesn't dive by
  accident. Once he crosses it they work as they do for running backs. A forward key you're already holding doesn't
  make him dive; pressing it again does.
- `@run-at document-idle` usually runs after the game has started. The script handles this by also patching the
  game runtime's own copies of the hooked event functions.

## Credits
Created by **Darshan Paudel**. This is a personal modification that patches the game at runtime
in your own browser. It contains none of the game's code or assets.
