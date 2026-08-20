/* PolioFieldV2 — scroll-driven pixel-field, with the ORIGINAL PixelVirus body.
 *
 * Fork of polio-field.js. The field, camera, keyframes and cascade are
 * identical; what changes is the virus itself:
 *
 *   - the rim is a DITHERED density fringe, as in pixel-virus.js, not a clean
 *     analytic edge -- a radially-organised ordered dither (R2 low-discrepancy,
 *     indexed by ring and angular step) turns fringe cells on and off
 *   - inverse dither punches holes just inside the solid boundary
 *   - a dividing virus CLINGS to its parent: the pair is blended with a
 *     polynomial smooth-min whose blend width falls to zero across the split,
 *     so a neck forms, thins and snaps
 *
 * The dither is evaluated in VIRUS-LOCAL polar coordinates rather than screen
 * cells, so the texture rotates with the body instead of the body sliding
 * through a fixed pattern.
 *
 * Original PolioField docs follow.
 *
 * PolioField — scroll-driven pixel-field component.
 *
 * One pixel grid holds everything: the background, the viruses, and the dark
 * halo where they meet. Nothing is a sprite. Every cell asks "what am I?" and
 * the answer is evaluated as a field in world space, so zooming out does not
 * scale a bitmap -- it re-rasterises the same forms at a coarser pixel size,
 * which is what the ideation frames actually do.
 *
 * Rendering is into an ImageData buffer at grid resolution, then upscaled
 * nearest-neighbour. That keeps ~20k cells per frame comfortably inside a
 * frame budget no matter how big the viewport is.
 *
 * World units: a virus has outer radius 1.0.
 *
 * Stages, driven by one 0..1 scroll value:
 *   1  a single virus fills the screen
 *   2  eased zoom out; it bobs and drifts like a liquid drop
 *   3  it replicates, spreading outward, each daughter rotated up to +-24 deg
 *   4  zoom out again; the swarm overflows its enclosure
 *   5  one virus floats below the fold, camera following; the rest leave above
 *
 * Usage:
 *   const f = PolioField.create(canvas, {});
 *   f.setProgress(p);   // 0..1, or let it read window scroll via attachScroll()
 */
(function (global) {
  "use strict";

  const DEFAULTS = {
    cellSize: 10,            // TARGET pixel size in CSS px -- the chunkiness is what
                             //   should stay constant across viewports, not the column
                             //   count, or the look changes with the window
    cols: 0,                 // set > 0 to pin the column count and ignore cellSize
    gridGap: true,           // hairline gap between cells, as in the reference
    smoothing: 0.085,        // scroll easing; lower = looser, more liquid

    breathSeconds: 2.3,      // the virus breath, carried over from PixelVirus
    scaleMin: 0.92,
    scaleMax: 1.10,

    maxViruses: 200,         // ceiling only -- the real count is derived from the
                             //   viewport, see buildSwarm()
    fillMargin: 1.15,        // populate this much beyond the stage-3 viewport, so the
                             //   swarm fills it and spills before stage 4 pulls out
    zoomFill: 6.8,           // halfH at the end of stage 3 (the "full" frame)
    zoomOut: 11.36,          // halfH at the end of stage 4. Apparent virus size goes as
                             //   1/halfH, so this is 12.5/1.10 -- frame 4 reads 10% larger.
    cascadeRatio: 0.82,      // each division wave lasts this much of the previous one,
                             //   so the splitting visibly accelerates
    // The swarm sits on a jittered hex lattice, never a spiral: a spiral packs
    // unevenly and the bodies collide. Spacing must exceed twice the outer
    // radius at peak breath -- (1.0 + SPIKE_LEN) * scaleMax * 2 = 2.56 -- with
    // room for the jitter, since two neighbours can drift toward each other.
    spacing: 0,              // hex lattice pitch. 0 = derive the minimum that keeps the
                             //   bodies apart. Set a number to pin it; the derived minimum
                             //   is still enforced, so pinning can never cause overlap.
    jitter: 0.20,            // max per-axis displacement off the lattice
    fieldW: 0,               // 0 = derive from the viewport; set to override
    fieldH: 0,
    maxTilt: 24 * Math.PI / 180,

    // ---- the rim ----
    // The virus carries its OWN pixel grid, in world units, independent of the
    // screen grid. Rim radii snap to it, so the breath pushes the outline across
    // discrete steps and the edge pops between sizes the way pixel art does.
    // Without this the rim is a fixed sawtooth: at small scale screen-cell
    // quantisation hides that, but zoomed in it reads as a rigid gear.
    // It self-limits -- once the screen grid is coarser than bodyUnit (i.e.
    // zoomed out) screen quantisation dominates again and this does nothing.
    bodyUnit: 0.05,          // = 1/20 of the ring radius, the original PixelVirus cell
    rimWobble: 0.38,         // how much each spoke breathes in and out on its own
    rimRate: 0.42,           // spoke wobbles per second

    // ---- the clinging split ----
    stickiness: 0.55,        // neck thickness while a daughter clings, world units
    snapStart: 0.40,         // emergence at which the neck starts thinning
    snapEnd: 0.88,           // ...and at which it lets go

    speckSize: 4.0,          // size of the blue specks in the dark zone, in CELLS.
                             //   Noise frequency is 1/this -- at 0.09 (~11 cells) they
                             //   read as blobs rather than specks.
    speckAmount: 0.20,       // share of the dark zone they occupy
    speckDrift: 1.6,         // cells/sec the speck field wanders. Without this the
                             //   specks are pinned to screen cells and sit dead still
                             //   while everything around them moves.
    speckBlink: 0.55,        // rate at which specks fade out and new ones appear
    haloRadius: 1.95,        // dark zone around each virus, in world units
    haloJitter: 0.22,        // lumpiness of the halo edge

    bandWidth: 7.0,          // MEAN streak thickness, in cells
    widthVary: 0.62,         // 0 = every streak identical; 1 = widths range roughly
                             //   0.6x to 2.8x the mean
    seed: 1,                 // reshuffles which streak gets which width
    bandAngle: -32 * Math.PI / 180,
    undulate: 1.15,          // how fast the streaks writhe
    // Travel is applied as ONE screen-space translation of the sample point, so
    // these mean exactly what they say in cells/sec and are independent of each
    // other. Feeding drift through the rotation instead couples the two axes and
    // driftY stops doing anything you can predict.
    // Motion is NOT a rigid translation of the whole field. Each streak slides
    // along its OWN diagonal axis, and neighbouring streaks go opposite ways at
    // different speeds, so the diagonals shuttle up-right and down-left past one
    // another. On top of that the whole field sways along the diagonal, which
    // gives the up/down and left/right movement without anything marching off.
    flowSpeed: 7.0,          // per-streak slide along the diagonal; sign varies per streak
    swayAmp: 15.0,           // how far the field swings along the diagonal, in cells
    swayRate: 0.10,          // swings per second
    swayAcross: 0.45,        // sideways swing, as a fraction of swayAmp
    driftX: 0,               // net one-way travel. 0 = the field stays put and only
    driftY: 0,               //   the streaks move within it
    colorRate: 1.30,         // how fast a band reassigns its colour
    beat: 0.85,              // pulses/sec of the global energy throb
    beatDepth: 0.20,         // how hard the beat opens and closes the field
    sparkle: 0.010,          // share of cells that flare, re-rolled ~9x/sec
    inkiness: 0.52,          // share of the background that stays black

    colors: {
      black:       "#000000",
      navy:        "#292970",
      blue:        "#5d7ebc",
      lightblue:   "#85a0d1",
      pink:        "#d24c7b",
      yellow:      "#f3eb47",
      yellowMid:   "#e4e060",
      yellowLight: "#e8e46e",
      yellowDeep:  "#ddc058",
      cream:       "#eee6df",
      offwhite:    "#ece9d7",
      capsidLight: "#f0e6df",
      capsidMid:   "#f5ec00",
      capsidDark:  "#3a88fe",
      speck:       "#16163a",   // darker than navy, close to the ground
      capsidEdge:  "#74a7fe",
      accent:      "#e63b7a"
    }
  };

  // virus geometry, in world units (outer radius == 1)
  const RING_OUTER = 1.00, RING_INNER = 0.75, HEX_R = 0.425;
  const SPIKE_LEN = 0.16, SPIKE_COUNT = 26;

  // ---- helpers ---------------------------------------------------------
  function smootherstep(t) { t = t < 0 ? 0 : t > 1 ? 1 : t; return t * t * t * (t * (t * 6 - 15) + 10); }
  function clamp01(t) { return t < 0 ? 0 : t > 1 ? 1 : t; }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function invLerp(a, b, v) { return clamp01((v - a) / (b - a)); }

  // Math.imul, not *, is essential here: JS numbers are doubles, so multiplying
  // large integers with * silently overflows past 53-bit precision and throws
  // away the low bits the hash depends on. With * the output collapses into a
  // narrow band around 0.24 instead of spanning 0..1.
  function hash2i(x, y) {                      // integer lattice hash -> [0,1)
    let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  }
  function vnoise(x, y) {                      // value noise, bilinear + smootherstep
    const xi = Math.floor(x), yi = Math.floor(y);
    const xf = x - xi, yf = y - yi;
    const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    const a = hash2i(xi, yi), b = hash2i(xi + 1, yi);
    const c = hash2i(xi, yi + 1), d = hash2i(xi + 1, yi + 1);
    return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
  }
  // Any motion rate may be a plain number, or a [from, to] pair that
  // interpolates across the scroll. Safe only because the phases integrate --
  // a rate that changes every frame would otherwise tear the pattern apart.
  function rateAt(v, p) { return Array.isArray(v) ? v[0] + (v[1] - v[0]) * p : v; }

  // Parameters that may differ from frame to frame and are tweened across the
  // scroll. Structural ones (cellSize, spacing, maxViruses) are deliberately
  // absent: changing those reallocates buffers or rebuilds the swarm, which
  // cannot be interpolated mid-scroll.
  const ANIMATABLE = [
    "driftX", "driftY", "flowSpeed", "undulate", "colorRate", "beat",
    "inkiness", "beatDepth", "bandWidth", "widthVary", "bandAngle",
    "speckSize", "speckAmount", "speckDrift", "speckBlink",
    "swayAmp", "swayRate", "swayAcross",
    "haloRadius", "haloJitter", "sparkle"
  ];

  // Polynomial smooth-min: blends only where a and b are within k, so once k
  // reaches 0 the result is exactly min() and the two bodies are fully apart.
  // An inverse-square metaball field cannot do this -- it has infinite support,
  // so the pair never truly separates and the gap refills.
  function smin(a, b, k) {
    if (k <= 1e-4) return a < b ? a : b;
    let h = 0.5 + 0.5 * (b - a) / k;
    h = h < 0 ? 0 : h > 1 ? 1 : h;
    return b * (1 - h) + a * h - k * h * (1 - h);
  }

  function inHex(x, y, r) {
    x = Math.abs(x); y = Math.abs(y);
    return y <= r * 0.8660254 && x * 0.8660254 + y * 0.5 <= r * 0.8660254;
  }
  function packRGBA(hex) {                     // little-endian ABGR for Uint32 writes
    const h = hex.replace("#", "");
    const r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
    return (255 << 24) | (b << 16) | (g << 8) | r;
  }

  function create(canvas, userConfig) {
    const ctx = canvas.getContext("2d", { alpha: false });
    let cfg = Object.assign({}, DEFAULTS, userConfig || {});
    cfg.colors = Object.assign({}, DEFAULTS.colors, (userConfig || {}).colors || {});

    let cols = 0, rows = 0, cellPx = 0;
    let buf = null, buf32 = null, off = null, offCtx = null;
    let P = {};                                 // packed palette
    let raf = 0, running = false, visible = true;
    let target = 0, shown = 0, clock = 0, lastT = 0;
    // Motion is accumulated as PHASE, never computed as t * rate. With t * rate,
    // changing a rate rewrites all elapsed time at once -- the field jumps to a
    // new offset and then carries on, which makes the rates impossible to
    // animate between two values. Integrating the rate each frame means a rate
    // change alters only what happens next, so every one of these is tweenable.
    let phX = 0, phY = 0, warpT = 0, colorT = 0, beatT = 0;
    let flowPh = 0, swayPh = 0;      // per-streak slide, and the diagonal swing
    let spkX = 0, spkY = 0, spkT = 0;
    let rimPh = 0;
    let swayU = 0, swayV = 0;        // resolved once per frame, not per cell
    let keys = [];        // keyframes: [{p, values:{...}}], sorted by p
    let override = null;  // live edit: wins over keyframes while authoring

    const reduce = global.matchMedia
      ? global.matchMedia("(prefers-reduced-motion: reduce)")
      : { matches: false, addEventListener: function () {} };

    // What every animatable parameter is worth at scroll position p.
    // Order: live override > keyframe interpolation > config ([from,to] or scalar).
    function resolveParams(p) {
      const out = {};
      for (let i = 0; i < ANIMATABLE.length; i++) {
        const k = ANIMATABLE[i];
        if (override && override[k] !== undefined) { out[k] = override[k]; continue; }
        if (keys.length) {
          if (p <= keys[0].p) { out[k] = pick(keys[0], k); continue; }
          if (p >= keys[keys.length - 1].p) { out[k] = pick(keys[keys.length - 1], k); continue; }
          let j = 0;
          while (j < keys.length - 2 && keys[j + 1].p < p) j++;
          const a = keys[j], b = keys[j + 1];
          const tt = b.p === a.p ? 0 : (p - a.p) / (b.p - a.p);
          out[k] = lerp(pick(a, k), pick(b, k), smootherstep(tt));
          continue;
        }
        out[k] = rateAt(cfg[k], p);
      }
      return out;
    }
    function pick(kf, k) {
      return kf.values[k] !== undefined ? kf.values[k] : rateAt(cfg[k], kf.p);
    }

    function packPalette() {
      P = {};
      Object.keys(cfg.colors).forEach(function (k) { P[k] = packRGBA(cfg.colors[k]); });
    }

    function allocate() {
      const box = canvas.getBoundingClientRect();
      const w = Math.max(1, box.width), h = Math.max(1, box.height);
      cols = cfg.cols > 0 ? Math.round(cfg.cols)
                          : Math.round(w / Math.max(3, cfg.cellSize));
      cols = Math.max(40, Math.min(420, cols));
      cellPx = w / cols;
      rows = Math.max(24, Math.round(h / cellPx));

      canvas.width = Math.round(w);
      canvas.height = Math.round(h);

      off = document.createElement("canvas");
      off.width = cols; off.height = rows;
      offCtx = off.getContext("2d");
      buf = offCtx.createImageData(cols, rows);
      buf32 = new Uint32Array(buf.data.buffer);
      ctx.imageSmoothingEnabled = false;
      packPalette();
      buildSwarm();     // count is viewport-derived, so it must follow cols/rows
    }

    // ---- the swarm -------------------------------------------------------
    // Deterministic: same seed, same composition, every load.
    const swarm = [];
    // How many viruses fit the viewport, and where. The count is NOT a constant:
    // it comes from the visible world rect at the stage-3 zoom, so a wide screen
    // gets more and a narrow one fewer, and both fill without overlapping.
    //
    //   visible half-height = zoomFill,  half-width = zoomFill * aspect
    //   populate fillMargin beyond that, on a hex lattice of pitch `spacing`
    //   slots ~= area / (spacing^2 * sin60)
    //
    // `spacing` is what guarantees no overlap: it must clear two body radii at
    // peak breath plus the jitter and the bob. See packing().
    let genPlan = [], spacingUsed = 0;
    function buildSwarm() {
      swarm.length = 0;
      genPlan = [];

      const aspect = rows > 0 ? cols / rows : 16 / 9;
      const fH = cfg.fieldH > 0 ? cfg.fieldH : cfg.zoomFill * cfg.fillMargin;
      const fW = cfg.fieldW > 0 ? cfg.fieldW : cfg.zoomFill * aspect * cfg.fillMargin;

      // Spacing is whichever is larger: the configured pitch, or the pitch the
      // bodies actually need. Deriving it means the swarm can never overlap,
      // whatever else changes.
      const need = 2 * (RING_OUTER + SPIKE_LEN) * cfg.scaleMax;
      const BOB_ROOM = 0.35;            // worst-case approach of a bobbing pair
      const sp = Math.max(need + 2 * cfg.jitter + BOB_ROOM, cfg.spacing || 0);
      const rowH = sp * 0.8660254;
      const slots = [];
      const nR = Math.ceil(fH / rowH), nC = Math.ceil(fW / sp) + 1;
      for (let r = -nR; r <= nR; r++) {
        for (let cc = -nC; cc <= nC; cc++) {
          const lx = cc * sp + ((r & 1) ? sp * 0.5 : 0);
          const ly = r * rowH;
          if (Math.abs(lx) > fW || Math.abs(ly) > fH) continue;
          const j1 = hash2i(cc + 100, r + 200), j2 = hash2i(cc + 300, r + 400);
          slots.push({
            x: lx + (j1 - 0.5) * 2 * cfg.jitter,
            y: ly + (j2 - 0.5) * 2 * cfg.jitter,
            d: Math.hypot(lx, ly)
          });
        }
      }
      spacingUsed = sp;
      slots.sort(function (a, b) { return a.d - b.d; });

      const n = Math.min(Math.max(1, Math.round(cfg.maxViruses)), slots.length);

      // Generation by doubling: 1, then 2, then 4, then 8... so index i belongs
      // to generation floor(log2(i)) + 1. That is what makes it read as a virus
      // dividing, dividing again, and again -- rather than everything streaming
      // out of one point at once.
      let maxGen = 0;
      for (let i = 0; i < n; i++) {
        const g = i === 0 ? 0 : Math.floor(Math.log2(i)) + 1;
        if (g > maxGen) maxGen = g;
        const h1 = hash2i(i + 1, 17), h2 = hash2i(i + 1, 41), h3 = hash2i(i + 1, 73);
        const h4 = hash2i(i + 1, 101), h5 = hash2i(i + 1, 131);
        swarm.push({
          hx: i === 0 ? 0 : slots[i].x,
          hy: i === 0 ? 0 : slots[i].y,
          gen: g,
          parent: 0,
          tilt: (h3 * 2 - 1) * cfg.maxTilt,
          // The lone drop in stage 2 may wander freely; the ones packed into the
          // swarm must not, or they drift into each other. Static spacing alone
          // is not enough -- the gap has to survive the bob.
          bobA: i === 0 ? 0.16 : 0.05 + h4 * 0.06,
          bobF: 0.45 + h5 * 0.55,
          bobP: h1 * 6.283,
          driftP: h2 * 6.283
        });
      }

      // Each daughter comes out of the NEAREST virus one generation older, so a
      // split looks local rather than teleported across the field.
      for (let i = 1; i < swarm.length; i++) {
        let best = 0, bd = Infinity;
        for (let j = 0; j < i; j++) {
          if (swarm[j].gen !== swarm[i].gen - 1) continue;
          const d = Math.hypot(swarm[i].hx - swarm[j].hx, swarm[i].hy - swarm[j].hy);
          if (d < bd) { bd = d; best = j; }
        }
        swarm[i].parent = best;
      }

      // Wave schedule: successive divisions get shorter, so it accelerates.
      let wsum = 0, w = 1;
      const ws = [];
      for (let g = 1; g <= maxGen; g++) { ws.push(w); wsum += w; w *= cfg.cascadeRatio; }
      let acc = 0;
      genPlan[0] = { start: 0, dur: 0.0001 };
      for (let g = 1; g <= maxGen; g++) {
        const dur = ws[g - 1] / wsum;
        genPlan[g] = { start: acc, dur: dur };
        acc += dur;
      }
    }

    // ---- camera ----------------------------------------------------------
    // halfH is half the viewport height in world units: bigger == further out.
    function camera(p, t) {
      let halfH, cx = 0, cy = 0;
      if (p < 0.16) {                                  // 1: fills the screen
        halfH = lerp(0.62, 0.95, smootherstep(invLerp(0, 0.16, p)));
      } else if (p < 0.36) {                           // 2: eased pull-back
        // Deliberately shallow. Pulling back too far here spends the zoom range
        // early and leaves nowhere to go once the field is full of viruses.
        halfH = lerp(0.95, 2.6, smootherstep(invLerp(0.16, 0.36, p)));
      } else if (p < 0.62) {                           // 3: replication
        halfH = lerp(2.6, cfg.zoomFill, smootherstep(invLerp(0.36, 0.62, p)));
      } else if (p < 0.82) {                           // 4: the enclosure
        halfH = lerp(cfg.zoomFill, cfg.zoomOut, smootherstep(invLerp(0.62, 0.82, p)));
      } else {                                         // 5: follow the one
        const k = smootherstep(invLerp(0.82, 1, p));
        halfH = lerp(cfg.zoomOut, 5.0, k);
        const hero = heroPos(p, t);
        cx = hero.x * k;
        cy = hero.y * k;
      }
      // stage 2 lets the lone drop wander a little; the camera stays put
      return { halfH: halfH, cx: cx, cy: cy };
    }

    function heroPos(p, t) {
      const s5 = smootherstep(invLerp(0.82, 1, p));
      const v = swarm[0];
      return {
        x: Math.sin(t * 0.21 + v.driftP) * 0.5,
        y: Math.sin(t * v.bobF + v.bobP) * v.bobA + s5 * 9.0   // sinks below the fold
      };
    }

    // Where virus i sits, in world units, at scroll p and time t.
    function virusAt(i, p, t) {
      const v = swarm[i];
      const s5 = smootherstep(invLerp(0.82, 1, p));
      if (i === 0) {
        const h = heroPos(p, t);
        return { x: h.x, y: h.y, tilt: v.tilt * 0.35, alive: 1 };
      }
      // Stage 3, as a cascade: this virus is born out of its PARENT's position
      // during its generation's wave, then travels to its own home. Successive
      // waves are shorter, so the field appears to divide faster and faster.
      const q = invLerp(0.34, 0.64, p);
      const plan = genPlan[v.gen] || { start: 0, dur: 1 };
      const emerge = smootherstep(invLerp(plan.start, plan.start + plan.dur, q));
      if (emerge <= 0) return { x: 0, y: 0, tilt: v.tilt, alive: 0 };

      const par = swarm[v.parent];
      const ox = par ? par.hx : 0, oy = par ? par.hy : 0;
      const bob = Math.sin(t * v.bobF + v.bobP) * v.bobA;
      const sway = Math.cos(t * v.bobF * 0.7 + v.driftP) * v.bobA * 0.8;
      return {
        x: lerp(ox, v.hx, emerge) + sway,
        y: lerp(oy, v.hy, emerge) + bob - s5 * 26.0,   // stage 5: they leave upward
        tilt: v.tilt * emerge,
        alive: emerge,
        emerge: emerge,
        parent: v.parent
      };
    }

    // ---- the virus, as a field ------------------------------------------
    // The original PixelVirus body, evaluated analytically so it re-rasterises
    // at any zoom. `rho` is the (possibly smooth-min blended) radius in virus
    // units; `lx, ly` are this body's own local coords, used for the capsid,
    // which belongs to one centre and is never blended.
    // The clean analytic body (v1's), but driven by `rho` -- the smooth-min
    // blended radius -- so it still clings and splits. Crisp ring, no dither.
    // Snap a virus-space radius to the body's own grid, measured in WORLD space
    // so that breathing (which changes s) walks the value across the steps.
    function snapW(v, s, unit) {
      return unit > 1e-5 ? Math.round(v * s / unit) * unit / s : v;
    }

    function virusSample(lx, ly, s, rho) {
      const hx = lx / s, hy = ly / s;

      // capsid: belongs to one centre, never blended
      if (inHex(hx, hy, HEX_R)) {
        const off = Math.sin(hy * 14.0) * 0.055;
        if (Math.abs(hx - off) < 0.035) return P.accent;
        if (!inHex(hx, hy, HEX_R - 0.05)) return P.capsidEdge;
        if (hy < -0.05) return P.capsidLight;
        if (hy > 0.10) return P.capsidDark;
        return P.capsidMid;
      }

      const r = rho;
      const unit = cfg.bodyUnit;
      if (r > RING_OUTER + SPIKE_LEN * 1.25 * (1 + cfg.rimWobble) + unit + 0.02) return 0;

      // both rim edges live on the body's grid, so the ring itself steps as it breathes
      const ringO = snapW(RING_OUTER, s, unit);
      const ringI = snapW(RING_INNER, s, unit);

      const a = Math.atan2(ly, lx);
      if (r > ringO) {
        const slot = (a + Math.PI) / (2 * Math.PI) * SPIKE_COUNT;
        const spoke = Math.floor(slot), frac = slot - spoke;
        // Each spoke breathes on its own phase, so they cross their steps at
        // different moments. In unison they would all click over together and
        // the rim would still read as a machine.
        let len = SPIKE_LEN * (0.35 + 0.9 * hash2i(spoke, 7));
        len *= 1 + cfg.rimWobble *
               Math.sin(rimPh * 6.283185 + spoke * 2.3999 + hash2i(spoke, 31) * 6.283185);
        const tip = snapW(RING_OUTER + len, s, unit);
        if (r > tip) return 0;
        const out = (r - ringO) / Math.max(1e-4, tip - ringO);
        const wide = (0.30 + 0.38 * hash2i(spoke, 23)) * (1 - out * 0.62);
        if (Math.abs(frac - 0.5) > wide * 0.5) return 0;
        return hash2i(spoke, 11) > 0.45 ? P.yellow : P.yellowDeep;
      }
      if (r < ringI) return 0;

      const frac = (r - ringI) / Math.max(1e-4, ringO - ringI);
      if (frac < 0.14 || frac > 0.86) return P.yellowDeep;
      return frac > 0.45 ? P.yellow : P.yellowLight;
    }

    // ---- background ------------------------------------------------------
    // Diagonal lenticular streaks that undulate. Computed in cell space, not
    // world space: in the reference the streak scale stays put while the virus
    // changes size enormously, so the field cannot be tied to the zoom.
    const BG_CHOICES = ["navy", "yellow", "pink", "offwhite", "lightblue", "blue", "cream"];
    function bgSample(gx, gy, t, panx, pany, A) {
      const ca = Math.cos(A.bandAngle), sa = Math.sin(A.bandAngle);
      // One translation, applied before the rotation. Sampling behind the
      // accumulated phase makes the pattern travel forward.
      const x = gx + panx - phX;
      const y = gy + pany - phY;
      const u = x * ca - y * sa;
      let v = x * sa + y * ca + swayV;     // the whole field swings sideways

      // three octaves, the last one fast and small: that is what makes it flicker
      // like flame rather than roll like water
      // Amplitudes stay under bandWidth on purpose. Warp bigger than a band
      // shuffles neighbouring bands into each other and the streaks dissolve
      // into blobs -- the speed has to come from the time term, not the size.
      v += 4.6 * (vnoise(u * 0.021, warpT) - 0.5)
         + 2.0 * (vnoise(u * 0.055 + 31.7, warpT * 2.3) - 0.5)
         + 0.8 * (vnoise(u * 0.130 + 77.3, warpT * 4.1) - 0.5);

      // Variable streak widths. Uniform division gives every streak the same
      // thickness; instead the band coordinate is pushed through a MONOTONIC
      // warp before dividing. Uniform slices of the warped coordinate map back
      // to unequal slices of v, so widths vary while bands stay ordered and
      // never cross. Monotonicity needs the summed amplitudes under 1, or the
      // warp folds back on itself and streaks tear.
      // hard clamp: above 1 the summed amplitudes exceed the derivative and the
      // warp folds back on itself -- bands would cross and the streaks tear
      const wv = A.widthVary < 0 ? 0 : A.widthVary > 1 ? 1 : A.widthVary;
      const sd = cfg.seed * 12.9898;
      const vw = v
        + (wv * 0.34 / 0.023) * Math.sin(v * 0.023 + sd)
        + (wv * 0.30 / 0.075) * Math.sin(v * 0.075 + sd * 1.7);
      const band = Math.floor(vw / A.bandWidth);

      // Each streak slides along its own length, and the direction is seeded per
      // streak, so neighbours travel opposite ways and shuttle past each other.
      // One accumulator drives them all, so the speed stays tweenable.
      const u2 = u + swayU + flowPh * (hash2i(band, 91) * 2 - 1);

      // a global throb, phase-shifted per band, so the field opens and closes
      // across itself like a level meter instead of pulsing all at once
      const beat = Math.sin(beatT * 6.283185 + band * 0.55) * 0.5;
      const ink = A.inkiness - beat * A.beatDepth;

      // segments live a little rather than strobing, so streaks read as material
      const presence = vnoise(u2 * 0.014 + band * 5.7, warpT * 0.7 + band * 0.3);
      if (presence < ink) return P.black;

      // grain at the streak edges keeps it from looking like vector artwork
      const edge = Math.abs((vw / A.bandWidth) - band - 0.5) * 2;
      if (edge > 0.82 && hash2i(gx, gy) > 0.45) return P.black;

      // occasional cells flare, re-rolled ~9x a second: the sensor twitch
      if (A.sparkle > 0 && hash2i(gx * 7 + (t * 9 | 0), gy * 3) > 1 - A.sparkle) return P.cream;

      // colour is not fixed per band -- it is re-chosen continuously, so bands
      // shift hue as they travel
      const ci = vnoise(band * 7.3, colorT + band * 0.11);
      return P[BG_CHOICES[Math.min(BG_CHOICES.length - 1, (ci * BG_CHOICES.length) | 0)]];
    }

    // ---- one frame -------------------------------------------------------
    function render(p, t, A) {
      A = A || resolveParams(p);
      const cam = camera(p, t);
      const halfH = cam.halfH;
      const worldPerCell = (2 * halfH) / rows;
      const originX = cam.cx - (cols * 0.5) * worldPerCell;
      const originY = cam.cy - (rows * 0.5) * worldPerCell;

      // breath, shared with the PixelVirus component
      const phase = (t / cfg.breathSeconds) % 1;
      const breath = 0.5 - 0.5 * Math.cos(phase * 6.283185);
      const s = lerp(cfg.scaleMin, cfg.scaleMax, breath);

      // --- pass A: background over the whole field
      const panx = cam.cx * 2.5, pany = cam.cy * 2.5;   // gentle parallax
      let i = 0;
      for (let gy = 0; gy < rows; gy++) {
        for (let gx = 0; gx < cols; gx++) buf32[i++] = bgSample(gx, gy, t, panx, pany, A);
      }

      // gather the live viruses once
      const live = [];
      for (let k = 0; k < swarm.length; k++) {
        const v = virusAt(k, p, t);
        if (v.alive <= 0) continue;
        v.sx = (v.x - originX) / worldPerCell;          // centre, in cells
        v.sy = (v.y - originY) / worldPerCell;
        // A daughter mid-emergence still clings to its parent: blend the pair
        // with a smooth-min whose width falls to zero across the split, so the
        // neck forms, thins and snaps rather than stretching forever.
        v.k = 0;
        if (v.emerge !== undefined && v.emerge < 1 && v.parent !== undefined) {
          const span = Math.max(1e-3, cfg.snapEnd - cfg.snapStart);
          const decay = 1 - smootherstep((v.emerge - cfg.snapStart) / span);
          if (decay > 0.002) {
            const par = virusAt(v.parent, p, t);
            v.px = (par.x - originX) / worldPerCell;
            v.py = (par.y - originY) / worldPerCell;
            v.k = cfg.stickiness * decay * s;
          }
        }
        v.rad = (RING_OUTER + SPIKE_LEN * 1.25 * (1 + cfg.rimWobble) + cfg.bodyUnit)
                * s / worldPerCell;
        v.halo = A.haloRadius * s / worldPerCell;
        if (v.sx + v.halo < 0 || v.sx - v.halo > cols) continue;
        if (v.sy + v.halo < 0 || v.sy - v.halo > rows) continue;
        live.push(v);
      }

      const speckF = 1 / Math.max(1.2, A.speckSize);
      const speckT = 1 - Math.max(0, Math.min(0.6, A.speckAmount));

      // --- pass B: the dark halo. Stamped per virus rather than searched per
      // cell, so cost scales with what is on screen, not viruses x cells.
      // Where halos overlap they merge, and that union IS the enclosure.
      for (let k = 0; k < live.length; k++) {
        const v = live[k];
        const x0 = Math.max(0, Math.floor(v.sx - v.halo)), x1 = Math.min(cols - 1, Math.ceil(v.sx + v.halo));
        const y0 = Math.max(0, Math.floor(v.sy - v.halo)), y1 = Math.min(rows - 1, Math.ceil(v.sy + v.halo));
        for (let gy = y0; gy <= y1; gy++) {
          const dy = gy - v.sy;
          for (let gx = x0; gx <= x1; gx++) {
            const dx = gx - v.sx;
            const d = Math.hypot(dx, dy);
            // jitter the edge so the dark zone is lumpy, never a clean circle
            const lim = v.halo * (1 - A.haloJitter * 0.5 + A.haloJitter * hash2i(gx * 3 + 1, gy * 5 + 2));
            if (d > lim) continue;
            // Two noise fields: one DRIFTS, so the specks wander instead of
            // sitting pinned to screen cells, and a second slower one pushes
            // each speck across the threshold over time, so they fade out and
            // others appear. Drift alone would slide a fixed constellation.
            const sn = vnoise(gx * speckF + spkX, gy * speckF + spkY);
            const fl = vnoise(gx * speckF * 0.55 + 91.7, gy * speckF * 0.55 + spkT);
            buf32[gy * cols + gx] =
              (sn + (fl - 0.5) * 0.5) > speckT ? P.speck : P.black;
          }
        }
      }

      // --- pass C: the bodies, after every halo, so no halo eats a neighbour
      for (let k = 0; k < live.length; k++) {
        const v = live[k];
        // the box must reach the partner, or the neck is clipped away
        let bx0 = v.sx - v.rad, bx1 = v.sx + v.rad;
        let by0 = v.sy - v.rad, by1 = v.sy + v.rad;
        if (v.k > 0) {
          bx0 = Math.min(bx0, v.px - v.rad); bx1 = Math.max(bx1, v.px + v.rad);
          by0 = Math.min(by0, v.py - v.rad); by1 = Math.max(by1, v.py + v.rad);
        }
        const x0 = Math.max(0, Math.floor(bx0)), x1 = Math.min(cols - 1, Math.ceil(bx1));
        const y0 = Math.max(0, Math.floor(by0)), y1 = Math.min(rows - 1, Math.ceil(by1));
        const ct = Math.cos(-v.tilt), st = Math.sin(-v.tilt);
        for (let gy = y0; gy <= y1; gy++) {
          const dy = (gy - v.sy) * worldPerCell;
          for (let gx = x0; gx <= x1; gx++) {
            const dx = (gx - v.sx) * worldPerCell;
            let rho = Math.hypot(dx, dy);
            if (v.k > 0) {
              const px = (gx - v.px) * worldPerCell, py = (gy - v.py) * worldPerCell;
              rho = smin(rho, Math.hypot(px, py), v.k);
            }
            const lx = dx * ct - dy * st, ly = dx * st + dy * ct;
            const c = virusSample(lx, ly, s, rho / s);
            if (c) buf32[gy * cols + gx] = c;
          }
        }
      }

      offCtx.putImageData(buf, 0, 0);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(off, 0, 0, canvas.width, canvas.height);

      if (cfg.gridGap && cellPx >= 4) drawGrid();
    }

    function drawGrid() {
      const w = canvas.width, h = canvas.height;
      ctx.save();
      ctx.globalAlpha = 0.16;
      ctx.fillStyle = "#000";
      for (let gx = 1; gx < cols; gx++) ctx.fillRect(Math.round(gx * cellPx), 0, 1, h);
      const ch = h / rows;
      for (let gy = 1; gy < rows; gy++) ctx.fillRect(0, Math.round(gy * ch), w, 1);
      ctx.restore();
    }

    function tick(now) {
      const dt = lastT ? Math.min(0.05, (now - lastT) / 1000) : 0.016;
      lastT = now;
      clock += dt;
      const pp = clamp01(shown);
      const A = resolveParams(pp);
      const ca = Math.cos(A.bandAngle), sa = Math.sin(A.bandAngle);
      phX    += (A.driftX + A.flowSpeed * ca) * dt;        // streak axis is (ca, -sa)
      phY    += (A.driftY - A.flowSpeed * sa) * dt;
      warpT  += A.undulate  * dt;
      colorT += A.colorRate * dt;
      beatT  += A.beat      * dt;
      spkX   += A.speckDrift * dt;          // the speck field wanders...
      spkY   += A.speckDrift * 0.6 * dt;
      spkT   += A.speckBlink * dt;          // ...and turns over as it goes
      rimPh  += cfg.rimRate  * dt;
      flowPh += A.flowSpeed * dt;
      swayPh += A.swayRate  * dt;
      // constant across the frame, so it costs nothing per cell
      swayU = A.swayAmp * Math.sin(swayPh * 6.283185);
      swayV = A.swayAmp * A.swayAcross * Math.sin(swayPh * 6.283185 * 0.73 + 1.1);
      // smooth scroll: chase the real scroll position instead of snapping to it
      shown += (target - shown) * (1 - Math.pow(1 - cfg.smoothing, dt * 60));
      render(pp, clock, A);
      raf = requestAnimationFrame(tick);
    }

    function start() { if (running || !visible) return; running = true; lastT = 0; raf = requestAnimationFrame(tick); }
    function stop() { running = false; if (raf) cancelAnimationFrame(raf); raf = 0; }

    let io = null;
    if (global.IntersectionObserver) {
      io = new IntersectionObserver(function (e) {
        visible = e[0].isIntersecting;
        if (visible) start(); else stop();
      }, { threshold: 0.01 });
      io.observe(canvas);
    }

    let scrollHost = null, onScroll = null;
    const onResize = function () { allocate(); render(clamp01(shown), clock); };
    global.addEventListener("resize", onResize);

    allocate();       // allocate() builds the swarm, once cols/rows are known
    render(0, 0);

    return {
      play: start,
      pause: stop,
      setProgress: function (p) { target = clamp01(p); },
      jumpTo: function (p) { target = shown = clamp01(p); render(shown, clock); },
      attachScroll: function (el) {
        scrollHost = el || null;
        onScroll = function () {
          const box = (scrollHost || canvas.parentElement).getBoundingClientRect();
          const span = Math.max(1, box.height - global.innerHeight);
          target = clamp01(-box.top / span);
        };
        global.addEventListener("scroll", onScroll, { passive: true });
        onScroll();
        return onScroll;
      },
      setConfig: function (patch) {
        const re = (patch.cols !== undefined && patch.cols !== cfg.cols)
                || (patch.cellSize !== undefined && patch.cellSize !== cfg.cellSize);
        const rs = (patch.maxViruses !== undefined && patch.maxViruses !== cfg.maxViruses)
                || (patch.spacing !== undefined) || (patch.jitter !== undefined)
                || (patch.fieldW !== undefined) || (patch.fieldH !== undefined)
                || (patch.maxTilt !== undefined);
        if (patch.colors) { cfg.colors = Object.assign({}, cfg.colors, patch.colors); delete patch.colors; }
        Object.assign(cfg, patch);
        if (re) allocate();               // allocate() rebuilds the swarm itself
        else { if (rs) buildSwarm(); packPalette(); }
        if (!running) render(clamp01(shown), clock);
      },
      getConfig: function () { return JSON.parse(JSON.stringify(cfg)); },
      stats: function () {
        return { cols: cols, rows: rows, cells: cols * rows, cellPx: +cellPx.toFixed(2),
                 viruses: swarm.length, generations: genPlan.length - 1,
                 spacing: +spacingUsed.toFixed(2),
                 aspect: +(rows ? cols / rows : 0).toFixed(2) };
      },

      // Net travel of the background, cells/sec, +x right and +y down.
      // ---- keyframes ----------------------------------------------------
      // setKeyframe(p, values) stores the animatable values for one frame.
      // Scrolling then tweens between frames. Values omitted fall back to config.
      setKeyframe: function (p, values) {
        const q = clamp01(p);
        const clean = {};
        ANIMATABLE.forEach(function (k) {
          if (values && values[k] !== undefined) clean[k] = values[k];
        });
        const at = keys.findIndex(function (kf) { return Math.abs(kf.p - q) < 1e-4; });
        if (at >= 0) keys[at] = { p: q, values: clean };
        else keys.push({ p: q, values: clean });
        keys.sort(function (a, b) { return a.p - b.p; });
        if (!running) render(clamp01(shown), clock);
        return keys.length;
      },
      getKeyframes: function () { return JSON.parse(JSON.stringify(keys)); },
      setKeyframes: function (list) {
        keys = (list || []).map(function (kf) { return { p: clamp01(kf.p), values: kf.values || {} }; });
        keys.sort(function (a, b) { return a.p - b.p; });
        if (!running) render(clamp01(shown), clock);
      },
      clearKeyframes: function () { keys = []; if (!running) render(clamp01(shown), clock); },

      // Live edit: these values win over the keyframes until cleared, so the
      // panel can show an uncommitted change before it is written to a frame.
      setOverride: function (values) {
        override = values ? Object.assign({}, values) : null;
        if (!running) render(clamp01(shown), clock);
      },

      // The animatable values in force at p -- what a frame would capture.
      paramsAt: function (p) { return resolveParams(clamp01(p)); },
      animatable: function () { return ANIMATABLE.slice(); },

      // How many viruses are alive at scroll p, and from which generation.
      // Across stage 3 the total should roughly double, wave by wave.
      census: function (pr) {
        const byGen = {};
        let alive = 0;
        for (let i = 0; i < swarm.length; i++) {
          const v = virusAt(i, clamp01(pr), clock);
          if (v.alive > 0.5) { alive++; byGen[swarm[i].gen] = (byGen[swarm[i].gen] || 0) + 1; }
        }
        return { p: +pr.toFixed(3), alive: alive, byGen: byGen };
      },

      // Net travel right now, in cells/sec. +x right, +y down.
      travel: function () {
        const pp = clamp01(shown), A = resolveParams(pp);
        const ca = Math.cos(A.bandAngle), sa = Math.sin(A.bandAngle);
        return { x: +(A.driftX + A.flowSpeed * ca).toFixed(2),
                 y: +(A.driftY - A.flowSpeed * sa).toFixed(2),
                 atProgress: +pp.toFixed(3),
                 phase: { x: +phX.toFixed(1), y: +phY.toFixed(1) } };
      },

      // Smallest centre-to-centre distance in the swarm, against the diameter
      // two bodies need at peak breath. gap < 0 means bodies overlap.
      packing: function () {
        let min = Infinity, worstPair = null;
        for (let i = 0; i < swarm.length; i++) {
          for (let j = i + 1; j < swarm.length; j++) {
            const d = Math.hypot(swarm[i].hx - swarm[j].hx, swarm[i].hy - swarm[j].hy);
            // bob and sway can carry each of the pair toward the other
            const drift = swarm[i].bobA * 1.28 + swarm[j].bobA * 1.28;
            const eff = d - drift;
            if (eff < min) { min = eff; worstPair = [i, j]; }
          }
        }
        const need = 2 * (RING_OUTER + SPIKE_LEN) * cfg.scaleMax;
        return { minDistWithDrift: +min.toFixed(3), need: +need.toFixed(3),
                 gap: +(min - need).toFixed(3), pair: worstPair, count: swarm.length };
      },
      destroy: function () {
        stop();
        global.removeEventListener("resize", onResize);
        if (onScroll) global.removeEventListener("scroll", onScroll);
        if (io) io.disconnect();
      }
    };
  }

  global.PolioFieldV2 = { create: create, DEFAULTS: DEFAULTS };
})(window);
