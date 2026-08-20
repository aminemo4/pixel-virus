# PixelVirus

Pixel-art polio virus components for scroll-driven web animation. Everything is
drawn on a single pixel grid: the background field, the viruses, and the dark
halo where they meet.

**[Live showcase →](https://aminemo4.github.io/pixel-virus/)**

## What's here

| File | What it is |
| --- | --- |
| `src/showcase.html` | The showcase. One self-contained file — open it and scroll. |
| `src/polio-field-v2.js` | The scroll-driven field component (`PolioFieldV2`). |
| `src/field-demo-v2.html` | The same component with a frame-by-frame authoring panel. |
| `src/polio-field.js` | Earlier variant, kept for comparison (`PolioField`). |
| `src/pixel-virus.js` | The standalone virus on its own — breathing and splitting. |
| `src/studio.html` | Tuning panel for the standalone virus. |
| `src/example-embed.html` | Minimal host-page usage, including scroll-scrubbed replication. |

## The idea

The virus is a **field function** sampled per cell in world space, not a sprite.
Zooming out re-rasterises it at a coarser pixel size rather than scaling a
bitmap, so the virus and the background genuinely share one grid. Rendering goes
into an `ImageData` buffer at grid resolution and is upscaled nearest-neighbour,
so cost tracks cell count rather than viewport size.

Five stages, driven by one scroll value: a single virus fills the screen, pulls
back and drifts, divides in accelerating waves, overflows its enclosure, then one
drifts below the fold with the camera following.

## Using it

```html
<canvas id="stage"></canvas>
<script src="polio-field-v2.js"></script>
<script>
  const field = PolioFieldV2.create(document.getElementById("stage"), config);
  field.setKeyframes(keyframes);   // per-frame values, tweened across the scroll
  field.attachScroll(document.getElementById("scroller"));
  field.play();
</script>
```

`setProgress(p)` drives it from any scroll library. It pauses itself when
scrolled out of view.

## Notes

Reference footage and stills used during development are not included in this
repository.
