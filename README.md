# Paper Studio

**Paper Studio** is a browser-based 3D paper aircraft aerodynamics simulator, interactive wing sculptor, 6-chamber flight test bench, and origami folding guide.

Live site: **[https://hammerhaifisch.com/](https://hammerhaifisch.com/)**

## Features

- **3D Wind Tunnel & Direct Sculpting:** Multi-layer folded paper solid geometry rendered with Lift ΔCp surface loading, red structural stress contour isolines (Marching Squares), elastic bending/buckling vs. brittle cracking, speed-mapped 3D streamlines and wingtip vortices, Lift/Drag/Weight force vectors, and hover-solidified 3D sculpt handles.
- **Two-Stage Real-Time + Background Physics Engine:** Keeps slider and 3D sculpt dragging at 60 fps with an instant analytical preview, then automatically refines ~55 ms after release in an ES module Web Worker running a **3D Biot–Savart Vortex Lattice Method (VLM)** with exact **Trefftz-plane induced drag**, a **2D Thwaites/Head/Squire–Young Integral Boundary Layer** solver (low-Re laminar separation bubble detection), and a **4th-order Runge–Kutta (RK4) 6-DOF** flight integrator with **Wieselsberger ground effect**.
- **Airfoil View:** Dedicated full-width cross-section panel beneath the 3D Wind Tunnel running an exact 2D Hess–Smith source-vortex panel solver ($\vec{V}\cdot\hat{n}=0$ + Kutta trailing-edge condition) with curvature-adaptive RK4 streamlines, Bernoulli velocity pacing/coloring, panel-$C_p$ surface suction arrows, and section Lift (`L'`) and Drag (`D'`) vectors.
- **6 Interactive 3D Test Chambers & View-Aware Error Bounds:** Calm Glide, Headwind, Tailwind, Crosswind & Gust, Launch & Turn, and 16× Monte Carlo Build Tolerance: each independently orbitable and zoomable in 3D, with a clean context-aware error-bounds indicator that adapts to the active view, aircraft, angle of attack, Reynolds regime, and structural state alongside deterministic Flight Coach fixes.
- **Dedicated 3-Column Origami Blueprint:** Folding Steps, Master Crease Map, and Before → After Yoshizawa-Randlett illustrations driven by an exact polygon-layer geometric folding simulator (`origami_sim.js`), defaulting to US Letter (with A4 selectable). Includes a synchronized `FRONT PROFILE` vertical cross-section inset, developable 3D dorsal shaping steps (B-2 canopy tent, F-117 stealth pyramid, Space Shuttle pure-origami payload-bay box-pleat), honest `Pure Origami` vs. `Scissors` tool disclosure (zero glue or tape across all 13 foldable presets), a 6-law foldability checker, and a deterministic `Auto-Fix for Origami` solver.
- **14 Aircraft Presets:** Nakamura Lock, Classic Dart, Suzanne Distance Glider, Sky King Floater (60 gsm), Canard Dart, Concorde Ogival Delta, **SR-71 Blackbird** (blended chines, twin J58 nacelles, inward-canted rudders), **Eurofighter Typhoon** (53° cropped delta + forward canards), F-22 Raptor, **F-117 Nighthawk** (faceted pyramid, W-chevron tail, unaugmented FBW pitch-unstable, foldable), **B-2 Spirit** (parallel ±33° double-W sawtooth flying wing, unaugmented FBW yaw-unstable, foldable), **Grumman X-29** (-30° forward-swept FBW unstable, foldable), **Space Shuttle Orbiter** (81°/45° double-delta spaceplane), and Balsa T-Tail Sailplane (brittle cracking sailplane demo).
- **Zero External Dependencies:** Pure native ES modules, ES module Web Worker, static compiled Tailwind CSS, strict Content Security Policy, automatic WebGL2 → WebGL1 → Canvas2D 3D rendering, and Light/Dark themes.

## Repository Structure

```text
.
├── index.html          # Semantic layout, strict CSP (incl. worker-src 'self'), CSS theme tokens
├── styles.css          # Minified static Tailwind CSS (compiled locally)
├── CNAME               # Custom domain (hammerhaifisch.com)
└── src/
    ├── config.js       # Single source of truth: constants, materials, sheets, bounds, sliders, presets
    ├── math.js         # 3D vector, quaternion, 4x4 matrix, and quad geometry helpers
    ├── origami_sim.js  # Exact 2D/3D polygon-layer origami simulator, verifier, and SVG renderer
    ├── origami.js      # Foldability laws, deterministic auto-fix solver, and blueprint adapter
    ├── panel2d.js      # 2D Hess-Smith source-vortex panel solver (Kutta condition) + adaptive RK4 streamlines
    ├── vlm3d.js        # 3D horseshoe-vortex lattice method (Biot-Savart LU) + Trefftz-plane induced drag
    ├── viscous2d.js    # 2D Thwaites/Head integral boundary layer, low-Re LSB burst, and Squire-Young drag
    ├── physics.js      # Shared aerodynamics model, airframe compiler, RK4 6-DOF + ground effect, view-aware bounds
    ├── tier1.js        # Pure Tier-1 physics orchestrator (3D VLM + 2D Viscous BL + RK4 6-DOF)
    ├── solver.worker.js# Background ES module Web Worker for non-blocking Tier-1 refinement
    ├── renderer3d.js   # WebGL2/WebGL1 + Canvas2D software painter, Lift/Stress isolines, airflow & force meshes
    ├── slice2d.js      # 3D HUD overlay (force tags, sculpt handles) and dedicated Airfoil canvas
    ├── guide.js        # Educational "How Paper Studio Works" modal guide with inline SVG diagrams
    └── main.js         # UI wiring, debounced worker lifecycle, state management, orbit controllers, render loop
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

- Evolutionary multi-chamber auto-design optimizer (`Auto-Design` / `Refine`).
- Printable 1:1 vector PDF crease-sheet & folding-guide export.
