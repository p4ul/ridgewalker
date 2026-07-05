# Ridgewalker — pick the ultimate path

A cozy, Tiny Glade–inspired **diorama hiking simulation** that runs entirely in the
browser. Draw one continuous freeform path from **START** to **CAMP** across a
procedurally generated temperate‑mountain landscape, then watch your hiker walk it
while terrain, weather and the fading light decide whether they make it.

> One decision. One path. No rewrites.

## Run it

The game is fully self‑contained (Three.js is vendored locally in `vendor/`), so it
works offline. Two ways to play:

**A. Local server (recommended)**
```bash
cd ridgewalker
python3 -m http.server 8731
# then open http://localhost:8731/index.html
```

**B. Just open the file** — double‑click `index.html` (works in Chrome/Edge/Firefox;
progress is saved to `localStorage`).

No build step, no npm install, no internet connection required.

## How to play

1. **Press and hold** on the glowing green **START** flag.
2. **Drag** to sketch a freeform trail across the valley — the ink follows the terrain.
3. Reach the **CAMP** tent to **lock the route** and begin the journey.
4. Watch Energy & Warmth as your hiker crosses grass, forest, rivers, scree and ridges.
   Reach camp before either hits zero.

- **Right‑drag** rotates the diorama · **scroll** zooms.
- Success awards **Score + XP**. Levels raise the difficulty: steeper terrain, more
  scree/ridges, harsher weather, less daylight.

## What's under the hood

- **Procedural world** — layered simplex noise builds a valley framed by mountains with
  a meandering carved river. A hidden fine grid classifies ~16 terrain types (grass,
  scrub, forest, rock, scree, boulder, snow, marsh, ridge, berry, river crossings…),
  but the surface reads as smooth and continuous — no visible grid.
- **Freeform path** — the mouse trail is ray‑marched onto the heightfield and smoothed
  into an ink ribbon laid across the terrain.
- **Simulation** — terrain, weather (clear / wind / rain / fog / frost) and a
  morning→night cycle drive Energy and Warmth, injuries, movement speed and events.
  Soft animal proximity zones (deer, fox, birds) trigger ambient events.
- **Diorama rendering** — Three.js with vertex‑coloured terrain, instanced trees/rocks,
  soft shadows, a gradient sky, drifting clouds, ACES tone mapping and a time‑of‑day
  lighting rig.
- **Progression** — XP/level persisted in `localStorage`; difficulty scales with level.

## Files

| File | Purpose |
|------|---------|
| `index.html` | Page shell, UI/HUD, overlays, styling |
| `game.js` | Entire game: world gen, rendering, path drawing, simulation, UI |
| `vendor/three.min.js` | Vendored Three.js r160 (UMD) |

Built from the `Ridgewalker.pdf` MVP spec.
