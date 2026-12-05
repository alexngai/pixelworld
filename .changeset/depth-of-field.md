---
"pixelworld": minor
---

Depth of field (D-224). Engine: `view.depthOfField = { focus, range, falloff, blur }` keeps a row across the view (tilt-shift: everything as far from the camera as a place, by default the camera's focus) or an area of the ground (`{ area: [x0, y0, x1, y1] }` in cells, with all that stands on it) sharp, and blurs the rest by how far it is over the ground; null turns it off. `view.drawnAt(x, y)` is the place (cells, steps) of what the last frame drew under a canvas point: a roof, a wall, a unit or the ground.
