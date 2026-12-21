// ==UserScript==
// @name         Retro Bowl Pocket Blocking
// @namespace    https://github.com/Darshan-Paudel09/qb-scramble-retro-bowl
// @version      1.1.0
// @description  On passing plays the offensive line and blocking tight ends form a pocket the QB can step up into.
// @author       Darshan Paudel
// @match        https://retrobowl.org/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  // Distances are game pixels (about 20 = one yard upfield, 7 = one yard sideways).
  // depth: how far behind the line of scrimmage. width: how far from the center.
  const POCKET = {
    center:   { depth: 12, width: 0 },
    guard:    { depth: 16, width: 15 },
    tackle:   { depth: 30, width: 42 },
    tightEnd: { depth: 34, width: 56 },
  };
  const EDGE_RUSH_WIDTH = 64;    // how wide edge rushers run before turning the corner
  const CORNER = 25;             // they turn in once they are this close to the QB's depth
  const RIDE = { depth: 85, width: 52 };  // tackles and tight ends push a rusher upfield toward this spot, past the pocket
  const RIDE_SPEED = 0.5;        // px per tick
  const HOLD_TIME = 3500;        // ms after the snap that blockers can't be knocked down
  const OUTSIDE_RANGE = 60;      // tackles and tight ends pick up a rusher from this far
  const INSIDE_RANGE = 28;       // the center and guards stay in their lane
  // The game's line-up numbers: blocker type and side (-1 = top of the screen).
  const SLOTS = {
    3: ['center', 0], 4: ['guard', -1], 5: ['guard', 1], 6: ['tackle', -1],
    7: ['tackle', 1], 8: ['tightEnd', 1], 10: ['tightEnd', -1],
  };

  const POS_QB = 1, POS_BLOCKER = 5, POS_LINE_RUSHER = 6;
  const BALL_WITH_QB = 2;        // dropback / aiming, so runs and handoffs keep the normal blocking
  const ANIM_ENGAGED = 3;
  const CAN_MOVE = [0, 1, 2];    // idle, set, run
  const EDGE_SIDE = { 3: -1, 4: 1 };   // line-up numbers of the two outside rushers
  const NO_ROUTE = -4;
  const NAMES = [
    'holder', 'state', 'master_ball', 'position', 'inum', 'anim', 'tackling', 'jdir', 'jforce', 'my_route',
    'my_route_end_dir', 'x_scrim', 'y_scrim', 'drivedir',
    'tacklecount', 'defensive_cover', 'randyards', 'bouncedist',
  ];

  const log = (...a) => console.log('[pocket]', ...a);
  const read = (o, k) => { try { return o[k]; } catch (e) { return undefined; } };
  const source = (fn) => { try { return Function.prototype.toString.call(fn); } catch (e) { return ''; } };
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  function discover() {
    let N = null;
    const keys = Object.keys(window);
    for (const k of keys) {
      const v = read(window, k);
      if (v && typeof v === 'object' && read(v, 'window') !== v && typeof read(v, 'x_scrim') === 'string') { N = v; break; }
    }
    if (!N) return 'name table';
    const missing = NAMES.find((n) => typeof N[n] !== 'string');
    if (missing) return missing;

    // The offense's movement decisions: the only function using the route's end direction and force 0.9.
    let aimKey = null, rushKey = null, lookupKey = null, controllerId = null;
    const lookup = new RegExp(`(\\w+)\\(\\s*\\w+,\\s*\\w+,\\s*(\\d+)\\s*\\)\\.${N.x_scrim}\\b`);
    for (const k of keys) {
      const fn = read(window, k);
      if (typeof fn !== 'function') continue;
      const s = source(fn);
      if (!aimKey && fn.length === 2 && s.includes(`.${N.my_route_end_dir}`) && s.includes(`.${N.jforce} = 0.9`)) aimKey = k;
      if (!rushKey && fn.length === 2 && ['defensive_cover', 'randyards', 'bouncedist', 'jforce'].every((n) => s.includes(`.${N[n]}`))) rushKey = k;
      if (!lookupKey) { const m = lookup.exec(s); if (m) { lookupKey = m[1]; controllerId = Number(m[2]); } }
      if (aimKey && rushKey && lookupKey) return { N, aimKey, rushKey, lookupKey, controllerId };
    }
    return !aimKey ? 'blocking function' : !rushKey ? 'rush function' : 'instance lookup';
  }

  function install({ N, aimKey, rushKey, lookupKey, controllerId }) {
    const inst = (id) => window[lookupKey](null, null, id);
    const edges = {};            // the outside rusher on each side
    const defenders = new Set(); // everyone on defense this play
    let elapsed = 0, last = 0;   // time since the snap, not counting pauses

    function newPlay() {
      elapsed = 0;
      edges[-1] = edges[1] = null;
      defenders.clear();
    }

    // The QB while he has the ball on a dropback, otherwise null.
    function passer() {
      const ball = inst(window.global[N.master_ball]);
      const qb = ball[N.state] === BALL_WITH_QB && ball[N.holder] > 0 ? inst(ball[N.holder]) : null;
      if (!qb || qb[N.position] !== POS_QB) { newPlay(); return null; }
      const now = performance.now();
      if (now - last > 1000) newPlay();
      elapsed += Math.min(now - last, 50);
      last = now;
      return qb;
    }

    // Field position from the offense's view: depth behind the line, width from the center.
    function field() {
      const game = inst(controllerId), dir = game[N.drivedir], x0 = game[N.x_scrim], y0 = game[N.y_scrim];
      return {
        depthOf: (p) => (x0 - p.x) * dir,
        point: (depth, width) => ({ x: x0 - dir * depth, y: clamp(y0 + width, 125, 475) }),
      };
    }

    function run(self, target, force) {
      self[N.jdir] = Math.atan2(self.y - target.y, target.x - self.x) * 180 / Math.PI;
      self[N.jforce] = force;
    }
    function slide(p, target, speed) {
      const dx = target.x - p.x, dy = target.y - p.y, d = Math.hypot(dx, dy);
      if (d < 0.01) return;
      const step = Math.min(speed, d) / d;
      p.x += dx * step;
      p.y += dy * step;
    }

    // Hits add up in tacklecount until the player is knocked down. Far below zero, he stays up.
    function brace(p, on) {
      if (on) p[N.tacklecount] = -100000;
      else if (p[N.tacklecount] < 0) p[N.tacklecount] = 0;
    }

    // Outside rushers run a wide arc and turn the corner at the QB's depth.
    function rush(self) {
      const side = self[N.position] === POS_LINE_RUSHER && EDGE_SIDE[self[N.inum]];
      const qb = passer();
      if (!qb) { if (side) brace(self, false); return; }
      defenders.add(self);
      if (!side) return;
      edges[side] = self;
      if (!CAN_MOVE.includes(self[N.anim])) return;
      const f = field(), depth = f.depthOf(self);
      if (depth < f.depthOf(qb) - CORNER) run(self, f.point(depth + 22, side * EDGE_RUSH_WIDTH), 1);
    }

    function block(self) {
      if (self[N.position] !== POS_BLOCKER) return;
      const slot = SLOTS[self[N.inum]], qb = passer();
      if (!slot) return;
      const holding = !!qb && elapsed < HOLD_TIME;
      brace(self, holding);
      if (!qb) return;
      const [role, side] = slot, outside = role === 'tackle' || role === 'tightEnd';
      const f = field(), spot = f.point(POCKET[role].depth, side * POCKET[role].width);
      self[N.my_route] = NO_ROUTE;                 // blocking tight ends have a short route that breaks their block

      if (self[N.anim] === ANIM_ENGAGED && self[N.tackling] > 0) {
        const rusher = inst(self[N.tackling]);
        if (!outside) {                            // inside: anchor. Give no ground, push back to the spot
          slide(self, spot, RIDE_SPEED);
          slide(rusher, spot, RIDE_SPEED / 2);
          return;
        }
        // Outside: stay on his inside shoulder and ride him upfield, past the QB.
        brace(rusher, holding);
        slide(self, f.point(RIDE.depth, side * RIDE.width), RIDE_SPEED);
        slide(rusher, { x: self.x, y: self.y + side * 9 }, RIDE_SPEED * 2);
        return;
      }
      if (!CAN_MOVE.includes(self[N.anim])) return;

      // A tackle's first job is the edge rusher on his side. Otherwise take the closest man who is up and unblocked,
      // near the line, and for the outside blockers on their own side.
      const free = (d) => d && !(d[N.tackling] > 0) && CAN_MOVE.includes(d[N.anim]);
      const gapTo = (d) => Math.hypot(d.x - self.x, d.y - self.y);
      const center = f.point(0, 0).y;
      let rusher = role === 'tackle' && free(edges[side]) ? edges[side] : null;
      if (!rusher || gapTo(rusher) > OUTSIDE_RANGE) {
        rusher = null;
        for (const d of defenders) {
          if (!free(d) || f.depthOf(d) < -25 || (outside && (d.y - center) * side < 8)) continue;
          if (!rusher || gapTo(d) < gapTo(rusher)) rusher = d;
        }
      }
      const gap = rusher ? gapTo(rusher) : Infinity;
      if (gap < (outside ? OUTSIDE_RANGE : INSIDE_RANGE)) {
        // Get between him and the QB. Chasing him directly lets him run past.
        const qx = qb.x - rusher.x, qy = qb.y - rusher.y, toQb = Math.hypot(qx, qy) || 1;
        const lead = Math.min(outside ? 14 : 5, gap * 0.6, toQb) / toQb;
        run(self, { x: rusher.x + qx * lead, y: rusher.y + qy * lead }, 1);
        return;
      }
      const distance = Math.hypot(spot.x - self.x, spot.y - self.y);
      run(self, spot, distance < 2 ? 0 : clamp(distance / 15, 0.2, 1));
    }

    let warned = false;
    function after(key, change) {
      const original = window[key];
      window[key] = function (self) {
        const result = original.apply(this, arguments);
        try { change(self); } catch (e) { if (!warned) { warned = true; console.warn('[pocket] error, normal behavior used', e); } }
        return result;
      };
    }
    after(aimKey, block);
    after(rushKey, rush);
    log('installed');
  }

  if (window.__pocketBlocking) return;
  window.__pocketBlocking = true;
  const started = Date.now();
  (function attempt() {
    const found = document.querySelector('canvas') ? discover() : 'canvas';
    if (typeof found === 'object') install(found);
    else if (Date.now() - started < 60000) setTimeout(attempt, 500);
    else if (found !== 'canvas') console.warn('[pocket] could not find:', found);
  })();
})();
