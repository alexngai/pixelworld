---
"pixelworld": minor
---

Bake ahead for another projection (D-207). Engine: `WorldView.prefetch(x, y, options)` takes `PrefetchOptions` (`radius`, `projection`, `zoom`, `rotations`, `signal`) beside the plain radius. With a `projection` other than the view's, the tiles a view centred there would wait on (the ones it shows at `zoom`, and the ring around them) are baked in it for later, in each of `rotations`, into the tile cache only: never onto the GPU or the screen, after everything the view itself wants, nearest first. A later `setProjection` to it finds them in the cache. Aborting `signal` cancels a prefetch, which resolves. Without options, `prefetch` is as before. Bake worker: a tile request may carry its own projection (`BakeTileMessage.projection`), baked in it and not dropped when the view's projection changes; the worker keeps tile scenes by yaw, and those of tiles baked ahead (the first of a yaw) apart from the view's own, so turning a view no longer drops them.
