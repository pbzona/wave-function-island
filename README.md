# Wave Function Island

A small browser toy for growing stylized island villages. Every building is placed by the player, reshapes nearby terrain, stacks vertically, and composes with adjacent buildings into larger structures.

## Run locally

```bash
pnpm install
pnpm dev
```

Production and test commands:

```bash
pnpm build
pnpm test
```

## Controls

- Click or tap empty ground to place the selected building.
- Click an existing building to add a floor of its current type.
- Drag to orbit the camera.
- Use `WASD` or right-click drag to pan.
- Scroll or pinch to zoom.
- Use the eraser or undo/redo to revise the island.
- Toggle the eye button to replay the actual WFC collapse trace.
- Keyboard shortcuts: `1`-`5` select tools, `Z` undoes, `Shift+Z` redoes, and `I` toggles inspection.

## Generator

The generator intentionally combines multiple techniques rather than asking WFC to solve global structure:

1. A deterministic terrain pass grows the island and reveals multiple latent stacked cliff pieces.
2. Compact building profiles produce influences and bounded, cluster-aware neighborhood plans.
3. Paths connect placements across the final land shape.
4. Weighted WFC resolves compatible natural and civic roles around the neighborhood plan inside a local dirty patch.
5. A structural grammar combines player-placed stacks, removes shared walls, decomposes roof footprints, and adds contextual motifs.
6. A pure visual planner turns district, frontage, neighbor, and cliff context into instanced buildings, props, and ambient motion.

Cardinally connected buildings of the same type share slowly scaling context and a shape-centered, exposed focal treatment. Market wings gather around one civic hall, while same-facing harbor runs share a pier and dock budget. The main thread supplies the prior world snapshot and the worker pins every cell outside the latest patch, so an addition cannot rewrite distant terrain. Revealed land is persistent even after its building is deleted. Roads and protected harbor channels are explicit exceptions. Every harbor cell reserves its mouth and repairs a minimum-cost water route to boundary-connected ocean if later growth would enclose it.

Generation runs in a module worker. Terrain clusters reject one-cell cliff corridors and diagonal pinch points. The renderer uses a single terrain mesh and instanced architectural modules to keep draw calls and main-thread work bounded.

For a detailed walkthrough, see [How Wave Function Island Generates a World](docs/generation.md).
