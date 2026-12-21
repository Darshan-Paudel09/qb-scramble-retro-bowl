// ==UserScript==
// @name         QB Scramble Retro Bowl
// @namespace    https://github.com/Darshan-Paudel09/qb-scramble-retro-bowl
// @version      1.1.3
// @description  QB movement, behind-the-LOS passing, speed scaling, distance stamina, and speed-based stride animation for Retro Bowl on the web.
// @author       Darshan Paudel
// @match        https://retrobowl.org/*
// @match        https://*.gdn.poki.com/*
// @match        https://retrobowlfree.io/game/*
// @match        https://*.retrobowl.me/g/*
// @match        https://g.w3technic.com/games/*
// @match        https://freegamesunblocked76.github.io/retro-bowl/*
// @match        https://rbmod.tech/game/*
// @run-at       document-idle
// @all-frames   true
// @grant        none
// ==/UserScript==

// QB Scramble by Darshan Paudel. See NOTES.md for how each hook is found.
//
// Works on two kinds of game build:
//  - obfuscated (retrobowl.org, retrobowl26.com, rbmod.tech): field names come from the game's readable-name table.
//  - readable (Poki, retrobowlfree.io, retrobowl.me): fields are the real names with a "gml" prefix.
// Event functions, the instance lookup, the controller id and the run sprite are discovered at runtime.
// If anything can't be found, the script logs why and leaves the game alone.
//
// Most sites run the game in an iframe on another host, so the @match lines name the game's own page.
//
// Modules (top to bottom): config, logging, discovery, game state, movement, animation, wiring, patching, boot.
(function () {
  'use strict';

  // ===== config ====================================================================
  const CONFIG = {
    scrambleBoost: 1.1,          // key-steered scramble speed vs pocket movement (~10%)
    debug: true,                 // per-play diagnostic logs (set false once it works)
    discoveryTimeoutMs: 60000,   // keep looking for the game this long, then give up
    animation: {
      mode: 'speed',             // 'speed' = fps scales with QB speed, 'time' = fixed interval
      secondsPerFrame: 0.25,     // 'time' mode: one stride step every 0.25 s
      fpsPerSpeed: 8,            // 'speed' mode: fps per px/tick of QB speed
      maxFps: 20,                // 'speed' mode cap
      minSpeed: 0.1,             // below this (px/tick) the QB is stationary: frame holds
      maxDt: 0.1,                // clamp dt (s) so a tab switch can't skip frames
    },
  };

  // GML enum values used by the game's ball/player state machines.
  const STATE_AIMING = 2;        // ball held by QB, dropback / aiming
  const STATE_CARRIED = 5;       // ball carried by a runner (QB scramble)
  const POS_QB = 1;
  const ANIM_RUN = 2;
  const ANIM_STANCE = 11;        // throwing stance: the game zeroes drive force here

  // Game physics constants (player velocity update in the obj_player physics event).
  const DAMPING = 0.94;          // v *= 0.94 per tick -> top speed = accel * force / 0.06
  const VERTICAL = 0.75;         // vertical acceleration factor
  const ACCEL_FLOOR = 0.060125;  // game stops fatiguing below this (low-stamina speed cap)
  const fatiguePerFrame = (stamina) => 1e-4 + (11 - stamina) * 5e-5;

  // Readable names we need from the game's name table.
  const NAMES = [
    'holder', 'state', 'master_ball',                  // ball
    'position',                                        // player role
    'jdir', 'jforce', 'hspeed', 'vspeed',              // steering / velocity
    'my_accel', 'stamina', 'anim',                     // speed rating -> accel, stamina, anim state
    'sprite_index', 'image_index', 'image_xscale',     // rendering
    'x_scrim', 'drivedir',                             // controller
  ];

  // Fine if absent: flicks hold back the game's own keyboard moves (see onNativeKeys), my_route is
  // the dropback path (see cancelDropback).
  const OPTIONAL_NAMES = ['flickVelX', 'flickVelY', 'my_route'];
  const NO_ROUTE = -4;           // the game's own "no route" value (GML noone)

  // Marks a QB who became a runner. Older builds (rbmod.tech) lack it, so the mod keeps its own.
  const RUSHING = 'qb_rushing';
  const OWN_RUSHING = '__qbScrambleRushing';

  // ===== logging ===================================================================
  const TAG = '[qb-scramble]';
  const log = (...a) => console.log(TAG, ...a);
  const warn = (...a) => console.warn(TAG, ...a);
  const debug = (...a) => { if (CONFIG.debug) console.debug(TAG, ...a); };
  const status = { state: 'starting', missing: [], hooks: {} };

  function safely(fn, fallback) {
    try { return fn(); } catch (e) { warn('error (game left untouched):', e); return fallback; }
  }

  // ===== discovery =================================================================
  const globalKeys = () => { try { return Object.keys(window); } catch (e) { return []; } };
  const read = (obj, key) => { try { return obj[key]; } catch (e) { return undefined; } };
  const source = (fn) => { try { return Function.prototype.toString.call(fn); } catch (e) { return ''; } };
  // Ad iframes appear as window[0], window[1], ... and reading a cross-origin one throws, so skip
  // every window. `.window` is one of the few properties readable cross-origin.
  const isWindow = (v) => read(v, 'window') === v;
  const isPlainData = (v) => v && typeof v === 'object' && !(v instanceof Node) && !isWindow(v);

  function findCanvas() {
    return document.querySelector('canvas#canvas') || document.querySelector('canvas');
  }

  // The bundle starts with `var X = { readable_name: "_obf", ... }`.
  function findNameMap() {
    for (const key of globalKeys()) {
      const v = read(window, key);
      if (isPlainData(v) && typeof read(v, 'x_scrim') === 'string' && typeof read(v, 'my_accel') === 'string') return v;
    }
    return null;
  }

  // Object table entry for obj_player: an array element with a value of "obj_player".
  function findPlayerEntry() {
    for (const key of globalKeys()) {
      const table = read(window, key);
      if (!isPlainData(table)) continue;
      for (const k in table) {
        const list = read(table, k);
        if (!Array.isArray(list) || list.length < 50) continue;
        for (const obj of list) {
          if (isPlainData(obj) && Object.keys(obj).some((p) => read(obj, p) === 'obj_player')) return obj;
        }
      }
    }
    return null;
  }

  // Instance lookup + controller id, e.g. lookup(self, other, 98).x_scrim or, in some readable
  // builds, lookup(self, other, YYASSET_REF(0x2B)).gmldrivedir
  function findController(phys, N) {
    const m = new RegExp(`(\\w+)\\(\\s*\\w+,\\s*\\w+,\\s*(?:(\\w+)\\(\\s*)?(0x[\\da-fA-F]+|\\d+)\\s*\\)?\\s*\\)\\.(?:${N.x_scrim}|${N.drivedir})\\b`).exec(phys);
    if (!m || typeof read(window, m[1]) !== 'function') return null;
    if (m[2] && typeof read(window, m[2]) !== 'function') return null;
    const id = Number(m[3]);
    return {
      lookup: (...args) => window[m[1]](...args),        // by name: the runtime can swap this function
      controllerId: m[2] ? window[m[2]](id) : id,        // may be a reference object
      controllerNumber: id,
    };
  }

  // ----- readable builds: functions are globals called gml_Object_... / gml_Script_...
  const BUILT_IN = new Set(['hspeed', 'vspeed', 'sprite_index', 'image_index', 'image_xscale']);

  function discoverReadable(found) {
    const N = {};
    for (const n of [...NAMES, RUSHING, ...OPTIONAL_NAMES]) N[n] = BUILT_IN.has(n) ? n : `gml${n}`;
    found.N = N;
    found.gml = read(window, 'global');
    if (!isPlainData(found.gml)) return { missing: ['GML global object'] };

    // The physics is the player's end-step event, or a script that the controller calls per player.
    found.physics = ['gml_Object_obj_player_Step_2', 'gml_Script_s_obj_player_step2']
      .map((name) => read(window, name))
      .find((fn) => {
        const s = typeof fn === 'function' ? source(fn) : '';
        return s.includes(`.${N.jforce}`) && s.includes(`.${N.my_accel}`) && /\D0?\.94\b/.test(s);
      });
    if (!found.physics) return { missing: ['player physics function'] };
    found.draw = read(window, 'gml_Object_obj_player_Draw_0');
    if (typeof found.draw !== 'function') return { missing: ['player draw event'] };
    found.makeRunner = read(window, 'gml_Script_s_qb_run');
    if (typeof found.makeRunner !== 'function') return { missing: ['make-runner function'] };

    const controller = findController(source(found.physics), N);
    if (!controller) return { missing: ['instance lookup / controller id'] };
    Object.assign(found, controller);

    // Optional: the game's own keyboard moves (juke, dive).
    const keys = read(window, 'gml_Script_s_check_human_control');
    if (typeof keys === 'function') found.nativeKeys = keys;
    return { found };
  }

  function discover() {
    const found = {};
    found.canvas = findCanvas();
    if (!found.canvas) return { missing: ['game canvas'] };

    const map = findNameMap();
    if (!map) {
      return typeof read(window, 'gml_Script_s_qb_run') === 'function'
        ? discoverReadable(found)
        : { missing: ['readable-name table'] };
    }
    const N = {};
    const missing = NAMES.filter((n) => typeof map[n] !== 'string');
    if (missing.length) return { missing: missing.map((n) => `name "${n}"`) };
    for (const n of [...NAMES, ...OPTIONAL_NAMES]) N[n] = map[n];
    N[RUSHING] = map[RUSHING] || OWN_RUSHING;
    found.ownRushing = !map[RUSHING];
    found.N = N;

    found.gml = read(window, 'global');
    if (!isPlainData(found.gml)) return { missing: ['GML global object'] };

    const entry = findPlayerEntry();
    if (!entry) return { missing: ['obj_player object table entry'] };
    const events = Object.keys(entry).filter((k) => typeof entry[k] === 'function');
    const physicsKey = events.find((k) => {
      const s = source(entry[k]);
      return s.includes(`.${N.jforce}`) && s.includes('0.94') && s.includes(`.${N.hspeed}`);
    });
    // Draw event: calls draw(self, self.sprite_index, self.image_index, ...).
    // Whitespace-tolerant: some builds split the arguments across lines.
    const drawCall = new RegExp(`\\w+\\(\\s*\\w+,\\s*\\w+\\.${N.sprite_index},\\s*\\w+\\.${N.image_index},`);
    const drawKey = events.find((k) => k !== physicsKey && drawCall.test(source(entry[k])));
    if (!physicsKey) return { missing: ['player physics event'] };
    if (!drawKey) return { missing: ['player draw event'] };
    found.physics = entry[physicsKey];
    found.draw = entry[drawKey];

    const phys = source(found.physics);
    const controller = findController(phys, N);
    if (!controller) return { missing: ['instance lookup / controller id'] };
    Object.assign(found, controller);

    // Make-runner: sets qb_rushing = true (or, without that name, ball state 5) and position = 2 on the carrier.
    const runnerMark = found.ownRushing ? `.${N.state} = ${STATE_CARRIED};` : `.${N[RUSHING]} = true`;
    // Native keys (optional): turns a W key press (87) into a flick, i.e. juke or dive.
    for (const key of globalKeys()) {
      if (!/^_\w+$/.test(key)) continue;
      const fn = read(window, key);
      if (typeof fn !== 'function' || (fn.length !== 2 && fn.length !== 3)) continue;
      const s = source(fn);
      if (!found.makeRunner && fn.length === 3 && s.includes(runnerMark) && s.includes(`.${N.position} = 2`)) found.makeRunner = fn;
      if (!found.nativeKeys && fn.length === 2 && N.flickVelX && s.includes('(87)') && s.includes(`.${N.flickVelX} =`)) found.nativeKeys = fn;
      if (found.makeRunner && found.nativeKeys) break;
    }
    if (!found.makeRunner) return { missing: ['make-runner function'] };

    if (!phys.includes(String(ACCEL_FLOOR))) warn('physics constants differ from the analysed build; speeds may be off');
    return { found };
  }

  // ===== game state ================================================================
  let H = null;                   // discovered hooks
  let N = null;                   // resolved field names
  let runSprite = null;           // learned from any ball carrier in the run anim

  const inst = (self, id) => H.lookup(self, self, id);
  const ballOf = (self) => {
    const id = H.gml[N.master_ball];
    return id > 0 || (id && typeof id === 'object') ? inst(self, id) : null;
  };
  const isActive = (ball) => ball && (ball[N.state] === STATE_AIMING || ball[N.state] === STATE_CARRIED);
  // The holder is an instance id: a number, or a reference object in newer runtimes.
  const holds = (ball, player) => {
    const holder = ball && ball[N.holder];
    if (holder && typeof holder === 'object') return inst(player, holder) === player;
    return holder > 0 && holder === player.id;
  };

  function isPastLine(qb) {
    const ctl = inst(qb, H.controllerId);
    const dir = ctl[N.drivedir];
    return dir === 1 ? qb.x > ctl[N.x_scrim] : dir === -1 ? qb.x < ctl[N.x_scrim] : false;
  }

  // Past the line the QB is an ordinary runner: the game steers him and its own keys work.
  const isRunner = (qb, ball) => ball[N.state] === STATE_CARRIED && isPastLine(qb);

  // ===== input =====================================================================
  const KEYS = {
    KeyW: 'up', ArrowUp: 'up', KeyS: 'down', ArrowDown: 'down',
    KeyA: 'left', ArrowLeft: 'left', KeyD: 'right', ArrowRight: 'right',
  };
  const held = { up: false, down: false, left: false, right: false };
  const setKey = (down) => (e) => { const k = KEYS[e.code]; if (k) held[k] = down; };

  // The aiming drag is often still held when the QB crosses the line. The game would read its release
  // as a swipe, and since the camera moves with the QB, as a forward one: a dive. Ignore that drag
  // until shortly after its release; a new press counts as usual.
  const pointer = {
    down: false, stale: false, releasedAt: 0,
    press() { this.down = true; this.stale = false; },
    release() { this.down = false; this.releasedAt = performance.now(); },
    ignoreDrag() { if (this.down) this.stale = true; },
    isStale() {
      if (this.stale && !this.down && performance.now() - this.releasedAt > 150) this.stale = false;
      return this.stale;
    },
  };

  // GML direction in degrees (0 = right, 90 = up), or null when no key is held.
  function inputDirection() {
    const dx = (held.right ? 1 : 0) - (held.left ? 1 : 0);
    const dy = (held.down ? 1 : 0) - (held.up ? 1 : 0);
    return dx || dy ? Math.atan2(-dy, dx) * 180 / Math.PI : null;
  }

  const holdingForward = (qb) => (inst(qb, H.controllerId)[N.drivedir] === 1 ? held.right && !held.left : held.left && !held.right);

  // ===== movement ==================================================================
  const manual = { vx: 0, vy: 0 };
  const resetManual = () => { manual.vx = 0; manual.vy = 0; };

  // Same model as the game's physics: v += dir * accel (vertical 75%), v *= 0.94.
  // Returns the distance moved this tick, hypot(dx, dy).
  function moveManually(qb, dir, accel) {
    const rad = dir * Math.PI / 180;
    manual.vx = (manual.vx + Math.cos(rad) * accel) * DAMPING;
    manual.vy = (manual.vy - Math.sin(rad) * accel * VERTICAL) * DAMPING;
    qb.x += manual.vx;
    qb.y += manual.vy;
    return Math.hypot(manual.vx, manual.vy);
  }

  // Distance-based stamina: accel decays with distance relative to current top speed
  // (incl. boost), matching the game's per-tick rate at full speed; never below the floor.
  function fatigue(accel, distance, stamina, boost) {
    if (accel <= ACCEL_FLOOR) return accel;
    const effort = Math.min(distance / (accel * boost / (1 - DAMPING)), 1);
    return Math.max(ACCEL_FLOOR, accel * (1 - fatiguePerFrame(stamina || 5) * effort));
  }

  // ===== animation (render only) ===================================================
  // Fixed-interval stride clock. Pocket (stance anim): draw swaps in the run sprite + this
  // frame. Scramble (run anim): game's run sprite, frame from this clock. Restored after draw.
  const runCycle = {
    qb: null, frame: 0, timer: 0, lastTime: 0, facing: 0,
    tick(qb, speed, vx, now) {
      const A = CONFIG.animation;
      const dt = this.lastTime ? Math.min((now - this.lastTime) / 1000, A.maxDt) : 0;
      this.lastTime = now;
      this.qb = qb;
      if (Math.abs(vx) > 0.05) this.facing = Math.sign(vx);
      if (speed < A.minSpeed) return;                       // stationary: hold frame
      this.timer += A.mode === 'speed'
        ? dt * Math.min(speed * A.fpsPerSpeed, A.maxFps)
        : dt / A.secondsPerFrame;
      while (this.timer >= 1) { this.timer -= 1; this.frame += 1; }
    },
    pause() { this.qb = null; this.lastTime = 0; },          // keep frame: resume without a jump
    reset() { this.pause(); this.frame = 0; this.timer = 0; this.facing = 0; },
  };

  function drawPlayer(self, original, args, thisArg) {
    const anim = self[N.anim];
    const swap = runCycle.qb === self && (anim === ANIM_RUN || (anim === ANIM_STANCE && runSprite !== null));
    if (!swap) return original.apply(thisArg, args);
    const saved = [self[N.sprite_index], self[N.image_index], self[N.image_xscale]];
    try {
      self[N.image_index] = runCycle.frame;
      if (anim === ANIM_STANCE) {
        self[N.sprite_index] = runSprite;
        if (runCycle.facing) self[N.image_xscale] = Math.abs(saved[2] || 1) * runCycle.facing;
      }
      return original.apply(thisArg, args);
    } finally {
      [self[N.sprite_index], self[N.image_index], self[N.image_xscale]] = saved;
    }
  }

  // ===== per-tick wiring ===========================================================
  let lastLoggedPlay = null;

  function learnRunSprite(self, ball) {
    if (runSprite === null && self[N.anim] === ANIM_RUN && holds(ball, self)) {
      runSprite = self[N.sprite_index];
      debug('learned run-cycle sprite', runSprite);
    }
  }

  // No key, or a runner past the line: the game's movement, steering and fatigue run untouched;
  // only the render clock follows a scrambling QB.
  function passThrough(self, ball, original, args, thisArg) {
    resetManual();
    const result = original.apply(thisArg, args);
    safely(() => {
      if (ball[N.state] === STATE_CARRIED && self[N.anim] === ANIM_RUN) {
        runCycle.tick(self, Math.hypot(self[N.hspeed], self[N.vspeed]), self[N.hspeed], performance.now());
      } else {
        runCycle.pause();
      }
    });
    return result;
  }

  // From under center the game runs the QB along a dropback route, and would pull him back onto it
  // as soon as the keys are released. Steering him cancels the route, as in shotgun, which has none.
  // Waits for the run sprite: without a route he goes straight to the stance, where drawing needs it.
  function cancelDropback(self, ball) {
    if (N.my_route && ball[N.state] === STATE_AIMING && runSprite !== null) self[N.my_route] = NO_ROUTE;
  }

  // Key held: steer through the game's physics (manual move in the stance), scramble boost,
  // distance-based stamina, line-of-scrimmage rule.
  function keyControl(self, ball, dir, original, args, thisArg) {
    const boost = ball[N.state] === STATE_CARRIED ? CONFIG.scrambleBoost : 1;
    const accel = self[N.my_accel];
    safely(() => { cancelDropback(self, ball); self[N.jdir] = dir; self[N.jforce] = boost; });

    const result = original.apply(thisArg, args);

    safely(() => {
      const now = performance.now();
      let distance = 0;
      if (self[N.jforce] > 0) {
        resetManual();
        distance = Math.hypot(self[N.hspeed], self[N.vspeed]);
        runCycle.tick(self, distance, self[N.hspeed], now);
      } else if (self[N.anim] === ANIM_STANCE) {
        distance = moveManually(self, dir, accel);
        runCycle.tick(self, distance, manual.vx, now);
      } else {
        resetManual();                                       // tackle/throw anim: respect the game
        runCycle.pause();
      }
      self[N.my_accel] = fatigue(accel, distance, self[N.stamina], boost);

      if (ball[N.state] === STATE_AIMING && isPastLine(self)) {
        H.makeRunner(ball, ball, true);
        self[N.hspeed] += manual.vx;                         // keep the momentum of a manual move
        self[N.vspeed] += manual.vy;
        resetManual();
        pointer.ignoreDrag();
        debug('QB crossed the line of scrimmage: now a runner, throwing disabled');
      }
    });
    return result;
  }

  function onPlayerPhysics(self, original, args, thisArg) {
    // Cheap filter: anyone not running and not the QB goes straight through.
    const role = self[N.position];
    const maybeQB = role === POS_QB || self[N.qb_rushing];
    if (!maybeQB && self[N.anim] !== ANIM_RUN) return original.apply(thisArg, args);

    const ball = safely(() => ballOf(self), null);
    if (!maybeQB) {
      const r = original.apply(thisArg, args);
      safely(() => learnRunSprite(self, ball));
      return r;
    }

    const controlled = safely(() => isActive(ball) && holds(ball, self), false);
    if (!controlled) {
      if (runCycle.qb === self) safely(() => (isActive(ball) ? runCycle.pause() : runCycle.reset()));
      const r = original.apply(thisArg, args);
      safely(() => learnRunSprite(self, ball));
      return r;
    }
    if (lastLoggedPlay !== ball) { lastLoggedPlay = ball; debug('QB has the ball; keyboard control active'); }

    const runner = safely(() => isRunner(self, ball), false);
    // Holding forward keeps the scramble boost. The game sets the force again every tick.
    if (runner && self[N.jforce] > 0 && holdingForward(self)) self[N.jforce] = Math.max(self[N.jforce], CONFIG.scrambleBoost);
    const dir = runner ? null : inputDirection();
    const r = dir === null
      ? passThrough(self, ball, original, args, thisArg)
      : keyControl(self, ball, dir, original, args, thisArg);
    safely(() => learnRunSprite(self, ball));
    return r;
  }

  // The game has its own keys for the ball carrier: W/S sidestep, A/D stutter-step or dive.
  // They'd fire on the same key presses that steer the QB, so skip them while a key steers a
  // scrambling QB behind the line. Past it, and for every other ball carrier, they work as usual.
  function onNativeKeys(self, original, args, thisArg) {
    const steering = safely(() => {
      if (!self[N.qb_rushing] || inputDirection() === null) return false;
      const ball = ballOf(self);
      return holds(ball, self) && !isRunner(self, ball);
    }, false);
    if (steering) pointer.ignoreDrag();
    if (steering || (self[N.qb_rushing] && pointer.isStale())) {
      H.gml[N.flickVelX] = 0;                                // drop swipes; new key presses are read by the original
      H.gml[N.flickVelY] = 0;
    }
    return steering ? undefined : original.apply(thisArg, args);
  }

  // Older builds only: mark the QB when the game (or the mod) makes him a runner.
  function onMakeRunner(ball, original, args, thisArg) {
    const result = original.apply(thisArg, args);
    safely(() => { if (ball[N.state] === STATE_CARRIED) inst(ball, ball[N.holder])[N.qb_rushing] = true; });
    return result;
  }

  // ===== patching ==================================================================
  // Walk window globals and everything reachable from them (breadth-first, bounded) and
  // call onMatch(container, key, path) for every property holding `target`.
  function forEachReference(target, maxDepth, onMatch) {
    const visited = new WeakSet();
    const queue = [];
    for (const key of globalKeys()) {
      const v = read(window, key);
      if (v === target) onMatch(window, key, key);
      else if (isPlainData(v)) queue.push([v, 0, key]);
    }
    const budget = 600000;
    for (let i = 0; i < queue.length && i < budget; i++) {
      const [obj, depth, path] = queue[i];
      if (visited.has(obj)) continue;
      visited.add(obj);
      let keys;
      try { keys = Array.isArray(obj) ? obj.keys() : Object.keys(obj); } catch (e) { continue; }
      for (const k of keys) {
        const v = read(obj, k);
        if (v === target) onMatch(obj, k, `${path}.${k}`);
        else if (depth < maxDepth && isPlainData(v) && !ArrayBuffer.isView(v)) queue.push([v, depth + 1, `${path}.${k}`]);
      }
    }
  }

  // Replace every reference to `original`: window globals, the object table entry, and the
  // runtime's object definitions (which copied the event functions at game start).
  function replaceEverywhere(original, wrapper) {
    const paths = [];
    forEachReference(original, 5, (obj, k, path) => {
      try { obj[k] = wrapper; paths.push(path); } catch (e) { /* read-only */ }
    });
    return paths;
  }

  const originals = {};
  function patchFunction(name, original, handler) {
    originals[name] = original;
    let calls = 0;
    const wrapper = function (self) {
      if (calls++ === 0) debug(`${name} hook running`);
      return handler(self, original, arguments, this);
    };
    status.calls = status.calls || {};
    Object.defineProperty(status.calls, name, { get: () => calls, enumerable: true });
    return replaceEverywhere(original, wrapper);
  }

  // Console check: __qbScramble.verify() -> any references to the unpatched events left?
  status.verify = () => {
    const left = {};
    for (const name in originals) {
      left[name] = [];
      forEachReference(originals[name], 7, (o, k, path) => left[name].push(path));
    }
    return left;
  };

  // ===== boot ======================================================================
  function install(found) {
    H = found;
    N = found.N;
    window.addEventListener('keydown', setKey(true), true);
    window.addEventListener('keyup', setKey(false), true);
    window.addEventListener('pointerdown', () => pointer.press(), true);
    for (const type of ['pointerup', 'pointercancel']) window.addEventListener(type, () => pointer.release(), true);
    window.addEventListener('blur', () => { for (const k in held) held[k] = false; });

    status.hooks.physics = patchFunction('physics', found.physics, onPlayerPhysics);
    status.hooks.draw = patchFunction('draw', found.draw, drawPlayer);
    if (found.ownRushing) {
      status.hooks.makeRunner = patchFunction('makeRunner', found.makeRunner, onMakeRunner);
      const original = found.makeRunner;
      found.makeRunner = function (ball) { return onMakeRunner(ball, original, arguments, this); };
    }
    if (found.nativeKeys) status.hooks.nativeKeys = patchFunction('nativeKeys', found.nativeKeys, onNativeKeys);
    status.missing = [];
    status.controllerId = found.controllerNumber;
    status.state = status.hooks.physics.length && status.hooks.draw.length ? 'installed' : 'partial';
    log(`${status.state}: controller ${status.controllerId}; patched`, status.hooks);
    if (status.state !== 'installed') warn('some hooks could not be patched; QB control may not work');
  }

  function boot() {
    if (window.__qbScramble) return;               // once per frame/page
    window.__qbScramble = status;                  // inspect in the console: __qbScramble
    const started = Date.now();
    let lastMissing = '';

    (function attempt() {
      const result = safely(discover, { missing: ['discovery error'] });
      if (result.found) { safely(() => install(result.found)); return; }

      const missing = result.missing.join(', ');
      status.missing = result.missing;
      // No canvas: not a game frame (ads, embeds). Stay silent there.
      if (missing !== 'game canvas' && missing !== lastMissing) { log('waiting for game:', missing); lastMissing = missing; }
      if (Date.now() - started < CONFIG.discoveryTimeoutMs) { setTimeout(attempt, 500); return; }

      status.state = 'unsupported';
      if (missing !== 'game canvas') {
        warn(`gave up: could not find ${missing}. The site's bundle may have changed; the game runs unmodified.`);
      }
    })();
  }

  boot();
})();
