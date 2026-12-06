---
"pixelworld": minor
---

Cells painted into the world (D-233). Engine: `view.cellDecal = { toWorld, w, h, cells, heights, grid? }` paints a board's cells onto whatever stands in them (the street, a wall, a roof): each cell a colour and how strongly it tints (striped if asked), only between the cell's lowest and highest surfaces, so a taller building or a tree over it is left alone. Cells painted differently get an outline where they meet, and `grid: [r, g, b, a]` adds the lines between all cells, painted the same way. Null turns it off.
