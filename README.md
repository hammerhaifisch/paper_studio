# Paper Studio

Browser-based 3D paper aircraft aerodynamics simulator, wing sculptor, 6-chamber flight test suite, and origami folding guide.

Live site: [https://hammerhaifisch.com/](https://hammerhaifisch.com/)

## Features

- Wind Tunnel: Watertight multi-layer folded paper geometry with Lift ΔCp shading, red structural stress contour isolines, curved-shell and dorsal-ridge stiffness (elastic bending/buckling vs. brittle cracking), speed-mapped 3D streamlines, and wingtip vortices. Sculpt handles and Force vectors default to off and toggle on from the top bar.
- Two-stage physics engine: An instant analytical model runs during slider or handle dragging at 60 fps. Roughly 55 ms after release, an ES module Web Worker runs a 3D Biot-Savart Vortex Lattice Method (VLM) with Trefftz-plane induced drag and cruise-AoA lateral-directional stability (using regularized horizontal wake cores), a 2D Thwaites/Head/Squire-Young integral boundary layer solver (with low-Re laminar separation bubble detection), and a 4th-order Runge-Kutta (RK4) 6-DOF flight integrator with Wieselsberger ground effect. Folded-paper mass and longitudinal CG are integrated directly from the simulated origami polygons, accounting for scissor-trimmed offcuts.
- Airfoil view: Cross-section panel below the Wind Tunnel running a 2D Hess-Smith source-vortex panel solver (Kutta trailing-edge condition) with curvature-adaptive RK4 streamlines, Bernoulli speed coloring, and optional Cp suction arrows and section Lift (`L'`) / Drag (`D'`) vectors.
- Test Flight: Six independently orbitable 3D chambers (Calm Glide, Headwind, Tailwind, Crosswind & Gust, Launch & Turn, and 16-sample Build Tolerance), paired with a view-aware error-bounds indicator and Flight Coach suggestions.
- Origami: Three-column layout (Folding Steps, Master Crease Map, and Before/After illustrations) backed by a polygon-layer geometric folding simulator (`origami_sim.js`). Defaults to US Letter (A4 selectable), includes a synchronized `FRONT PROFILE` cross-section inset and developable 3D dorsal folds, flags `Scissors` where cuts are required, checks six foldability constraints, and provides an `Auto-Fix for Origami` solver.
- 14 aircraft presets: Nakamura Lock, Classic Dart, Suzanne Distance Glider, Sky King Floater (60 gsm), Canard Dart, Concorde Ogival Delta, SR-71 Blackbird, Eurofighter Typhoon, F-22 Raptor, F-117 Nighthawk (FBW pitch-unstable), B-2 Spirit (FBW yaw-unstable, default), Grumman X-29 (FBW forward-swept), Space Shuttle Orbiter, and Balsa T-Tail Sailplane (multi-part brittle sailplane).
- Zero external dependencies: Native ES modules, ES module Web Worker, precompiled static Tailwind CSS, strict Content Security Policy, WebGL2 -> WebGL1 -> Canvas2D rendering, and Light/Dark themes.

## Repository Structure

```text
.
├── index.html           # Layout, strict CSP (worker-src 'self'), theme tokens
├── styles.css           # Minified static Tailwind CSS
├── CNAME                # Custom domain (hammerhaifisch.com)
└── src/
    ├── config.js        # Constants, materials, sheets, bounds, sliders, presets
    ├── math.js          # 3D vector, quaternion, 4x4 matrix, and quad geometry helpers
    ├── origami_sim.js   # Polygon-layer origami simulator, verifier, and SVG renderer
    ├── origami.js       # Foldability laws, auto-fix solver, and diagram adapter
    ├── panel2d.js       # 2D Hess-Smith panel solver + adaptive RK4 streamlines
    ├── vlm3d.js         # 3D horseshoe-vortex lattice method + Trefftz-plane drag
    ├── viscous2d.js     # 2D Thwaites/Head boundary layer and Squire-Young drag
    ├── physics.js       # Aerodynamics model, airframe compiler, RK4 6-DOF, bounds
    ├── tier1.js         # Tier-1 solver orchestrator (VLM + viscous BL + 6-DOF)
    ├── solver.worker.js # Background ES module Web Worker for Tier-1 refinement
    ├── renderer3d.js    # WebGL2/WebGL1 + Canvas2D painter, isolines, airflow meshes
    ├── slice2d.js       # 3D HUD overlay (force tags, sculpt handles) and Airfoil canvas
    ├── guide.js         # Educational "How Paper Studio Works" modal guide
    └── main.js          # UI wiring, worker lifecycle, state, orbit controllers, loop
```

## Local Development

Serve the repository with any static HTTP server (ES modules require HTTP rather than `file://`):

```bash
python3 -m http.server 8080 --bind 127.0.0.1
```

To rebuild `styles.css` after changing Tailwind utility classes in `index.html` or `src/*.js`:

```bash
npx @tailwindcss/cli -i input.css -o styles.css --minify
```

where `input.css` contains:

```css
@import "tailwindcss";
@source "./index.html";
@source "./src";
```

## Future Roadmap (TODO)

- Evolutionary multi-chamber optimizer (`Auto-Design` / `Refine`).
- Printable 1:1 vector PDF crease-sheet and folding-guide export.
