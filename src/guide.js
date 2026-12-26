/**
 * Educational guide ("How Paper Studio Works") rendered inside the native modal dialog.
 * Written as accessible, scientifically accurate learning material for both middle/high
 * school readers (visual intuition first) and college/graduate students (equations,
 * numerical methods, and physical boundaries).
 */

/** Build the complete educational guide markup with theme-adaptive inline SVG diagrams. */
export function renderSimulationGuide() {
  return `
    <div class="sticky top-0 z-10 bg-[var(--card)] border-b border-[var(--border)] px-5 py-3.5 flex items-center justify-between gap-3">
      <div class="min-w-0">
        <h1 id="guide-title" class="text-base sm:text-lg font-bold tracking-tight">How Paper Studio Works</h1>
        <p class="text-xs text-[var(--muted-foreground)] mt-0.5">The physics, math, and origami geometry behind every glide.</p>
      </div>
      <form method="dialog" class="shrink-0">
        <button type="submit" autofocus class="px-3 py-1.5 text-xs font-medium rounded-lg border border-[var(--border)] bg-[var(--background)] hover:border-[var(--primary)] cursor-pointer">Close</button>
      </form>
    </div>

    <div class="p-5 space-y-6 text-sm leading-relaxed text-[var(--foreground)]">
      <!-- 1. Overview -->
      <section class="space-y-3">
        <div class="flex items-center gap-2">
          <span class="w-6 h-6 rounded-full grid place-items-center text-xs font-mono font-bold shrink-0" style="background:var(--primary);color:var(--primary-foreground)">1</span>
          <h2 class="text-sm sm:text-base font-semibold">The Big Picture: Fast Enough to Sculpt, Accurate Enough to Study</h2>
        </div>
        <p class="text-xs sm:text-sm text-[var(--muted-foreground)]">
          Real airflow around a folded wing is governed by fluid mechanics equations that normally take minutes or hours on a supercomputer. To let you drag a wingtip at 60 frames per second <em>and</em> study real aerodynamics in your browser, Paper Studio uses a <strong>two-stage physics engine</strong>.
        </p>
        <p class="text-xs sm:text-sm text-[var(--muted-foreground)]">
          While you actively drag a slider or 3D handle, a fast analytical model gives instant feedback. About <strong>55 milliseconds after you let go</strong>, a background Web Worker solves the full 3D airflow, boundary-layer friction, and six flight-test trajectories off-thread and quietly updates the numbers and error bounds.
        </p>

        <figure class="p-3 rounded-xl bg-[var(--background)] border border-[var(--border)]">
          <svg viewBox="0 0 680 120" class="w-full h-auto" role="img" aria-label="Two-stage simulation pipeline diagram">
            <defs>
              <marker id="g-arr" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                <path d="M1 1.5 L8.5 5 L1 8.5 Z" fill="var(--muted-foreground)"/>
              </marker>
              <marker id="g-arr-p" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                <path d="M1 1.5 L8.5 5 L1 8.5 Z" fill="var(--primary)"/>
              </marker>
            </defs>
            <!-- Node 1 -->
            <rect x="8" y="22" width="136" height="74" rx="10" fill="var(--card)" stroke="var(--border)" stroke-width="1.5"/>
            <text x="76" y="48" text-anchor="middle" fill="var(--foreground)" font-size="11.5" font-weight="600">1. Folded 3D Mesh</text>
            <text x="76" y="66" text-anchor="middle" fill="var(--muted-foreground)" font-size="9.5">Multi-ply panels, mass</text>
            <text x="76" y="80" text-anchor="middle" fill="var(--muted-foreground)" font-size="9.5">&amp; crease stiffness</text>

            <!-- Arrow 1->2 -->
            <line x1="144" y1="59" x2="178" y2="59" stroke="var(--muted-foreground)" stroke-width="1.5" marker-end="url(#g-arr)"/>

            <!-- Node 2 -->
            <rect x="182" y="10" width="148" height="44" rx="9" fill="var(--card)" stroke="var(--border)" stroke-width="1.4" stroke-dasharray="4 3"/>
            <text x="256" y="29" text-anchor="middle" fill="var(--foreground)" font-size="10.5" font-weight="600">Instant Preview (60 fps)</text>
            <text x="256" y="44" text-anchor="middle" fill="var(--muted-foreground)" font-size="9">While dragging controls</text>

            <!-- Node 2b -->
            <rect x="182" y="64" width="148" height="48" rx="9" fill="var(--card)" stroke="var(--primary)" stroke-width="1.8"/>
            <text x="256" y="83" text-anchor="middle" fill="var(--primary)" font-size="10.5" font-weight="700">Background Worker</text>
            <text x="256" y="99" text-anchor="middle" fill="var(--muted-foreground)" font-size="9">3D VLM + 2D Viscous BL</text>

            <!-- Arrows -> 3 -->
            <line x1="330" y1="32" x2="366" y2="50" stroke="var(--muted-foreground)" stroke-width="1.3" stroke-dasharray="3 2" marker-end="url(#g-arr)"/>
            <line x1="330" y1="88" x2="366" y2="68" stroke="var(--primary)" stroke-width="1.7" marker-end="url(#g-arr-p)"/>

            <!-- Node 3 -->
            <rect x="370" y="22" width="142" height="74" rx="10" fill="var(--card)" stroke="var(--border)" stroke-width="1.5"/>
            <text x="441" y="47" text-anchor="middle" fill="var(--foreground)" font-size="11.5" font-weight="600">3. RK4 6-DOF Flight</text>
            <text x="441" y="65" text-anchor="middle" fill="var(--muted-foreground)" font-size="9.5">6 wind/gust chambers</text>
            <text x="441" y="79" text-anchor="middle" fill="var(--muted-foreground)" font-size="9.5">+ ground effect</text>

            <!-- Arrow 3->4 -->
            <line x1="512" y1="59" x2="544" y2="59" stroke="var(--primary)" stroke-width="1.7" marker-end="url(#g-arr-p)"/>

            <!-- Node 4 -->
            <rect x="548" y="22" width="124" height="74" rx="10" fill="var(--card)" stroke="var(--border)" stroke-width="1.5"/>
            <text x="610" y="47" text-anchor="middle" fill="var(--foreground)" font-size="11.5" font-weight="600">4. Live Results</text>
            <text x="610" y="65" text-anchor="middle" fill="var(--muted-foreground)" font-size="9.5">Forces, stress,</text>
            <text x="610" y="79" text-anchor="middle" fill="var(--muted-foreground)" font-size="9.5">bounds &amp; origami</text>
          </svg>
        </figure>
      </section>

      <!-- 2. Lift, Airfoil Flow & 3D VLM -->
      <section class="space-y-3 pt-4 border-t border-[var(--border)]">
        <div class="flex items-center gap-2">
          <span class="w-6 h-6 rounded-full grid place-items-center text-xs font-mono font-bold shrink-0" style="background:var(--primary);color:var(--primary-foreground)">2</span>
          <h2 class="text-sm sm:text-base font-semibold">How Wings Make Lift: Airfoil Slices &amp; 3D Vortices</h2>
        </div>
        <p class="text-xs sm:text-sm text-[var(--muted-foreground)]">
          Tilt a sheet of paper slightly upward into oncoming air (its <strong>angle of attack, α</strong>) or give it a gentle arch (<strong>camber</strong>). The wing deflects air downward, and by Newton's third law the air pushes the wing upward. At the same time, air speeding over the curved upper surface drops in pressure while slower air underneath keeps higher pressure—that pressure difference is <strong>lift</strong>.
        </p>

        <figure class="p-3 rounded-xl bg-[var(--background)] border border-[var(--border)]">
          <svg viewBox="0 0 680 155" class="w-full h-auto" role="img" aria-label="2D airfoil streamlines and 3D horseshoe vortex diagram">
            <!-- Left: 2D Airfoil Slice -->
            <text x="165" y="16" text-anchor="middle" fill="var(--muted-foreground)" font-size="10.5" font-family="monospace">2D SLICE: HESS–SMITH PANEL METHOD</text>
            <!-- Smooth upper streamlines -->
            <path d="M 18 62 C 85 58, 128 28, 196 36 C 248 42, 278 60, 316 68" fill="none" stroke="var(--flow-accent)" stroke-width="1.6" stroke-opacity="0.85"/>
            <path d="M 18 76 C 84 74, 124 44, 194 51 C 246 56, 276 74, 316 82" fill="none" stroke="var(--flow-accent)" stroke-width="1.8"/>
            <!-- Smooth lower streamline -->
            <path d="M 18 104 C 95 108, 155 118, 222 114 C 266 111, 290 105, 316 106" fill="none" stroke="var(--flow-accent)" stroke-width="1.4" stroke-opacity="0.65"/>
            <!-- Cambered airfoil polygon pitched nose-up -->
            <path d="M 96 86 Q 168 58 266 94 Q 170 84 96 86 Z" fill="var(--paper-front)" stroke="var(--paper-stroke)" stroke-width="1.8"/>
            <!-- Pressure labels -->
            <text x="172" y="46" text-anchor="middle" fill="var(--flow-accent)" font-size="10" font-weight="600">Faster air · Low pressure (−Cp)</text>
            <text x="174" y="130" text-anchor="middle" fill="var(--muted-foreground)" font-size="10">Slower air · Higher pressure (+Cp)</text>
            <text x="276" y="96" fill="var(--muted-foreground)" font-size="9" font-family="monospace">Kutta TE</text>
            <!-- Lift arrow -->
            <line x1="168" y1="74" x2="168" y2="28" stroke="var(--success)" stroke-width="2.2"/>
            <polygon points="168,22 163,31 173,31" fill="var(--success)"/>
            <text x="177" y="34" fill="var(--success)" font-size="10.5" font-weight="700">Lift</text>

            <!-- Divider -->
            <line x1="342" y1="14" x2="342" y2="144" stroke="var(--border)" stroke-width="1" stroke-dasharray="4 4"/>

            <!-- Right: 3D Horseshoe Vortex -->
            <text x="512" y="16" text-anchor="middle" fill="var(--muted-foreground)" font-size="10.5" font-family="monospace">3D WING: HORSESHOE VORTEX LATTICE</text>
            <!-- Swept wing outline -->
            <polygon points="482,42 384,106 436,112 496,98 556,112 608,106 510,42" fill="var(--paper-front)" stroke="var(--paper-stroke)" stroke-width="1.6"/>
            <!-- Bound vortex segment along quarter-chord -->
            <line x1="406" y1="96" x2="496" y2="62" stroke="var(--primary)" stroke-width="2.4"/>
            <line x1="496" y1="62" x2="586" y2="96" stroke="var(--primary)" stroke-width="2.4"/>
            <!-- Trailing vortices to Trefftz plane -->
            <path d="M 406 96 L 406 140" stroke="var(--primary)" stroke-width="1.8" stroke-dasharray="5 3"/>
            <path d="M 586 96 L 586 140" stroke="var(--primary)" stroke-width="1.8" stroke-dasharray="5 3"/>
            <path d="M 454 78 L 454 140" stroke="var(--primary)" stroke-width="1.2" stroke-opacity="0.55" stroke-dasharray="4 3"/>
            <path d="M 538 78 L 538 140" stroke="var(--primary)" stroke-width="1.2" stroke-opacity="0.55" stroke-dasharray="4 3"/>
            <!-- Swirl icons at tips -->
            <path d="M 397 132 A 9 9 0 1 1 413 137" fill="none" stroke="var(--warning)" stroke-width="1.6"/>
            <path d="M 595 132 A 9 9 0 1 0 579 137" fill="none" stroke="var(--warning)" stroke-width="1.6"/>
            <text x="496" y="138" text-anchor="middle" fill="var(--muted-foreground)" font-size="9.5">Trailing vortices → Induced drag</text>
          </svg>
        </figure>

        <details class="rounded-lg bg-[var(--background)] border border-[var(--border)] px-3.5 py-2.5">
          <summary class="flex items-center justify-between text-xs font-semibold text-[var(--primary)]">
            <span>Go deeper: Panel method &amp; 3D Vortex Lattice equations</span>
            <span class="font-mono">▾</span>
          </summary>
          <div class="mt-2.5 space-y-2 text-xs text-[var(--muted-foreground)] leading-relaxed">
            <p>
              <strong>Side Airfoil Slice (2D Hess–Smith Panel Method):</strong> The airfoil perimeter is divided into cosine-clustered straight panels carrying constant source strength <em>q<sub>j</sub></em> and global vortex density <em>γ</em>. Solving a linear system enforces exact impermeability (<strong>V · n = 0</strong>) at every panel midpoint and the <strong>Kutta condition</strong> (<em>V<sub>t,upper</sub> + V<sub>t,lower</sub> = 0</em>) so flow leaves the trailing edge smoothly. Streamlines are traced through the exact velocity field via curvature-adaptive 4th-order Runge–Kutta (RK4), and surface pressure follows Bernoulli's law:
              <code class="px-1.5 py-0.5 rounded bg-[var(--card)] border border-[var(--border)] text-[var(--foreground)]">C<sub>p</sub> = 1 − (V / V<sub>∞</sub>)²</code>.
            </p>
            <p>
              <strong>3D Aircraft (Biot–Savart VLM):</strong> Every wing, tail, canard, keel, and winglet quad is subdivided into 48–96 horseshoe vortex panels (bound leg at local 1/4-chord, collocation point at 3/4-chord). One LU factorization solves six canonical flow states (<em>α, β, p, q, r</em>) via Biot–Savart normal wash. Aerodynamic forces come from Kutta–Joukowski
              <code class="px-1.5 py-0.5 rounded bg-[var(--card)] border border-[var(--border)] text-[var(--foreground)]">dF = ρ Γ (V × l)</code>,
              far-field induced drag is integrated directly in the <strong>Trefftz plane</strong> to obtain Oswald span efficiency <em>e</em> in
              <code class="px-1.5 py-0.5 rounded bg-[var(--card)] border border-[var(--border)] text-[var(--foreground)]">C<sub>Di</sub> = C<sub>L</sub>² / (π AR e)</code>,
              and slender swept deltas add <strong>Polhamus leading-edge vortex lift</strong>.
            </p>
          </div>
        </details>
      </section>

      <!-- 3. Viscosity & Low-Re Paper Airplanes -->
      <section class="space-y-3 pt-4 border-t border-[var(--border)]">
        <div class="flex items-center gap-2">
          <span class="w-6 h-6 rounded-full grid place-items-center text-xs font-mono font-bold shrink-0" style="background:var(--primary);color:var(--primary-foreground)">3</span>
          <h2 class="text-sm sm:text-base font-semibold">Sticky Air: Why Paper Planes Behave Differently Than Jets</h2>
        </div>
        <p class="text-xs sm:text-sm text-[var(--muted-foreground)]">
          Air has friction (viscosity). Because a paper airplane is small and flies slowly (~5–8 m/s), viscous friction is much more noticeable relative to its momentum than on an airliner. Physicists measure this ratio with the <strong>Reynolds number (Re)</strong>: an airliner flies near <em>Re ≈ 10,000,000</em>, whereas a paper plane glides around <em>Re ≈ 20,000–100,000</em>.
        </p>
        <p class="text-xs sm:text-sm text-[var(--muted-foreground)]">
          At low Reynolds numbers, the thin <strong>boundary layer</strong> of air clinging to the paper starts smooth (<em>laminar</em>), can lift off into a tiny recirculating <strong>laminar separation bubble</strong> over the wing, and reattach as chaotic <em>turbulent</em> flow—or burst completely into <strong>stall</strong> at steep angles.
        </p>

        <figure class="p-3 rounded-xl bg-[var(--background)] border border-[var(--border)]">
          <svg viewBox="0 0 680 105" class="w-full h-auto" role="img" aria-label="Boundary layer growth, separation bubble, and turbulent wake">
            <!-- Flat wing top surface -->
            <line x1="40" y1="78" x2="635" y2="78" stroke="var(--paper-stroke)" stroke-width="2.5"/>
            <!-- Laminar BL -->
            <path d="M 40 78 Q 120 62 210 56" fill="none" stroke="var(--flow-accent)" stroke-width="2"/>
            <!-- Separation bubble -->
            <path d="M 210 56 Q 275 34 340 50" fill="none" stroke="var(--warning)" stroke-width="2" stroke-dasharray="4 3"/>
            <ellipse cx="275" cy="64" rx="44" ry="10" fill="none" stroke="var(--warning)" stroke-width="1.3" stroke-opacity="0.7"/>
            <!-- Turbulent BL -->
            <path d="M 340 50 Q 490 36 635 24" fill="none" stroke="var(--error)" stroke-width="2"/>
            <!-- Labels -->
            <text x="122" y="48" text-anchor="middle" fill="var(--flow-accent)" font-size="10.5" font-weight="600">Laminar BL</text>
            <text x="275" y="26" text-anchor="middle" fill="var(--warning)" font-size="10.5" font-weight="600">Separation Bubble (LSB)</text>
            <text x="500" y="22" text-anchor="middle" fill="var(--error)" font-size="10.5" font-weight="600">Turbulent BL → Wake Drag</text>
            <text x="40" y="95" fill="var(--muted-foreground)" font-size="9.5" font-family="monospace">Nose (s = 0)</text>
            <text x="635" y="95" text-anchor="end" fill="var(--muted-foreground)" font-size="9.5" font-family="monospace">Trailing Edge (s = c)</text>
          </svg>
        </figure>

        <details class="rounded-lg bg-[var(--background)] border border-[var(--border)] px-3.5 py-2.5">
          <summary class="flex items-center justify-between text-xs font-semibold text-[var(--primary)]">
            <span>Go deeper: Integral boundary-layer coupling</span>
            <span class="font-mono">▾</span>
          </summary>
          <div class="mt-2.5 space-y-2 text-xs text-[var(--muted-foreground)] leading-relaxed">
            <p>
              Starting from the Hess–Smith leading-edge stagnation point, the background solver marches both upper and lower surfaces with <strong>Thwaites' laminar integral method</strong>
              (<code class="px-1.5 py-0.5 rounded bg-[var(--card)] border border-[var(--border)] text-[var(--foreground)]">θ² = (0.45 ν / U<sub>e</sub>⁶) ∫ U<sub>e</sub>⁵ ds</code>).
              It tests <strong>Michel's transition criterion</strong> and laminar separation (<em>λ ≤ −0.09</em>), applies <strong>Horton's shear-layer length</strong> and <strong>Gaster's bubble-burst criterion</strong> for low-Re bubbles, marches <strong>Head's entrainment + Ludwieg–Tillmann</strong> turbulent skin friction to the trailing edge, and closes wake profile drag with the <strong>Squire–Young formula</strong> plus folded-paper step thickness drag.
            </p>
          </div>
        </details>
      </section>

      <!-- 4. Stability, 6-DOF Flight & Structures -->
      <section class="space-y-3 pt-4 border-t border-[var(--border)]">
        <div class="flex items-center gap-2">
          <span class="w-6 h-6 rounded-full grid place-items-center text-xs font-mono font-bold shrink-0" style="background:var(--primary);color:var(--primary-foreground)">4</span>
          <h2 class="text-sm sm:text-base font-semibold">Why Some Planes Glide Smoothly &amp; Others Flip (Stability &amp; Stress)</h2>
        </div>
        <p class="text-xs sm:text-sm text-[var(--muted-foreground)]">
          Every airplane is a balancing act between two invisible points: the <strong>Center of Gravity (CG)</strong>, where weight pulls down, and the <strong>Neutral Point (NP)</strong>, where extra lift pushes up when the nose bumps upward. If the CG is <em>ahead</em> of the NP (positive <strong>Static Margin</strong>), the plane acts like a dart or weathervane and automatically straightens itself out.
        </p>
        <p class="text-xs sm:text-sm text-[var(--muted-foreground)]">
          If the CG sits <em>behind</em> the NP—just like the real F-117 Nighthawk and forward-swept X-29—any tiny gust pitches it even further until it tumbles. Real stealth jets use fast onboard computers (<strong>Fly-By-Wire</strong>) to keep them level; unaugmented paper versions faithfully show that instability. Likewise, flimsy 60 gsm paper bends or buckles under high airspeed, while stiff balsa wood snaps if root bending stress exceeds its fracture limit.
        </p>

        <figure class="p-3 rounded-xl bg-[var(--background)] border border-[var(--border)]">
          <svg viewBox="0 0 680 118" class="w-full h-auto" role="img" aria-label="Pitch stability comparison: CG ahead of NP vs CG behind NP">
            <!-- Left: Stable -->
            <text x="165" y="16" text-anchor="middle" fill="var(--success)" font-size="10.5" font-weight="700">STABLE: CG AHEAD OF NP (+SM)</text>
            <line x1="46" y1="66" x2="284" y2="66" stroke="var(--paper-stroke)" stroke-width="3" stroke-linecap="round"/>
            <polygon points="42,66 56,60 56,72" fill="var(--paper-stroke)"/>
            <!-- CG -->
            <circle cx="132" cy="66" r="7" fill="var(--primary)"/>
            <text x="132" y="92" text-anchor="middle" fill="var(--primary)" font-size="10" font-weight="700">CG (Balance)</text>
            <!-- NP + restoring lift -->
            <circle cx="204" cy="66" r="6" fill="var(--success)"/>
            <line x1="204" y1="60" x2="204" y2="30" stroke="var(--success)" stroke-width="2.2"/>
            <polygon points="204,24 199,33 209,33" fill="var(--success)"/>
            <text x="204" y="92" text-anchor="middle" fill="var(--success)" font-size="10" font-weight="700">NP (Lift)</text>
            <text x="165" y="110" text-anchor="middle" fill="var(--muted-foreground)" font-size="9.5">Nose bump → lift behind CG pushes nose back down</text>

            <line x1="340" y1="12" x2="340" y2="110" stroke="var(--border)" stroke-width="1" stroke-dasharray="4 4"/>

            <!-- Right: Unstable -->
            <text x="512" y="16" text-anchor="middle" fill="var(--error)" font-size="10.5" font-weight="700">FBW UNSTABLE: CG BEHIND NP (−SM)</text>
            <line x1="396" y1="66" x2="634" y2="66" stroke="var(--paper-stroke)" stroke-width="3" stroke-linecap="round"/>
            <polygon points="392,66 406,60 406,72" fill="var(--paper-stroke)"/>
            <!-- NP ahead -->
            <circle cx="476" cy="66" r="6" fill="var(--error)"/>
            <line x1="476" y1="60" x2="476" y2="30" stroke="var(--error)" stroke-width="2.2"/>
            <polygon points="476,24 471,33 481,33" fill="var(--error)"/>
            <text x="476" y="92" text-anchor="middle" fill="var(--error)" font-size="10" font-weight="700">NP (Lift)</text>
            <!-- CG aft -->
            <circle cx="548" cy="66" r="7" fill="var(--primary)"/>
            <text x="548" y="92" text-anchor="middle" fill="var(--primary)" font-size="10" font-weight="700">CG (Balance)</text>
            <text x="512" y="110" text-anchor="middle" fill="var(--muted-foreground)" font-size="9.5">Nose bump → lift ahead of CG flips nose further up</text>
          </svg>
        </figure>

        <details class="rounded-lg bg-[var(--background)] border border-[var(--border)] px-3.5 py-2.5">
          <summary class="flex items-center justify-between text-xs font-semibold text-[var(--primary)]">
            <span>Go deeper: 6-DOF dynamics, ground effect &amp; wing stress</span>
            <span class="font-mono">▾</span>
          </summary>
          <div class="mt-2.5 space-y-2 text-xs text-[var(--muted-foreground)] leading-relaxed">
            <p>
              <strong>Flight Integration:</strong> Each of the 6 test chambers (including 16× Monte Carlo manufacturing perturbations in <em>Build Tolerance</em>) integrates the full 6-degree-of-freedom Newton–Euler rigid-body equations using <strong>4th-order Runge–Kutta (RK4)</strong> at 10 ms time steps, with unit-quaternion attitude kinematics (zero gimbal lock). Within 0.75 wingspans of the floor, <strong>Wieselsberger ground effect</strong> reduces induced drag by
              <code class="px-1.5 py-0.5 rounded bg-[var(--card)] border border-[var(--border)] text-[var(--foreground)]">(16 h/b)² / (1 + (16 h/b)²)</code>,
              capturing the smooth floor flare of real indoor gliders.
            </p>
            <p>
              <strong>Structural Mechanics:</strong> Wing-root bending moment uses the actual VLM spanwise lift centroid arm and multi-ply paper bending stiffness (<em>I ∝ t<sub>eff</sub>³</em>, boosted by dihedral V-fold geometry). Red isolines rendered on the 3D wings trace structural stress contours as load approaches yield (buckling) or brittle fracture.
            </p>
          </div>
        </details>
      </section>

      <!-- 5. Origami Foldability -->
      <section class="space-y-3 pt-4 border-t border-[var(--border)]">
        <div class="flex items-center gap-2">
          <span class="w-6 h-6 rounded-full grid place-items-center text-xs font-mono font-bold shrink-0" style="background:var(--primary);color:var(--primary-foreground)">5</span>
          <h2 class="text-sm sm:text-base font-semibold">From 3D Aircraft Back to One Uncut Sheet of Paper</h2>
        </div>
        <p class="text-xs sm:text-sm text-[var(--muted-foreground)]">
          Not every 3D shape you sculpt can actually be folded from one flat sheet without scissors or glue. The <strong>Origami Blueprint</strong> checks six geometric and physical laws—including whether your keel, wings, and winglets fit inside the half-sheet width budget, whether the sheet material can crease without snapping, and whether thick multi-layer locks exceed paper foldability. When a design breaks a rule, <strong>Auto-Fix for Origami</strong> computes the minimal deterministic adjustments needed to restore a true single-sheet fold.
        </p>
      </section>

      <!-- 6. Honest Limits & Further Reading -->
      <section class="space-y-3 pt-4 border-t border-[var(--border)]">
        <div class="flex items-center gap-2">
          <span class="w-6 h-6 rounded-full grid place-items-center text-xs font-mono font-bold shrink-0" style="background:var(--primary);color:var(--primary-foreground)">6</span>
          <h2 class="text-sm sm:text-base font-semibold">Honest Limitations &amp; Further Reading</h2>
        </div>
        <p class="text-xs sm:text-sm text-[var(--muted-foreground)]">
          Every physical model makes deliberate simplifications. The badge in the top-right corner (<span class="font-mono text-[var(--foreground)]">±…% est.</span>) updates live to tell you how confident the solver is for the exact plane and view currently on your screen:
        </p>
        <ul class="list-disc pl-5 space-y-1.5 text-xs sm:text-sm text-[var(--muted-foreground)]">
          <li><strong>Attached steady glide (≈ ±6–8%):</strong> 3D VLM + 2D integral boundary layer + RK4 6-DOF match low-Re thin-wing wind-tunnel measurements closely.</li>
          <li><strong>Deep stall &amp; violent gusts (≈ ±20–38%):</strong> Above ~20° angle of attack, airflow separates into unsteady 3D eddies and vortex burst that steady panel methods approximate with empirical post-stall curves.</li>
          <li><strong>Large wing flexing &amp; real-world throws:</strong> Very flimsy paper bends enough to couple back into airflow (two-way fluid–structure interaction), and real hand throws add roughly ±8–12% natural variation from launch angle, speed, and tiny crease asymmetries.</li>
        </ul>

        <div class="p-3 rounded-xl bg-[var(--background)] border border-[var(--border)] space-y-1.5">
          <div class="text-xs font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">Further Reading</div>
          <ul class="space-y-1 text-xs text-[var(--muted-foreground)]">
            <li><strong class="text-[var(--foreground)]">J. D. Anderson</strong>, <em>Introduction to Flight</em> — clear, intuitive aerodynamics from first principles.</li>
            <li><strong class="text-[var(--foreground)]">M. Drela</strong>, <em>Flight Vehicle Aerodynamics</em> (MIT Press) — boundary layers, vortex lattices, and aircraft stability.</li>
            <li><strong class="text-[var(--foreground)]">J. Katz &amp; A. Plotkin</strong>, <em>Low-Speed Aerodynamics</em> — the classic reference on 2D panel methods and 3D VLM.</li>
            <li><strong class="text-[var(--foreground)]">R. J. Lang</strong>, <em>Origami Design Secrets</em> — the mathematics of flat-foldable crease patterns.</li>
          </ul>
        </div>
      </section>
    </div>
  `;
}
