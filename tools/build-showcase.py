#!/usr/bin/env python3
"""Build the showcase from the engine + the locked settings.

The showcase inlines the engine so the page is a single self-contained file.
That means it is a BUILD ARTEFACT: change src/polio-field-v2.js or
src/showcase.config.json and run this, or the published page silently lags
behind the source.

    python3 tools/build-showcase.py

Writes src/showcase.html and index.html (the GitHub Pages entry point).
"""
import io, json, os, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

def read(*parts):
    return io.open(os.path.join(ROOT, *parts), encoding="utf-8").read()

engine  = read("src", "polio-field-v2.js")
payload = json.loads(read("src", "showcase.config.json"))

PAGE = """<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Polio &mdash; replication</title>
<style>
  * { margin:0; padding:0; box-sizing:border-box; }
  html, body { background:#000; }
  body { -webkit-font-smoothing:antialiased; }

  #scroller { height:640vh; position:relative; }
  #sticky   { position:sticky; top:0; height:100vh; overflow:hidden; }
  #stage    { display:block; width:100%; height:100%;
              image-rendering:pixelated; image-rendering:crisp-edges; }

  /* --- scroll cue: delete this block and its script to remove --- */
  #cue { position:fixed; left:50%; bottom:28px; transform:translateX(-50%);
         font:11px/1 ui-sans-serif,-apple-system,"Segoe UI",sans-serif;
         letter-spacing:.22em; text-transform:uppercase; color:#f3eb47;
         opacity:.66; pointer-events:none; transition:opacity .5s ease;
         animation:cue 2.4s ease-in-out infinite; }
  #cue.gone { opacity:0; }
  @keyframes cue { 0%,100%{ transform:translate(-50%,0);} 50%{ transform:translate(-50%,5px);} }
  @media (prefers-reduced-motion: reduce) { #cue { animation:none; } }
</style>
</head>
<body>

<div id="scroller"><div id="sticky"><canvas id="stage"></canvas></div></div>
<div id="cue">scroll</div>

<script>
/* ---------------------------------------------------------------------------
   GENERATED FILE -- do not edit by hand.
   Built by tools/build-showcase.py from src/polio-field-v2.js
   and src/showcase.config.json. Re-run that script after changing either.
   --------------------------------------------------------------------------- */
__ENGINE__
</script>

<script>
(function () {
  "use strict";

  var CONFIG = __CONFIG__;

  var KEYFRAMES = __KEYFRAMES__;

  var field = PolioFieldV2.create(document.getElementById("stage"), CONFIG);
  field.setKeyframes(KEYFRAMES);
  field.attachScroll(document.getElementById("scroller"));
  field.play();

  // --- scroll cue: delete to remove ---
  var cue = document.getElementById("cue");
  window.addEventListener("scroll", function () {
    if (window.scrollY > 40) cue.classList.add("gone");
    else cue.classList.remove("gone");
  }, { passive: true });
})();
</script>
</body>
</html>
"""

html = (PAGE
        .replace("__ENGINE__", engine)
        .replace("__CONFIG__", json.dumps(payload["config"], indent=2))
        .replace("__KEYFRAMES__", json.dumps(payload["keyframes"], indent=2)))

for target in (os.path.join("src", "showcase.html"), "index.html"):
    io.open(os.path.join(ROOT, target), "w", encoding="utf-8").write(html)
    print("wrote %-22s %6.1f KB" % (target, len(html) / 1024))
