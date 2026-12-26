# Bastion Grid Starter

A self-contained Three.js 3D tactical tabletop tower defense starter template built for OpenWeb Arcade and agent-driven customization. Features sunlit procedural sandstone-and-slate PBR visuals, 3 distinct upgradeable tower classes (Pulse Turret, Frost Spire, Mortar Cannon), 5 handcrafted waves plus endless scaling, full keyboard/mouse/touch controls, procedural Web Audio SFX, and pure unit-tested simulation logic.

## Commands

```bash
npm ci                # Install dependencies
npm run dev           # Start Vite dev server
npm run typecheck     # TypeScript strict typecheck
npm test              # Run pure simulation unit tests (node --test)
npm run build         # Production build to dist/ (base: "./")
npm run settings      # Inspect or update game.json (e.g. --set startingGold=160)
npm start             # Serve dist/ via zero-dependency serve.mjs (HOST/PORT)
```

## Architecture Map

- `game.json` - Tunable title, tagline, accent color, starting gold, lives, and enemy speed multiplier.
- `index.html` - Full-viewport shell, inline responsive HUD/overlay CSS, and zero external CDN assets.
- `settings.mjs` - Zero-dependency CLI to inspect, validate, or update `game.json`.
- `serve.mjs` - Zero-dependency static HTTP server for `dist/` honoring `HOST` and `PORT`.
- `src/config.ts` - Loads `game.json`, defines the 12x8 grid, path waypoints, props, tower specs, and enemies.
- `src/waves.ts` - 5 handcrafted escalating waves plus deterministic endless wave generator (Wave 6+).
- `src/sim.ts` - Pure Three.js-free simulation (pathing, placement, upgrades, targeting, slow, AoE splash, waves).
- `src/textures.ts` - Procedural 2D CanvasTexture generators for sandstone, pads, cobble path, chevrons, and rings.
- `src/scene.ts` - Three.js sunlit tabletop diorama renderer, 3D towers/enemies, particles, camera, and raycasting.
- `src/audio.ts` - Procedural Web Audio SFX synthesizer with `?mute=1` and `localStorage['rainline.audio']` support.
- `src/hud.ts` - Corner HUD, bottom tower selector, contextual upgrade/sell inspector, and mode overlays.
- `src/main.ts` - Animation loop, keyboard/pointer/touch wiring, `window.OWA?.score?.(...)`, and `window.__GAME_DEBUG__`.
- `test/sim.test.ts` - Unit tests verifying pathing, placement/gold, upgrades, slow, splash, victory, and defeat.
- `test/browser-smoke.mjs` - Muted GPU Chrome playability verifier and 1280x720 `cover.png` screenshot capture.

## Extension Recipes

### Add a New Tower Type
1. Add the new union member to `TowerType` and its 3-level stats entry to `TOWER_DEFS` + `TOWER_ORDER` in `src/config.ts`.
2. Add firing behavior in `BastionSim.updateTowers()` inside `src/sim.ts`.
3. Add its 3D miniature mesh builder branch inside `BastionScene.createTowerVisual()` in `src/scene.ts`.
4. Add a unit test in `test/sim.test.ts` verifying its combat mechanic.

### Add a New Enemy Archetype
1. Add the union member to `EnemyKind` and stats entry to `ENEMY_DEFS` in `src/config.ts`.
2. Schedule it inside `HANDCRAFTED_WAVES` or `getWaveSpec()` in `src/waves.ts`.
3. Add its geometric 3D mesh branch in `BastionScene.createEnemyVisual()` inside `src/scene.ts`.

### Edit the Map or Waves
1. Update `PATH_CELLS` (keeping adjacent orthogonal steps from spawn to nexus) and `PROP_CELLS` in `src/config.ts`.
2. Update `STARTER_TOWER` and `INITIAL_CURSOR` to sit on buildable cells near the new path.
3. Tune wave compositions in `src/waves.ts` and balance knobs in `game.json`, then run `npm test`.
