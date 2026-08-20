/* PixelVirus — embeddable pixel-art virus component.
 *
 * Two modes:
 *   "breathe"    the organism scales as one body, ~20% radius swing
 *   "replicate"  it splits into two, with a fluid neck that thins and pinches
 *
 * The form is re-rasterised onto the pixel grid at every frame rather than
 * having its pixels translated, which is what keeps it crisp instead of fraying.
 *
 * Shape comes from a smooth-minimum blend of distances:
 *   rho(p) = smin( |p-c_0|, |p-c_1|, k ).
 * With one centre that is exactly distance-from-centre, so the ring is the
 * ordinary donut. With two, rho is a merged "fluid distance": the contour
 * bulges between the centres, necks as they part, and snaps.
 *
 * The blend is a POLYNOMIAL smooth-min, not an inverse-square metaball field,
 * and that matters: metaballs have infinite support, so two blobs never fully
 * separate -- their fields keep summing and the gap fills back in. The
 * polynomial blends only where the two distances are within k of each other,
 * so once k falls away the result is exactly min() and the daughters are
 * cleanly apart. k is driven down across the split, which is what makes the
 * neck thin and snap rather than stretch forever.
 *
 * Usage:
 *   const v = PixelVirus.create(canvas, { mode: "breathe" });
 *   v.play(); v.pause(); v.replay(); v.setConfig({ periodSeconds: 3 });
 *
 * Auto-pauses when scrolled off-screen and honours prefers-reduced-motion.
 */
(function (global) {
  "use strict";

  const DEFAULTS = {
    mode: "breathe",              // "breathe" | "replicate"
    gridN: 58,                    // cells across; the whole look is on this grid
    periodSeconds: 2.3,           // one full expand + contract

    scaleMin: 0.92,               // contracted
    scaleMax: 1.10,               // expanded

    ringInner: 15.0,              // geometry, in cells at scale 1
    ringOuter: 20.0,
    hexR: 8.5,
    spikes: 26,
    spikeLen: 3,

    stickiness: 5.0,              // neck thickness while the daughters cling (cells)
    snapStart: 0.45,              // split progress at which the neck starts thinning
    snapEnd: 0.86,                // ...and at which it has fully let go
    separation: 29,               // how far the two daughters end up apart (cells).
                                  //   For a clean pinch this must exceed
                                  //   2 * ringOuter * daughterScale; and
                                  //   separation/2 + ringOuter*daughterScale + spikeLen
                                  //   must stay inside gridN/2 or the daughters clip.
    daughterScale: 0.45,          // each daughter is smaller: material is conserved
    splitSeconds: 3.2,
    splitAngle: 0,                // radians; 0 = split left/right
    loop: false,                  // replicate: ping-pong (split, coalesce, repeat).
                                  //   Off by default -- once divided they stay divided.
    enforceClearance: true,       // never let the daughters end up close enough to touch,
                                  //   even at peak breath. See clearanceFor() below.

    feather: 2.20,                // fringe falloff width (cells)
    densityBias: 0.62,            // density at the outermost cell
    floor: 0.10,
    coreHoles: 0.05,              // inverse dither just inside the solid edge

    colors: {
      bg:          "#000000",
      ringLight:   "#e8e45c",
      ringMain:    "#e4e04b",
      ringDeep:    "#e3be48",
      capsidLight: "#f0e6df",
      capsidMid:   "#f5ec00",
      capsidDark:  "#3a88fe",
      capsidEdge:  "#74a7fe",
      accent:      "#e63b7a"
    }
  };

  const SQ2 = 1.41421356;
  function hash2(x, y) { const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return n - Math.floor(n); }
  function smootherstep(t) { t = t < 0 ? 0 : t > 1 ? 1 : t; return t * t * t * (t * (t * 6 - 15) + 10); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function inHex(x, y, r) { x = Math.abs(x); y = Math.abs(y); return y <= r * 0.8660254 && x * 0.8660254 + y * 0.5 <= r * 0.8660254; }

  function create(canvas, userConfig) {
    const ctx = canvas.getContext("2d");
    let cfg = Object.assign({}, DEFAULTS, userConfig || {});
    cfg.colors = Object.assign({}, DEFAULTS.colors, (userConfig || {}).colors || {});

    let size = 0, cell = 0, gridN = 0, c = 0;
    let occ = null, col = null, dep = null, thr = null, thr2 = null;
    let raf = 0, running = false, visible = true;
    let clock = 0, last = 0;          // clock advances only while running
    let splitClock = 0, splitDir = 1; // replicate timeline

    const reduce = global.matchMedia
      ? global.matchMedia("(prefers-reduced-motion: reduce)")
      : { matches: false, addEventListener: function () {} };

    // ---- per-cell dither thresholds -------------------------------------
    // A property of the CELL, not of the shape, so they do not change as the
    // form resizes -- that is what stops the fringe from boiling.
    function buildThresholds() {
      const N = gridN;
      thr = new Float32Array(N * N);
      thr2 = new Float32Array(N * N);
      const R2A = 0.7548776662, R2B = 0.5698402910;
      for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
        const dx = x - c, dy = y - c;
        const dist = Math.hypot(dx, dy), ang = Math.atan2(dy, dx);
        const ri = Math.round(dist);
        const steps = Math.max(6, Math.round(dist * 6.2831853));
        const ai = Math.round(((ang + Math.PI) / (2 * Math.PI)) * steps);
        thr[y * N + x] = (ri * R2A + ai * R2B + hash2(x * 1.7, y * 2.3) * 0.10) % 1;
        thr2[y * N + x] = hash2(x * 5.1, y * 4.7);
      }
    }

    function allocate() {
      gridN = Math.max(24, Math.round(cfg.gridN));
      c = (gridN - 1) / 2;
      const N = gridN;
      occ = new Uint8Array(N * N);
      col = new Array(N * N);
      dep = new Float32Array(N * N);
      buildThresholds();
    }

    function resize() {
      const dpr = Math.max(1, Math.min(2, global.devicePixelRatio || 1));
      const box = canvas.getBoundingClientRect();
      size = Math.max(1, Math.min(box.width, box.height));
      canvas.width = Math.round(size * dpr);
      canvas.height = Math.round(size * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      cell = size / gridN;
    }

    // How far apart the daughters must finish so that nothing bridges them --
    // measured at PEAK breath, including the spikes and a cell of fringe, since
    // that is the worst case across the cycle. Also clamped so they cannot be
    // pushed so far that they clip the edge of the grid.
    function clearanceFor() {
      const reach = cfg.ringOuter * cfg.daughterScale * cfg.scaleMax + cfg.spikeLen;
      return { need: 2 * (reach + 1), max: 2 * (gridN / 2 - reach - 0.5) };
    }
    function restSeparation() {
      if (!cfg.enforceClearance) return cfg.separation;
      const c2 = clearanceFor();
      return Math.min(Math.max(cfg.separation, c2.need), Math.max(0, c2.max));
    }

    // ---- the fluid distance ---------------------------------------------
    // One centre  -> rho == distance, i.e. the plain donut.
    // Two centres -> a merged contour with a neck that thins and pinches.
    // k == 0 collapses to a hard min(), i.e. two entirely separate organisms.
    function smin(a, b, k) {
      if (k <= 1e-4) return a < b ? a : b;
      let h = 0.5 + 0.5 * (b - a) / k;
      h = h < 0 ? 0 : h > 1 ? 1 : h;
      return b * (1 - h) + a * h - k * h * (1 - h);
    }
    function rhoAt(x, y, centres, k) {
      let dx = x - centres[0].x, dy = y - centres[0].y;
      let rho = Math.hypot(dx, dy);
      for (let i = 1; i < centres.length; i++) {
        dx = x - centres[i].x; dy = y - centres[i].y;
        rho = smin(rho, Math.hypot(dx, dy), k);
      }
      return rho;
    }

    // ---- rasterise the organism at a given scale and centre set ----------
    // Every element scales by the same factor. There is no per-pixel variation
    // anywhere in here: the shape is redrawn, never scattered.
    function rasterise(s, centres, k) {
      const N = gridN, C = cfg.colors;
      occ.fill(0);
      const ringOuter = cfg.ringOuter * s, ringInner = cfg.ringInner * s, hexR = cfg.hexR * s;

      const put = (x, y, cc, over) => {
        if (x < 0 || y < 0 || x >= N || y >= N) return;
        const i = y * N + x;
        if (occ[i] && !over) return;
        occ[i] = 1; col[i] = cc;
      };

      // ring band, as an iso-band of the metaball field
      for (let gy = 0; gy < N; gy++) for (let gx = 0; gx < N; gx++) {
        const rho = rhoAt(gx, gy, centres, k);
        if (rho >= ringInner && rho <= ringOuter) {
          const frac = (rho - ringInner) / (ringOuter - ringInner);
          put(gx, gy, frac > 0.45 ? C.ringMain : C.ringLight, true);
        }
        if (Math.abs(rho - ringOuter) < 0.6 || Math.abs(rho - ringInner) < 0.6) put(gx, gy, C.ringDeep, true);
      }

      // spikes, around each centre, skipped where they would land inside the
      // merged body (so the neck stays clean while the daughters are joined)
      for (let k = 0; k < centres.length; k++) {
        for (let i = 0; i < cfg.spikes; i++) {
          const a = i / cfg.spikes * 2 * Math.PI;
          for (let t = 1; t <= cfg.spikeLen; t++) {
            const R = ringOuter + t;
            const px = Math.round(centres[k].x + Math.cos(a) * R);
            const py = Math.round(centres[k].y + Math.sin(a) * R);
            if (rhoAt(px, py, centres, k) < ringOuter * 0.99) continue;
            put(px, py, t >= cfg.spikeLen ? C.ringMain : C.ringDeep);
          }
        }
      }

      // capsid + helix, one per centre
      for (let k = 0; k < centres.length; k++) {
        const cxk = centres[k].x, cyk = centres[k].y;
        for (let gy = 0; gy < N; gy++) for (let gx = 0; gx < N; gx++) {
          const x = gx - cxk, y = gy - cyk;
          if (inHex(x, y, hexR)) {
            if (!inHex(x, y, hexR - 1.0 * s)) put(gx, gy, C.capsidEdge, true);
            else if (y < -1 * s) put(gx, gy, C.capsidLight, true);
            else if (y > 2 * s) put(gx, gy, C.capsidDark, true);
            else put(gx, gy, C.capsidMid, true);
          }
        }
        const hH = hexR * 0.7;
        for (let sy = -hH; sy <= hH; sy += 0.6) {
          const ph = sy / s, off = Math.sin(ph) * 1.4 * s, gy = Math.round(cyk + sy);
          put(Math.round(cxk + off), gy, C.accent, true);
          if (Math.abs(Math.sin(ph)) > 0.6) put(Math.round(cxk - off * 0.4), gy, C.accent, true);
        }
      }

      // depth: chamfer distance from each filled cell to the nearest empty one.
      // Deep cells are the solid spine; shallow cells are the fringe that dithers.
      const BIG = 1e6;
      for (let i = 0; i < N * N; i++) dep[i] = occ[i] ? BIG : 0;
      const at = (x, y) => (x < 0 || y < 0 || x >= N || y >= N) ? 0 : dep[y * N + x];
      for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
        if (dep[y * N + x] === 0) continue;
        dep[y * N + x] = Math.min(dep[y * N + x], at(x - 1, y) + 1, at(x, y - 1) + 1, at(x - 1, y - 1) + SQ2, at(x + 1, y - 1) + SQ2);
      }
      for (let y = N - 1; y >= 0; y--) for (let x = N - 1; x >= 0; x--) {
        if (dep[y * N + x] === 0) continue;
        dep[y * N + x] = Math.min(dep[y * N + x], at(x + 1, y) + 1, at(x, y + 1) + 1, at(x + 1, y + 1) + SQ2, at(x - 1, y + 1) + SQ2);
      }
    }

    // ---- per-frame parameters -------------------------------------------
    // breathOverride / splitOverride are 0..1 and let the exporter pick a
    // specific frame without disturbing the running clock.
    function frameParams(t, breathOverride, splitOverride) {
      let breath;
      if (breathOverride !== undefined && breathOverride !== null) {
        breath = breathOverride;
      } else {
        const phase = (t / Math.max(0.05, cfg.periodSeconds)) % 1;
        breath = 0.5 - 0.5 * Math.cos(phase * 2 * Math.PI);
      }
      let s = lerp(cfg.scaleMin, cfg.scaleMax, breath);

      let centres, k = 0;
      if (cfg.mode === "replicate") {
        const raw = (splitOverride !== undefined && splitOverride !== null)
          ? splitOverride
          : splitClock / Math.max(0.05, cfg.splitSeconds);
        const u = smootherstep(raw);
        const sep = restSeparation() * u;
        s *= lerp(1, cfg.daughterScale, u);
        const ax = Math.cos(cfg.splitAngle) * sep / 2, ay = Math.sin(cfg.splitAngle) * sep / 2;
        centres = [{ x: c - ax, y: c - ay }, { x: c + ax, y: c + ay }];
        // the neck clings, then lets go
        const span = Math.max(1e-3, cfg.snapEnd - cfg.snapStart);
        k = cfg.stickiness * (1 - smootherstep((u - cfg.snapStart) / span));
      } else {
        centres = [{ x: c, y: c }];
      }
      return { s: s, centres: centres, k: k };
    }

    // Is this filled cell actually painted? (capsid guard, fringe dither,
    // inverse dither). Shared by the renderer and the SVG exporter so the two
    // can never drift apart.
    function cellShown(i, x, y, centres, hexGuard) {
      for (let m = 0; m < centres.length; m++) {
        if (Math.hypot(x - centres[m].x, y - centres[m].y) < hexGuard) return true;
      }
      let d = (dep[i] - 1) / cfg.feather + cfg.densityBias;
      if (d >= 1) {
        if (cfg.coreHoles > 0 && dep[i] - 1 < 1.2 && thr2[i] < cfg.coreHoles) return false;
        return true;
      }
      if (d < cfg.floor) d = cfg.floor;
      return d > thr[i];
    }

    // ---- one frame -------------------------------------------------------
    function render(t) {
      const N = gridN;
      const fp = frameParams(t);
      const s = fp.s, centres = fp.centres;

      rasterise(s, centres, fp.k);

      ctx.fillStyle = cfg.colors.bg;
      ctx.fillRect(0, 0, size, size);

      const hexGuard = cfg.hexR * s + 1.5;
      for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
        const i = y * N + x;
        if (!occ[i]) continue;
        if (!cellShown(i, x, y, centres, hexGuard)) continue;
        ctx.fillStyle = col[i];
        ctx.fillRect(Math.round(x * cell), Math.round(y * cell), Math.ceil(cell), Math.ceil(cell));
      }
    }

    // ---- SVG export ------------------------------------------------------
    // One <path> per colour, horizontally adjacent cells merged into runs, so a
    // design tool sees a handful of named, recolourable layers rather than a
    // couple of thousand loose squares. One grid cell = one user unit.
    function toSVG(opts) {
      opts = opts || {};
      const N = gridN;
      const fp = frameParams(0, opts.breath, opts.split);
      rasterise(fp.s, fp.centres, fp.k);
      const hexGuard = cfg.hexR * fp.s + 1.5;

      const nameOf = {};
      Object.keys(cfg.colors).forEach(function (key) {
        nameOf[String(cfg.colors[key]).toLowerCase()] = key;
      });

      const runs = {};
      for (let y = 0; y < N; y++) {
        let x = 0;
        while (x < N) {
          const i = y * N + x;
          if (!occ[i] || !cellShown(i, x, y, fp.centres, hexGuard)) { x++; continue; }
          const cc = col[i];
          let w = 1;
          while (x + w < N) {
            const j = y * N + x + w;
            if (!occ[j] || col[j] !== cc || !cellShown(j, x + w, y, fp.centres, hexGuard)) break;
            w++;
          }
          runs[cc] = (runs[cc] || "") + "M" + x + " " + y + "h" + w + "v1h-" + w + "z";
          x += w;
        }
      }

      const px = opts.size || N * 10;
      let out = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + N + " " + N +
                '" width="' + px + '" height="' + px + '" shape-rendering="crispEdges">\n';
      if (opts.background !== false) {
        out += '  <rect id="background" x="0" y="0" width="' + N + '" height="' + N +
               '" fill="' + cfg.colors.bg + '"/>\n';
      }
      Object.keys(runs).sort().forEach(function (hex) {
        const nm = nameOf[String(hex).toLowerCase()] || hex.replace("#", "c");
        out += '  <path id="' + nm + '" fill="' + hex + '" d="' + runs[hex] + '"/>\n';
      });
      out += "</svg>\n";

      if (!running) render(clock);   // leave the canvas as we found it
      return out;
    }

    function tick(now) {
      const dt = last ? Math.min(0.05, (now - last) / 1000) : 0;
      last = now;
      clock += dt;

      if (cfg.mode === "replicate") {
        splitClock += dt * splitDir;
        if (splitClock >= cfg.splitSeconds) {
          splitClock = cfg.splitSeconds;
          // With loop off the division is final -- but the two daughters keep
          // breathing, so the animation must not stop here.
          if (cfg.loop) splitDir = -1;
        } else if (splitClock <= 0) { splitClock = 0; splitDir = 1; }
      }

      render(clock);
      raf = requestAnimationFrame(tick);
    }

    function start() {
      if (running || !visible) return;
      if (reduce.matches) { render(cfg.periodSeconds * 0.5); return; }
      running = true; last = 0;
      raf = requestAnimationFrame(tick);
    }
    function stop() { running = false; if (raf) cancelAnimationFrame(raf); raf = 0; }

    // pause when scrolled out of view -- this is meant to sit in a long page
    let io = null;
    if (global.IntersectionObserver) {
      io = new IntersectionObserver(function (entries) {
        visible = entries[0].isIntersecting;
        if (visible) start(); else stop();
      }, { threshold: 0.01 });
      io.observe(canvas);
    }

    const onResize = function () { resize(); render(clock); };
    global.addEventListener("resize", onResize);
    if (reduce.addEventListener) reduce.addEventListener("change", function () { stop(); start(); });

    allocate();
    resize();
    render(0);

    return {
      play: start,
      pause: stop,
      replay: function () { splitClock = 0; splitDir = 1; clock = 0; stop(); start(); },

      // Scrub the split by hand, 0 = single organism, 1 = fully divided.
      // For a scroll-driven opening, drive this from scroll position instead
      // of calling play(): v.pause(); v.setMode("replicate"); v.scrub(p);
      scrub: function (u) {
        stop();
        splitClock = Math.max(0, Math.min(1, u)) * cfg.splitSeconds;
        render(clock);
      },
      setMode: function (m) { cfg.mode = m; splitClock = 0; splitDir = 1; stop(); start(); },
      setConfig: function (patch) {
        const needAlloc = patch.gridN !== undefined && patch.gridN !== cfg.gridN;
        if (patch.colors) { cfg.colors = Object.assign({}, cfg.colors, patch.colors); delete patch.colors; }
        Object.assign(cfg, patch);
        if (needAlloc) { allocate(); resize(); }
        if (!running) render(clock);
      },
      getConfig: function () { return JSON.parse(JSON.stringify(cfg)); },

      // SVG of a single frame.
      // opts: { breath 0..1, split 0..1, size px, background:false }
      toSVG: toSVG,

      // Diagnostic: what separation the daughters will actually settle at, the
      // minimum that guarantees no contact at peak breath, and the maximum the
      // grid can hold. If need > max, the daughters are too big for the grid --
      // lower daughterScale or raise gridN.
      clearance: function () {
        const c2 = clearanceFor();
        return { applied: restSeparation(), need: c2.need, max: c2.max, requested: cfg.separation };
      },
      destroy: function () {
        stop();
        global.removeEventListener("resize", onResize);
        if (io) io.disconnect();
      }
    };
  }

  global.PixelVirus = { create: create, DEFAULTS: DEFAULTS };
})(window);
