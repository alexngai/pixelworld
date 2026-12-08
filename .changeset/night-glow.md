---
"pixelworld": minor
---

Night glow (D-244). Engine: `glowLayer({ enabled, strength, radius })` makes the colours a style lights by night (`night.emissive`: lit windows, neon, signs) bleed light onto what's round them: blurred `radius` art px (default 3) and added over the frame in four dithered steps, `strength` times as bright (default 1.5). Its pass runs after the palette and before any overlay, so overlays such as pixelsplat's clouds cover it. Left out where the style lights nothing; nothing by day. `emissiveMask(world)` gives the palette indices it glows.
