# QB control mod: technical notes

**Author:** Darshan Paudel. Released as the userscript `qb-scramble-retro-bowl.user.js` (v1.1.0).

## Files
- `qb-scramble-retro-bowl.user.js` is the Tampermonkey userscript for the sites listed in `README.md`. It's build-agnostic: every hook
  is discovered at runtime (see **Runtime discovery** below), because the site's build uses different obfuscated names and
  object ids from the local copy. It no longer mirrors `game.js`.
- `game.js` is the earlier local-testing version, with names hard-coded for the local build only.
- `index.html` loads the real game from a CDN mirror (`<base href>` points at jsDelivr), so
  `html5game/RetroBowl.js` is the GameMaker HTML5 build, not a local file. (The pasted page
  repeats itself several times, so the game script tag appears more than once.)
- `game.original.js` is an untouched local copy of that `RetroBowl.js`, kept as a reference. It is never edited.
- `game.js` is the mod. It doesn't edit the game code: at load time it wraps two of the
  game's global functions. That makes the whole mod one self-contained file, ready to paste into a
  Tampermonkey userscript.
- `style.css` is empty and unused.

The build is obfuscated. A lookup table at the top of the file (`var _Co3 = { readableName: "_obf", ... }`)
maps the original names to obfuscated ones, and the names below come from that table.
GML instances keep plain `x` / `y`. `_Jm(self, other, id)` resolves an object or instance id to an instance.

## 1. QB object, position and play state
| What | Where |
|---|---|
| Ball instance | `global._Rw` (`master_ball`, object 105) |
| Ball carrier | `ball._J71` (`holder`) is the player instance holding the ball |
| Players | object 102. `player._4r` (`position`): `1` = QB, `2` = RB |
| QB position | `holder.x`, `holder.y` (the ball snaps to the holder on release) |
| Match controller | object 99 |
| Play state | `ball._qA` (ball `state`), driven by the ball step `_rs1` |

Ball states handled in `_rs1`:
- `0`: pre-snap. A tap near the RB is a handoff (`19`); otherwise it goes to aim (`1`).
- `1`: aim dead zone, until the drag passes 20px.
- `2`: dropback / aiming. Release calls `_pt1` (throw).
- `3`: ball in the air (`_xt1`).
- `5`: carried / running.
- `4` or `11`: dead ball (`11` = sack).
- `19`: handoff.

Scrambling: `_it1(ball, other, force)` turns the QB into a runner. It sets ball state `5`,
`holder._cx1 = true` (`qb_rushing`) and `holder._4r = 2`.

## 2. Input
- Keyboard: Ctrl (17) and Shift (16) are read through `_Pi2` (`keyboard_check`). `_yA1` (`s_check_human_control`) also reads
  presses of WASD and the arrows for whoever carries the ball, and turns them into flicks: up/down sidesteps, back
  stutter-steps, forward dives.
  It has no WASD or arrow movement. Raw key state lives in the runtime array `_CC5`.
- Mouse/touch: inside `_rs1`, state 2 tracks the drag start (`ball._Gs1/_Hs1`). From the current
  pointer it derives power (`_Us1`) and angle (`_8t1`). On release, `_pt1` throws.
- Gamepad/stick aiming also lives in `_rs1` state 2 (option `op_invert_throw`).
- Dragging the aim *backward* makes `_tt1(angle)` return true, which calls `_it1`, and the QB
  tucks and runs. This was the only way the QB could move freely.

## 3. Line of scrimmage and pass eligibility
- `controller._Vg1` = `x_scrim`, `controller._Xg1` = `y_scrim`. The field runs along `x`.
- `controller._uW` = `drivedir` (`1` or `-1`). With `1`, downfield is `+x`, so the QB is behind the line
  while `x < x_scrim`. The sack check in `_hu1` uses this same comparison.
- The game has no explicit "can pass" flag. Passing is possible while the ball is in state `2` with the QB
  as holder. Once `_it1` switches to state `5`, throwing is impossible.

## 4. Player speed and stamina
- Ratings live in the player's data map `player._4q`, with keys `"speed"` and `"stamina"` (1–10), read via `_Iv1`.
- At setup the player gets `_Ex1` (`my_accel`) = a role base (about 0.045–0.105) + `0.002 * speed`, then
  reduced up to 20% by yards gained this game, with stamina softening that.
  `_Fx1` holds the stamina rating.
- Steering: `_I71` (`jdir`, GML degrees) and `_G71` (`jforce`, usually 0–1.2) are set in the Step
  event (`_B8` → … → `_E71` QB dropback / `_g81` touch-steered runner, aiming at object 106).
- Physics, in `obj_player` event `_C8` (object table entry `_W._e2[...]._M7`):
  `hspeed(_Rb) += cos(jdir) * jforce * accel` and `vspeed(_Sb) += -sin(jdir) * jforce * accel * 0.75`,
  then both are multiplied by `0.94`. So top speed is `accel / 0.06` px/frame (vertical at 75%).
- Native fatigue: while the carrier is in run anim (`_wu1 == 2`) and accel > 0.060125, each frame does
  `accel *= 0.9999 - (11 - stamina) * 5e-5`.

## 5. Animation and rendering
- The logic animation state is `player._wu1`, set via `_0t1(player, other, anim)`. That call also picks
  `sprite_index` (`_Us`), resets `image_index` (`_2t`) and sets `image_speed` (`_8y1`).
  - `0` idle: sprite 31, or 32 when holding the ball.
  - `2` run: sprite 40 for the ball carrier, otherwise 39. `image_speed = min(speed, 1)` is refreshed every frame in `_C8`.
  - `11` throwing stance: sprite 34, or 36 when aim power `_Us1 > 85`. The drag-back tuck checks this anim.
  - `12` throw.
- `_C8` zeroes drive force for anims 4, 5, 6, 7, 10, 11, 12 and 19 (stance, throw, tackles, ...).
- Draw event `_F8` (object table `_o2`): the sprite is drawn at `image_index` with `image_xscale` (`_bn`) for facing,
  at `y - z`. The draw helper wraps the frame index by the sprite's frame count.
- `_E8` (object table `_D8`) is the animation-end event.

## What `game.js` changes
1. It wraps `_rs1` (ball step) only to capture the ball instance each frame.
2. It wraps `_C8` (player physics). Because the object table stores event functions by reference,
   it also swaps the entry inside `_W`.
   - **With no movement key held, the original runs untouched**: dropback, drag-back scramble, touch steering
     and native fatigue all behave as in the original game.
   - With a key held and the QB holding the ball in state `2` (aiming) or `5` (QB scrambling), it sets
     `jdir` from the keys and `jforce = 1`, then runs the original physics.
     - If the game kept the force, its own physics moved the QB, with speed from their rating.
     - If the game zeroed the force and the QB is in the throwing stance (anim 11), the mod moves the QB
       itself with the same model (`v += dir * my_accel`, vertical at 75%, `v *= 0.94`), so the speed
       still comes from the rating. For any other zeroed anim (tackles etc.) the mod leaves the QB alone.
     - **Scramble boost:** in ball state `5` (the QB is a runner) the mod sets `jforce = SCRAMBLE_BOOST` (1.1)
       instead of 1. Top speed is `my_accel * jforce / 0.06`, so a scramble is about 10% faster than pocket
       movement. It still scales with the speed rating and still shrinks as `my_accel` fatigues.
       It only applies while a key is held; touch-only scrambles stay native.
     - Fatigue is distance-based: `accel *= 1 - (1e-4 + (11 - stamina) * 5e-5) * (distance / topSpeed)`,
       where `topSpeed` includes the boost, so a boosted scramble at full speed drains at the same per-frame
       rate as the game's native fatigue. It never drops below the game's floor of 0.060125, which works as the
       low-stamina speed cap. This replaces that frame's native drain.
     - After moving, if the QB is in state `2` and past the line, it calls the game's own `_it1(ball, ball, true)`.
       The QB becomes a runner, and aiming and throwing turn off.
   - `noone` is `-4` (truthy in JS), so the holder id must be `> 0`.
3. It wraps `_F8` (player draw), both on `window` and in the object table, for the **run-cycle reuse**.
   One run-cycle clock (`runCycle` in `game.js`) sets which frame gets drawn. It only affects rendering:
   - **Pocket** (anim 11, which throwing and the drag-back tuck need): while the mod moves the QB, the draw call
     temporarily uses run sprite 40 at `runCycle.frame` and flips `image_xscale` to the movement direction.
   - **Scramble** (state 5, anim 2): the game's run sprite stays, but the frame comes from `runCycle`. This replaces
     the game's per-tick `image_speed = min(speed, 1)` stepping, which advanced about one frame every tick at
     full speed and was the source of the jitter. This applies with keys or with touch steering.
   - `sprite_index`, `image_index` and `image_xscale` are saved before the draw and restored right after it, in a
     `finally` block, so game logic never sees the swap.

## Run-cycle timing (fixed-interval frame stepping)
Config: the `ANIMATION` object at the top of `game.js`.

| Setting | Default | Meaning |
|---|---|---|
| `mode` | `'speed'` | `'speed'` = fps scales with current QB speed. `'time'` = fixed interval. `'distance'` = one frame per `pixelsPerFrame` moved |
| `fpsPerSpeed` | `8` | speed mode: run-cycle fps = `8 * speed` (px/tick), so a QB at about 1.1–2 px/tick top speed animates at about 9–16 fps |
| `maxFps` | `20` | speed mode: cap |
| `secondsPerFrame` | `0.25` | step interval in time mode (e.g. `0.5` for a slower cycle) |
| `pixelsPerFrame` | `12` | step distance in distance mode |
| `minSpeed` | `0.1` px/tick | below this the QB counts as stationary (the game's own run-to-idle threshold) |
| `maxDt` | `0.1` s | caps `dt`, so a tab switch or a hitch can't fast-forward the cycle |

How the timer works (`runCycle.tick(qb, speed, vx, now)`, called once per game tick for the QB from the `_C8` wrapper):
- `dt = now - lastTime` in seconds (`performance.now()`), capped at `maxDt`.
- Stationary (`speed < minSpeed`): nothing accumulates and the frame holds.
- Otherwise `timer += dt * min(speed * fpsPerSpeed, maxFps)` in speed mode (or `dt / secondsPerFrame` in time mode, or `speed / pixelsPerFrame` in distance mode). While `timer >= 1`, `timer -= 1` and `frame += 1`.
  Frames advance one at a time and are never reset by a state tick. The draw helper wraps `frame` by the
  sprite's frame count.

Transitions (no frame jumps):
- **Keys released in the pocket**: `pause()` shows the native stance sprite but keeps `frame` and `timer`. Moving again
  resumes from the same frame. `lastTime = 0`, so the paused time isn't counted as `dt`.
- **Pocket to scramble** (crossing the line or the tuck): the clock keeps running, and both use sprite 40, so the cycle continues seamlessly.
- **Throw, handoff or tackle anim**: the game's own sprite takes over and the clock pauses.
- **Play over**: `reset()` (from the `_C8` wrapper, or the `_rs1` wrapper if the QB instance is gone) puts the next play back at frame 0.

Affected functions in `game.js`: `ANIMATION` (config), `runCycle` (clock), `drawPlayer` (draw-time swap, wraps `_F8`),
`passThrough` / `keyControl` / `onPlayerPhysics` (feed the clock, wrap `_C8`), and the `_rs1` wrapper (end-of-play reset).
Movement, the 10% scramble boost, distance-based fatigue and the line-of-scrimmage rule are unchanged.

## Known page issues (pre-existing, from the pasted index.html)
- `RetroBowl.js` is included twice. The second copy fails ("Identifier '_KG2' has already been declared"),
  so only the first copy runs. It's harmless but downloads 5MB twice.
- An unclosed `<script>` swallows part of the repeated page ("Unexpected token '<'").
3. Behind the line, aiming and throwing are untouched, so you can pass while moving.

## Runtime discovery (userscript)
The obfuscated names and object ids differ between builds. For example, the local build has the controller at object 99,
while the retrobowl.org build has it at 98, with `x_scrim` named `_Vg1` in one and `_We1` in the other. So the userscript
looks everything up at runtime, with every step wrapped in `try/catch`:

| What | How it's found |
|---|---|
| Game canvas | `canvas#canvas` (or any canvas). Frames without one exit silently |
| Field names | The global readable-name table (the object with string keys `x_scrim` and `my_accel`). Names used: `holder, state, master_ball, position, qb_rushing, jdir, jforce, hspeed, vspeed, my_accel, stamina, anim, sprite_index, image_index, image_xscale, x_scrim, drivedir` |
| GML globals | `window.global`. The ball id is `global[master_ball]` |
| `obj_player` entry | The object table array element that has a value of `"obj_player"` |
| Physics event | The entry's function whose code references `.jforce`, `.hspeed` and `0.94` |
| Draw event | The entry's function that calls `draw(self, self.sprite_index, self.image_index, …)`. The pattern allows any whitespace, because some builds split the arguments across lines |
| Instance lookup and controller id | From the physics code: `lookup(self, other, <id>).x_scrim` / `.drivedir` |
| Make-runner | The global function with 3 parameters that sets `.qb_rushing = true` and `.position = 2` |
| Run sprite | Learned from the first ball carrier seen in run anim 2. Until then, the pocket keeps the stance sprite |

The QB check compares `ball.holder === player.id` (GML's built-in `id`), so no instance lookup is needed per player.

**Readable builds:** Poki, retrobowlfree.io and retrobowl.me ship a build without the name table. Fields are the real names
with a `gml` prefix (`gmljforce`), except built-ins such as `hspeed` and `sprite_index`, and functions are globals:
| What | Function |
|---|---|
| Physics | `gml_Object_obj_player_Step_2` (retrobowlfree.io), or `gml_Script_s_obj_player_step2` called by the controller, where `Step_2` is empty (Poki, retrobowl.me) |
| Draw | `gml_Object_obj_player_Draw_0` |
| Make-runner | `gml_Script_s_qb_run` |
| Native keys | `gml_Script_s_check_human_control` |

The controller id can be `YYASSET_REF(0x2B)` instead of a number, and instance ids can be reference objects.

**Past the line (v1.1.1):** the QB is an ordinary runner. The mod no longer sets `jdir`, so the game runs him upfield
(it resets `jdir` to his facing and `jforce` to 1 every step) and its own keys work. The only addition is the scramble
boost on `jforce` while the forward key is held.

**Leftover aiming drag:** `s_update_manual_gestures` starts a new swipe as soon as the ball leaves state 2 with the button
held, and measures it in room coordinates, which move with the camera. Releasing the aim after crossing therefore read as
a forward swipe and made the QB dive. `pointer` marks that drag as stale and `onNativeKeys` clears its flick.

**Older build (rbmod.tech):** obfuscated with a name table, but without `qb_rushing`. Make-runner is then found as the
3-parameter global that sets ball state 5 and `position = 2`, and the mod wraps it to set its own marker on the QB.
The site's own mod menu (opened with `/`) wraps other functions, so both work together.

**Dropback route:** from under center the QB follows a path (`my_route`), and the game steers him to its next point every
step until he reaches the end. Released keys therefore used to send him back to the route. Steering him in state 2 now
sets `my_route` to `-4` (no route), so he stays where he was moved to. He then moves in the throwing stance, so crossing
the line hands the manual velocity over to `hspeed`/`vspeed`; otherwise he would restart from a standstill.

**Native keys:** while a key steers a scrambling QB behind the line, `onNativeKeys` skips `s_check_human_control` and
clears `flickVelX/Y`. v1.1.0 did this past the line too, which left the runner without his sidestep. In obfuscated builds the function is
found as the 2-parameter global that checks key 87 and sets `flickVelX`.

**Ads:** without an adblocker, ad iframes show up as numeric keys on `window` (`window[0]`, ...), and reading almost any
property of a cross-origin one throws a `SecurityError`. `isPlainData` therefore rejects every window object. Before v1.0.1
this aborted discovery on each retry, so the mod only worked with an adblocker.

**Patching after start-up:** at `@run-at document-idle` the game has usually started already, and the runtime has
copied the event functions from the object table onto its own object definitions. `replaceEverywhere` therefore walks
everything reachable from `window` (breadth-first, depth 5, bounded) and replaces every reference to the original
function: the global, the object table entry, and the runtime copy. Tested in headless Edge with the script injected 3s
after `GameMaker_Init`:
- retrobowl.org build: patched `_a9`, `_w1._P2.100._k8`, `_RT2._LF4.100._k8` (physics) and the matching draw paths. Controller 98.
- local build: patched the global and the object table. Controller 99.
- On both, `__qbScramble.verify()` (search depth 7) found no references to the original functions left.

**Fail-safe:** discovery is retried every 0.5s for 60s. If something is missing, the console says what (`waiting for game: …`,
then `gave up: …`) and nothing gets patched. A mod error during a tick is caught and logged; the game's own code always runs.
