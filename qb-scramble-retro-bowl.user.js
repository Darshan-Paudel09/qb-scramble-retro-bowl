// ==UserScript==
// @name         QB Scramble Retro Bowl
// @namespace    https://github.com/darshanpaudel/qb-scramble-retro-bowl
// @version      1.0.0
// @description  WASD/Arrow QB pocket movement, passing behind the line of scrimmage, speed scaling, distance-based scramble stamina, and smooth ~0.25s stride animation.
// @author       Darshan Paudel / Lehigh University
// @match        http://localhost/*
// @match        http://127.0.0.1/*
// @grant        none
// ==/UserScript==

// QB Scramble mod by Darshan Paudel / Lehigh University. See NOTES.md for the hooked names.
// Runs on the page after the game script has loaded and before the game initialises (window.onload).
//
// Modules (top to bottom): config, input, game state, movement, animation, install.
// With no movement key held the game runs completely untouched.
(function () {
  'use strict';

  // Install once, even if loaded both as a userscript and via a <script> tag.
  if (window.__qbScrambleInstalled) return;
  window.__qbScrambleInstalled = true;

  // ===== config ====================================================================
  const SCRAMBLE_BOOST = 1.1;    // key-steered scramble speed vs pocket movement (~10%)
  const ANIMATION = {
    // 'speed' = fps scales with the QB's current speed (faster QB = faster legs),
    // 'time' = fixed interval, 'distance' = one frame per N pixels moved
    mode: 'speed',
    fpsPerSpeed: 8,              // 'speed' mode: run-cycle fps per px/tick of QB speed
    maxFps: 20,                  // 'speed' mode: cap so the cycle never gets jittery
    secondsPerFrame: 0.25,       // run-cycle step interval in 'time' mode (try 0.5 for slower)
    pixelsPerFrame: 12,          // run-cycle step distance in 'distance' mode
    minSpeed: 0.1,               // below this (px/tick) the QB counts as stationary: frame holds
    maxDt: 0.1,                  // clamp dt (s) so a tab switch or hitch can't skip frames
  };

  // Obfuscated identifiers from the game build.
  const G = {
    ballStep: '_rs1',      // ball step (per frame); used to capture the ball instance
    playerPhysics: '_C8',  // obj_player event: heading/force -> velocity, native fatigue
    playerDraw: '_F8',     // obj_player draw event: draws sprite_index at image_index
    makeRunner: '_it1',    // turn ball-carrier QB into a runner (ball state 5)
    inst: '_Jm',           // resolve object/instance id -> instance
  };
  const F = {
    holder: '_J71', state: '_qA',                       // ball
    position: '_4r', qbRushing: '_cx1',                 // player role
    dir: '_I71', force: '_G71',                         // player steering (jdir, jforce)
    hspeed: '_Rb', vspeed: '_Sb',                       // player velocity
    accel: '_Ex1', stamina: '_Fx1', anim: '_wu1',       // my_accel, stamina rating 1-10, anim state
    sprite: '_Us', frame: '_2t', xscale: '_bn',         // sprite_index, image_index, image_xscale
    xScrim: '_Vg1', driveDir: '_uW',                    // controller
  };
  const CONTROLLER = 99;
  const STATE_AIMING = 2;
  const STATE_CARRIED = 5;
  const POS_QB = 1;
  const ANIM_RUN = 2;            // run anim (sprite 40 when carrying the ball)
  const ANIM_STANCE = 11;        // throwing stance: the game zeroes drive force here
  const SPR_RUN_CARRIER = 40;    // run cycle sprite used for a ball carrier (anim 2)

  // Game physics constants (player velocity update in _C8).
  const DAMPING = 0.94;          // velocity *= 0.94 each frame -> top speed = accel * force / 0.06
  const VERTICAL = 0.75;         // vertical acceleration factor
  const ACCEL_FLOOR = 0.060125;  // game stops fatiguing below this accel (low-stamina speed cap)
  // Game's per-frame fatigue at full speed: accel *= 0.9999 - (11 - stamina) * 5e-5
  const fatiguePerFrame = (stamina) => 1e-4 + (11 - stamina) * 5e-5;

  // ===== input =====================================================================
  const KEYS = {
    KeyW: 'up', ArrowUp: 'up', KeyS: 'down', ArrowDown: 'down',
    KeyA: 'left', ArrowLeft: 'left', KeyD: 'right', ArrowRight: 'right',
  };
  const held = { up: false, down: false, left: false, right: false };
  const setKey = (down) => (e) => { const k = KEYS[e.code]; if (k) held[k] = down; };
  window.addEventListener('keydown', setKey(true), true);
  window.addEventListener('keyup', setKey(false), true);
  window.addEventListener('blur', () => { for (const k in held) held[k] = false; });

  // GML direction in degrees (0 = right, 90 = up), or null when no key is held.
  function inputDirection() {
    const dx = (held.right ? 1 : 0) - (held.left ? 1 : 0);
    const dy = (held.down ? 1 : 0) - (held.up ? 1 : 0);
    return dx || dy ? Math.atan2(-dy, dx) * 180 / Math.PI : null;
  }

  // ===== game state ================================================================
  const inst = (self, id) => window[G.inst](self, self, id);
  let ball = null; // captured from the ball step each frame

  const isActivePlay = () => ball && (ball[F.state] === STATE_AIMING || ball[F.state] === STATE_CARRIED);
  const isScramble = () => ball[F.state] === STATE_CARRIED;

  function isControlledQB(player) {
    // Cheap filter first: only the QB (or the QB turned runner) can qualify.
    if (player[F.position] !== POS_QB && !player[F.qbRushing]) return false;
    // GML truthiness: "noone" is -4, so only positive ids are a real holder.
    if (!isActivePlay() || !(ball[F.holder] > 0)) return false;
    return inst(ball, ball[F.holder]) === player;
  }

  function isPastLine(qb) {
    const ctl = inst(qb, CONTROLLER);
    const dir = ctl[F.driveDir];
    return dir === 1 ? qb.x > ctl[F.xScrim] : dir === -1 ? qb.x < ctl[F.xScrim] : false;
  }

  // ===== movement ==================================================================
  // Own velocity, used only in the throwing stance where the game zeroes drive force.
  const manual = { vx: 0, vy: 0 };
  const resetManual = () => { manual.vx = 0; manual.vy = 0; };

  // Same model as the game's player physics: v += dir * accel (vertical 75%), v *= 0.94.
  function moveManually(qb, dir, accel) {
    const rad = dir * Math.PI / 180;
    manual.vx = (manual.vx + Math.cos(rad) * accel) * DAMPING;
    manual.vy = (manual.vy - Math.sin(rad) * accel * VERTICAL) * DAMPING;
    qb.x += manual.vx;
    qb.y += manual.vy;
    return Math.hypot(manual.vx, manual.vy);
  }

  // Distance-based fatigue: accel decays in proportion to distance covered relative to
  // current top speed (which includes the scramble boost), matching the game's per-frame
  // rate at full speed. Never drops below the game's floor.
  function fatigue(accel, distance, stamina, boost) {
    if (accel <= ACCEL_FLOOR) return accel;
    const topSpeed = accel * boost / (1 - DAMPING);
    const effort = Math.min(distance / topSpeed, 1);
    return Math.max(ACCEL_FLOOR, accel * (1 - fatiguePerFrame(stamina || 5) * effort));
  }

  // ===== animation (render only) ===================================================
  // One run-cycle clock for the ball-carrying QB, stepped on a fixed interval with an
  // accumulator, so the drawn frame never depends on render rate or state changes.
  //  - Pocket (anim 11, throwing stance, which throwing and the drag-back tuck need): the
  //    draw swaps in the run sprite + this frame while the mod is moving the QB.
  //  - Scramble (anim 2, QB is a runner): the game's run sprite is kept and only its frame
  //    comes from this clock, replacing the game's per-tick image_speed stepping.
  // The game's own sprite_index/image_index are never changed; the swap lasts one draw call.
  const runCycle = {
    qb: null,
    frame: 0,        // integer frame index; the draw call wraps it by the sprite's frame count
    timer: 0,        // accumulated fraction of a frame step
    lastTime: 0,     // ms timestamp of the previous tick (0 = clock paused)
    facing: 0,       // -1 / 1 from horizontal movement, used for the pocket sprite swap

    // Called once per game tick for the QB with their current speed (px/tick).
    tick(qb, speed, vx, now) {
      const dt = this.lastTime ? Math.min((now - this.lastTime) / 1000, ANIMATION.maxDt) : 0;
      this.lastTime = now;
      this.qb = qb;
      if (Math.abs(vx) > 0.05) this.facing = Math.sign(vx);
      if (speed < ANIMATION.minSpeed) return;    // stationary: hold the current frame
      if (ANIMATION.mode === 'speed') {
        this.timer += dt * Math.min(speed * ANIMATION.fpsPerSpeed, ANIMATION.maxFps);
      } else if (ANIMATION.mode === 'distance') {
        this.timer += speed / ANIMATION.pixelsPerFrame;
      } else {
        this.timer += dt / ANIMATION.secondsPerFrame;
      }
      while (this.timer >= 1) { this.timer -= 1; this.frame += 1; }
    },
    // Stop drawing the run cycle but keep frame/timer, so resuming continues seamlessly.
    pause() { this.qb = null; this.lastTime = 0; },
    // Play over: start the next play from frame 0.
    reset() { this.pause(); this.frame = 0; this.timer = 0; this.facing = 0; },
  };

  function drawPlayer(self, original, args, thisArg) {
    const anim = self[F.anim];
    if (runCycle.qb !== self || (anim !== ANIM_STANCE && anim !== ANIM_RUN)) {
      return original.apply(thisArg, args);
    }
    const saved = { sprite: self[F.sprite], frame: self[F.frame], xscale: self[F.xscale] };
    try {
      self[F.frame] = runCycle.frame;
      if (anim === ANIM_STANCE) {
        self[F.sprite] = SPR_RUN_CARRIER;
        if (runCycle.facing) self[F.xscale] = Math.abs(saved.xscale || 1) * runCycle.facing;
      }
      return original.apply(thisArg, args);
    } finally {
      self[F.sprite] = saved.sprite;
      self[F.frame] = saved.frame;
      self[F.xscale] = saved.xscale;
    }
  }

  // ===== per-frame wiring ==========================================================
  // Runs mod code without ever letting a mod error break the game frame.
  function safely(fn) {
    try { return fn(); } catch (e) { console.warn('[qb-mod]', e); return undefined; }
  }

  // No movement key: the game's movement, steering and fatigue run untouched. Only the
  // render clock follows a scrambling QB, so the run cycle stays smooth with touch steering too.
  function passThrough(self, original, args, thisArg) {
    resetManual();
    const result = original.apply(thisArg, args);
    safely(() => {
      if (isScramble() && self[F.anim] === ANIM_RUN) {
        runCycle.tick(self, Math.hypot(self[F.hspeed], self[F.vspeed]), self[F.hspeed], performance.now());
      } else {
        runCycle.pause();                       // pocket with no keys: native stance sprite
      }
    });
    return result;
  }

  // Movement key held: steer through the game's physics (manual move in the stance),
  // apply the scramble boost, distance-based fatigue and the line-of-scrimmage rule.
  function keyControl(self, dir, original, args, thisArg) {
    const boost = isScramble() ? SCRAMBLE_BOOST : 1;
    const accel = self[F.accel];
    safely(() => { self[F.dir] = dir; self[F.force] = boost; });

    const result = original.apply(thisArg, args);

    safely(() => {
      const now = performance.now();
      let distance = 0;
      if (self[F.force] > 0) {
        // Game physics moved the QB with our heading (running anims).
        resetManual();
        distance = Math.hypot(self[F.hspeed], self[F.vspeed]);
        runCycle.tick(self, distance, self[F.hspeed], now);
      } else if (self[F.anim] === ANIM_STANCE) {
        // Throwing stance: move with the same physics ourselves and show the run cycle.
        distance = moveManually(self, dir, accel);
        runCycle.tick(self, distance, manual.vx, now);
      } else {
        // Any other anim where the game holds the player still (tackle, throw, ...): respect it.
        resetManual();
        runCycle.pause();
      }
      // Replace whatever the game drained this frame with the distance-based drain.
      self[F.accel] = fatigue(accel, distance, self[F.stamina], boost);

      // Moved past the line while still able to throw: become a runner (no more aiming/throwing).
      // The run-cycle clock keeps going, so the stance->run switch has no frame jump.
      if (ball[F.state] === STATE_AIMING && isPastLine(self)) {
        window[G.makeRunner](ball, ball, true);
      }
    });
    return result;
  }

  function onPlayerPhysics(self, original, args, thisArg) {
    const isQB = safely(() => isControlledQB(self));
    if (!isQB) {
      // This player was the animated QB but no longer is (threw, handed off, play over).
      if (runCycle.qb === self) safely(() => (isActivePlay() ? runCycle.pause() : runCycle.reset()));
      return original.apply(thisArg, args);
    }
    const dir = inputDirection();
    return dir === null
      ? passThrough(self, original, args, thisArg)
      : keyControl(self, dir, original, args, thisArg);
  }

  // ===== install ===================================================================
  // The game's object table (var _W, built at load) holds event functions by reference,
  // so swapping the global alone is not enough; replace matching entries in the table too.
  function replaceInObjectTable(original, replacement) {
    let count = 0;
    const table = window._W;
    for (const key in table) {
      const list = table[key];
      if (!Array.isArray(list)) continue;
      for (const obj of list) {
        if (!obj || typeof obj !== 'object') continue;
        for (const prop in obj) {
          if (obj[prop] === original) { obj[prop] = replacement; count++; }
        }
      }
    }
    return count;
  }

  // Wrap a game event function both globally and in the object table.
  function patchEvent(name, handler) {
    const original = window[name];
    const wrapper = function (self) { return handler(self, original, arguments, this); };
    window[name] = wrapper;
    return replaceInObjectTable(original, wrapper);
  }

  for (const key in G) {
    if (typeof window[G[key]] !== 'function') {
      console.warn(`[qb-mod] ${G[key]} not found; mod not installed`);
      return;
    }
  }

  const originalBallStep = window[G.ballStep];
  window[G.ballStep] = function (self) {
    ball = self;
    // Play over (even if the QB instance is gone): next play's run cycle starts at frame 0.
    if (runCycle.qb && !isActivePlay()) runCycle.reset();
    return originalBallStep.apply(this, arguments);
  };
  const physics = patchEvent(G.playerPhysics, onPlayerPhysics);
  const draw = patchEvent(G.playerDraw, drawPlayer);

  if (!physics || !draw) console.warn(`[qb-mod] object table patch incomplete (physics ${physics}, draw ${draw})`);
  console.log(`[qb-mod] installed (physics ${physics}, draw ${draw} object event(s) patched)`);
})();
