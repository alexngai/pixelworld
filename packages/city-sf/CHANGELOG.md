# @pixelworlds/city-sf

## 0.2.0

### Minor Changes

- d4b39f5: Row houses follow a roof measured from lidar (D-219, D-220): a gable the whole depth back over a pitched roof (a hip slopes to the back too), none over a flat one, and a side gable where the ridge was measured along the street. A house with no measured roof is drawn as before, and the seed's other draws are kept.

### Patch Changes

- Updated dependencies [b3491ba]
- Updated dependencies [1cdbf6e]
- Updated dependencies [c072527]
- Updated dependencies [78d1611]
- Updated dependencies [9fd6597]
- Updated dependencies [51208fa]
- Updated dependencies [d4b39f5]
- Updated dependencies [d81ac8e]
- Updated dependencies [a8dddab]
  - pixelworld@0.5.0

## 0.1.3

### Patch Changes

- Updated dependencies [eb60b63]
- Updated dependencies [d431055]
  - pixelworld@0.4.0

## 0.1.2

### Patch Changes

- Updated dependencies [6fd56b2]
- Updated dependencies [db8e3b8]
- Updated dependencies [ad4621c]
- Updated dependencies [7d72957]
- Updated dependencies [6883769]
- Updated dependencies [94553bd]
- Updated dependencies [c6e4eb7]
- Updated dependencies [9454a31]
- Updated dependencies [17ef100]
- Updated dependencies [57a7a12]
  - pixelworld@0.3.0

## 0.1.1

### Patch Changes

- Updated dependencies [25eb46a]
- Updated dependencies [4d94895]
- Updated dependencies [4b5927d]
- Updated dependencies [bfc3d59]
- Updated dependencies [176f50a]
- Updated dependencies [256a058]
- Updated dependencies [e1146dd]
- Updated dependencies [28cf99b]
- Updated dependencies [9095a03]
- Updated dependencies [7734fce]
  - pixelworld@0.2.0

## 0.1.0

### Minor Changes

- d019be2: The first npm release of San Francisco's city pack: `cityPlugin` (its worker module beside it, `dist/worker.js`, self-contained and found through `new URL("./worker.js", import.meta.url)`), `register()` and the generators, with types. `pixelworld` is a peer dependency.
- 3dcd417: `lanterns` takes `lines: 1`: its wire is drawn as a one-pixel line sagging smoothly, the lanterns hung round it (needs the `pixelworld` that draws models' lines). Off by default.

### Patch Changes

- 30d36fd: `decoTower` takes a `spire` parameter: the finial's height over the tower's (default 0.05, as before), for a needle like the one on New York's generic steel-crowned tower.
- Updated dependencies [a1af2a6]
- Updated dependencies [1a64af7]
- Updated dependencies [3cb79a2]
- Updated dependencies [bd7ff4c]
- Updated dependencies [51cbbc2]
- Updated dependencies [74015f3]
- Updated dependencies [23b06b8]
- Updated dependencies [5b403b9]
- Updated dependencies [5e9ae5b]
- Updated dependencies [b4dd761]
- Updated dependencies [2386f48]
- Updated dependencies [c73bd61]
- Updated dependencies [d231145]
- Updated dependencies [f547bbc]
- Updated dependencies [3dcd417]
- Updated dependencies [1418bcf]
- Updated dependencies [127734a]
- Updated dependencies [6b6758a]
- Updated dependencies [e8b53f2]
- Updated dependencies [148dce2]
  - pixelworld@0.1.0
