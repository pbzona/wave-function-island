# Wave Function Island

A small browser toy for growing stylized island villages. Placed landmarks reshape nearby terrain and bias a weighted wave function collapse pass, so a home, market, harbor, and tower each produce a different neighborhood.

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

- Click or tap to place the selected landmark.
- Drag to orbit the camera.
- Scroll or pinch to zoom.
- Use the eraser or undo/redo to revise the island.
- Toggle the eye button to replay the actual WFC collapse trace.
- Keyboard shortcuts: `1`-`5` select tools, `Z` undoes, `Shift+Z` redoes, and `I` toggles inspection.

## Generator

The generator intentionally combines multiple techniques rather than asking WFC to solve global structure:

1. Compact semantic landmark profiles produce land, elevation, density, path, civic, harbor, greenery, and rock influences.
2. A deterministic terrain pass grows and terraces the island.
3. Paths connect landmarks across the final land shape.
4. Weighted WFC resolves settlement roles inside a local dirty patch using real domains, entropy, collapse, and compatibility propagation.
5. Neighborhood-derived procedural geometry turns the result into terrain, buildings, docks, vegetation, and props.

The worker retains the prior world and pins every cell outside the latest patch, so an addition cannot rewrite distant terrain or buildings. Roads and protected harbor channels are explicit exceptions. Every harbor reserves its mouth and repairs a minimum-cost water route to boundary-connected ocean if later growth would enclose it.

Generation runs in a module worker. The renderer uses a single terrain mesh and instanced architectural modules to keep draw calls and main-thread work bounded.
