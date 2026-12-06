---
"pixelworld": minor
---

Posed entities, a layer under them, and roofs where they're drawn (D-223, D-226, D-227). Engine: an entity model's `poses` (each the whole model again) and `entity.pose`; `entities.setPalette(rgba)` and a model's `ownPalette`, colours of its own beside the world's; `view.bakeSpriteImage(boxes, { palette })`; boxes drawn round (`shape: "ellipsoid" | "cylinder"`, `axis`, `taper`, `facets`) and placed after their tilt (`shift`); `view.setUnderlay(draw)`, a canvas laid over the world and under its entities each frame; `query.objectsAt(x, y, { drawn: true })`, a building's top where its model is drawn at the point, which a board's cells now take (the 75th percentile of their sample points').
