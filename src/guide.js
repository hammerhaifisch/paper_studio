/**
 * Educational guide ("How Paper Studio Works") rendered inside the native modal dialog.
 * Written in plain, clear prose with detailed vector illustrations for both middle/high
 * school students and college/graduate physics and simulation readers.
 */

/** Build the complete educational guide markup with detailed theme-adaptive inline SVG diagrams. */
export function renderSimulationGuide() {
  return `
    <div class="sticky top-0 z-10 bg-[var(--card)] border-b border-[var(--border)] px-5 py-3.5 flex items-center justify-between gap-3">
      <div class="min-w-0">
        <h1 id="guide-title" class="text-base sm:text-lg font-bold tracking-tight">How Paper Studio Works</h1>
        <p class="text-xs text-[var(--muted-foreground)] mt-0.5">Aerodynamics, flight dynamics, structural stress, and origami geometry.</p>
      </div>
      <form method="dialog" class="shrink-0">
        <button type="submit" autofocus class="px-3 py-1.5 text-xs font-medium rounded-lg border border-[var(--border)] bg-[var(--background)] hover:border-[var(--primary)] cursor-pointer">Close</button>
      </form>
    </div>

    <div class="p-5 space-y-6 text-sm leading-relaxed text-[var(--foreground)]">
      <!-- 1. How the Solver Runs -->
      <section class="space-y-3">
        <div class="flex items-center gap-2">
          <span class="w-6 h-6 rounded-full grid place-items-center text-xs font-mono font-bold shrink-0" style="background:var(--primary);color:var(--primary-foreground)">1</span>
          <h2 class="text-sm sm:text-base font-semibold">How the Solver Runs</h2>
        </div>
        <p class="text-xs sm:text-sm text-[var(--muted-foreground)]">
          Full 3D airflow simulations normally take minutes or hours on a workstation. Paper Studio runs entirely in your browser by splitting the math into two stages. While you drag a slider or 3D handle, a lightweight analytical model updates every frame at 60 fps. Roughly 55 milliseconds after you release the control, a background Web Worker runs the full 3D vortex lattice, 2D viscous boundary layer, and six flight-test trajectories, then replaces the preview numbers without freezing the interface.
        </p>

        <figure class="p-3.5 rounded-xl bg-[var(--background)] border border-[var(--border)]">
          <svg viewBox="0 0 760 156" class="w-full h-auto" role="img" aria-label="Two-stage browser simulation pipeline diagram">
            <defs>
              <pattern id="g-grid-1" width="20" height="20" patternUnits="userSpaceOnUse">
                <path d="M 20 0 L 0 0 0 20" fill="none" stroke="var(--grid-line)" stroke-width="0.8"/>
              </pattern>
              <marker id="g-arr" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                <path d="M1 1.5 L8.5 5 L1 8.5 Z" fill="var(--muted-foreground)"/>
              </marker>
              <marker id="g-arr-p" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                <path d="M1 1.5 L8.5 5 L1 8.5 Z" fill="var(--primary)"/>
              </marker>
            </defs>
            <rect x="0" y="0" width="760" height="156" rx="8" fill="url(#g-grid-1)"/>

            <!-- Stage 1 -->
            <rect x="14" y="34" width="146" height="88" rx="10" fill="var(--card)" stroke="var(--border)" stroke-width="1.5"/>
            <text x="87" y="54" text-anchor="middle" fill="var(--primary)" font-size="9.5" font-family="monospace" font-weight="700">GEOMETRY</text>
            <text x="87" y="73" text-anchor="middle" fill="var(--foreground)" font-size="12" font-weight="600">Folded 3D Mesh</text>
            <text x="87" y="92" text-anchor="middle" fill="var(--muted-foreground)" font-size="10">Multi-ply panels,</text>
            <text x="87" y="106" text-anchor="middle" fill="var(--muted-foreground)" font-size="10">mass, CG &amp; stiffness</text>

            <!-- Split arrows -->
            <path d="M 160 66 L 182 66 L 182 40 L 204 40" fill="none" stroke="var(--muted-foreground)" stroke-width="1.4" stroke-dasharray="4 3" marker-end="url(#g-arr)"/>
            <path d="M 160 90 L 182 90 L 182 114 L 204 114" fill="none" stroke="var(--primary)" stroke-width="1.8" marker-end="url(#g-arr-p)"/>

            <!-- Stage 2a: Preview -->
            <rect x="208" y="14" width="166" height="52" rx="9" fill="var(--card)" stroke="var(--border)" stroke-width="1.4" stroke-dasharray="4 3"/>
            <text x="291" y="35" text-anchor="middle" fill="var(--foreground)" font-size="11.5" font-weight="600">Instant Preview (60 fps)</text>
            <text x="291" y="52" text-anchor="middle" fill="var(--muted-foreground)" font-size="9.5">Active while dragging sliders</text>

            <!-- Stage 2b: Worker -->
            <rect x="208" y="80" width="166" height="64" rx="9" fill="var(--card)" stroke="var(--primary)" stroke-width="1.8"/>
            <text x="291" y="99" text-anchor="middle" fill="var(--primary)" font-size="9.5" font-family="monospace" font-weight="700">WEB WORKER (~55 ms)</text>
            <text x="291" y="117" text-anchor="middle" fill="var(--foreground)" font-size="11.5" font-weight="600">3D VLM + 2D Viscous BL</text>
            <text x="291" y="133" text-anchor="middle" fill="var(--muted-foreground)" font-size="9.5">Trefftz drag &amp; Re friction</text>

            <!-- Merge arrows -->
            <path d="M 374 40 L 396 40 L 396 66 L 418 66" fill="none" stroke="var(--muted-foreground)" stroke-width="1.4" stroke-dasharray="4 3" marker-end="url(#g-arr)"/>
            <path d="M 374 114 L 396 114 L 396 90 L 418 90" fill="none" stroke="var(--primary)" stroke-width="1.8" marker-end="url(#g-arr-p)"/>

            <!-- Stage 3 -->
            <rect x="422" y="34" width="150" height="88" rx="10" fill="var(--card)" stroke="var(--border)" stroke-width="1.5"/>
            <text x="497" y="54" text-anchor="middle" fill="var(--primary)" font-size="9.5" font-family="monospace" font-weight="700">FLIGHT SOLVER</text>
            <text x="497" y="73" text-anchor="middle" fill="var(--foreground)" font-size="12" font-weight="600">RK4 6-DOF Suite</text>
            <text x="497" y="92" text-anchor="middle" fill="var(--muted-foreground)" font-size="10">6 wind &amp; gust chambers</text>
            <text x="497" y="106" text-anchor="middle" fill="var(--muted-foreground)" font-size="10">+ floor ground effect</text>

            <!-- Arrow 3->4 -->
            <line x1="572" y1="78" x2="604" y2="78" stroke="var(--primary)" stroke-width="1.8" marker-end="url(#g-arr-p)"/>

            <!-- Stage 4 -->
            <rect x="608" y="34" width="138" height="88" rx="10" fill="var(--card)" stroke="var(--border)" stroke-width="1.5"/>
            <text x="677" y="54" text-anchor="middle" fill="var(--success)" font-size="9.5" font-family="monospace" font-weight="700">OUTPUT</text>
            <text x="677" y="73" text-anchor="middle" fill="var(--foreground)" font-size="12" font-weight="600">Live Telemetry</text>
            <text x="677" y="92" text-anchor="middle" fill="var(--muted-foreground)" font-size="10">Forces, wing stress,</text>
            <text x="677" y="106" text-anchor="middle" fill="var(--muted-foreground)" font-size="10">error bounds &amp; creases</text>
          </svg>
        </figure>
      </section>

      <!-- 2. Lift and Airflow -->
      <section class="space-y-3 pt-4 border-t border-[var(--border)]">
        <div class="flex items-center gap-2">
          <span class="w-6 h-6 rounded-full grid place-items-center text-xs font-mono font-bold shrink-0" style="background:var(--primary);color:var(--primary-foreground)">2</span>
          <h2 class="text-sm sm:text-base font-semibold">Lift and Airflow</h2>
        </div>
        <p class="text-xs sm:text-sm text-[var(--muted-foreground)]">
          Imagine slicing a wing straight from nose to tail and looking at the cut edge from the side. That side-view cross-section is called an <strong>airfoil</strong>, and its front-to-back length is the <strong>chord</strong>. When an airfoil meets oncoming air at a slight upward tilt (its <strong>angle of attack, α</strong>) or curves gently upward (<strong>camber</strong>), it deflects the airstream downward. By Newton's third law, the air pushes the wing upward. Over the curved top surface, air speeds up and its pressure drops, while air underneath moves slower at higher pressure. Adding up those pressure differences across every patch of paper produces lift.
        </p>

        <figure class="p-3.5 rounded-xl bg-[var(--background)] border border-[var(--border)]">
          <svg viewBox="0 0 760 210" class="w-full h-auto" role="img" aria-label="2D panel method pressure distribution and 3D horseshoe vortex lattice">
            <defs>
              <pattern id="g-grid-2" width="18" height="18" patternUnits="userSpaceOnUse">
                <path d="M 18 0 L 0 0 0 18" fill="none" stroke="var(--grid-line)" stroke-width="0.7"/>
              </pattern>
              <marker id="g-arr-g" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                <path d="M1 1.5 L8.5 5 L1 8.5 Z" fill="var(--success)"/>
              </marker>
              <marker id="g-arr-c" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto">
                <path d="M1 1.5 L8.5 5 L1 8.5 Z" fill="var(--flow-accent)"/>
              </marker>
            </defs>
            <rect x="0" y="0" width="760" height="210" rx="8" fill="url(#g-grid-2)"/>

            <!-- Left panel: 2D Hess-Smith Airfoil -->
            <text x="190" y="20" text-anchor="middle" fill="var(--muted-foreground)" font-size="10.5" font-family="monospace" font-weight="600">2D AIRFOIL (HESS-SMITH PANELS)</text>
            <!-- Incoming flow arrows -->
            <line x1="16" y1="84" x2="46" y2="84" stroke="var(--flow-accent)" stroke-width="1.4" marker-end="url(#g-arr-c)"/>
            <line x1="16" y1="112" x2="46" y2="112" stroke="var(--flow-accent)" stroke-width="1.4" marker-end="url(#g-arr-c)"/>
            <line x1="16" y1="140" x2="46" y2="140" stroke="var(--flow-accent)" stroke-width="1.4" marker-end="url(#g-arr-c)"/>
            <text x="18" y="72" fill="var(--flow-accent)" font-size="10" font-family="monospace" font-weight="700">V∞</text>

            <!-- Smooth RK4 streamlines -->
            <path d="M 52 72 C 110 68, 148 34, 218 42 C 278 49, 314 70, 362 82" fill="none" stroke="var(--flow-accent)" stroke-width="1.5" stroke-opacity="0.72"/>
            <path d="M 52 90 C 110 88, 142 52, 214 60 C 276 67, 314 88, 362 100" fill="none" stroke="var(--flow-accent)" stroke-width="1.8" stroke-opacity="0.92"/>
            <path d="M 52 114 C 82 114, 102 112, 114 108" fill="none" stroke="var(--flow-accent)" stroke-width="1.3" stroke-dasharray="3 2"/>
            <path d="M 52 132 C 120 138, 186 154, 258 148 C 304 144, 330 132, 362 134" fill="none" stroke="var(--flow-accent)" stroke-width="1.4" stroke-opacity="0.65"/>
            <path d="M 52 152 C 122 158, 192 172, 266 166 C 310 162, 334 152, 362 154" fill="none" stroke="var(--flow-accent)" stroke-width="1.2" stroke-opacity="0.45"/>

            <!-- Cambered airfoil polygon with panel nodes -->
            <path d="M 114 108 Q 190 66 312 122 Q 198 106 114 108 Z" fill="var(--paper-front)" stroke="var(--paper-stroke)" stroke-width="2"/>
            <!-- Cosine-clustered panel node dots -->
            <circle cx="114" cy="108" r="2.6" fill="var(--warning)"/>
            <circle cx="136" cy="96" r="2.1" fill="var(--primary)"/>
            <circle cx="168" cy="87" r="2.1" fill="var(--primary)"/>
            <circle cx="206" cy="87" r="2.1" fill="var(--primary)"/>
            <circle cx="246" cy="96" r="2.1" fill="var(--primary)"/>
            <circle cx="284" cy="109" r="2.1" fill="var(--primary)"/>
            <circle cx="312" cy="122" r="2.6" fill="var(--success)"/>

            <!-- Surface suction (-Cp) vectors -->
            <line x1="148" y1="92" x2="140" y2="62" stroke="var(--flow-accent)" stroke-width="1.5" marker-end="url(#g-arr-c)"/>
            <line x1="186" y1="86" x2="184" y2="54" stroke="var(--flow-accent)" stroke-width="1.5" marker-end="url(#g-arr-c)"/>
            <line x1="226" y1="91" x2="230" y2="66" stroke="var(--flow-accent)" stroke-width="1.5" marker-end="url(#g-arr-c)"/>
            <line x1="266" y1="103" x2="271" y2="84" stroke="var(--flow-accent)" stroke-width="1.3" marker-end="url(#g-arr-c)"/>

            <!-- Net section lift arrow -->
            <line x1="196" y1="96" x2="196" y2="34" stroke="var(--success)" stroke-width="2.4" marker-end="url(#g-arr-g)"/>
            <text x="205" y="42" fill="var(--success)" font-size="11" font-weight="700">Lift L'</text>

            <!-- Annotations -->
            <text x="112" y="130" text-anchor="middle" fill="var(--warning)" font-size="9.5" font-family="monospace">Stagnation</text>
            <text x="316" y="142" text-anchor="middle" fill="var(--success)" font-size="9.5" font-family="monospace">Kutta TE</text>
            <text x="206" y="192" text-anchor="middle" fill="var(--muted-foreground)" font-size="10">Slower air below (+Cp) pushes up toward low-pressure top (−Cp)</text>

            <!-- Divider -->
            <line x1="382" y1="14" x2="382" y2="196" stroke="var(--border)" stroke-width="1" stroke-dasharray="4 4"/>

            <!-- Right panel: 3D Horseshoe Vortex Lattice -->
            <text x="572" y="20" text-anchor="middle" fill="var(--muted-foreground)" font-size="10.5" font-family="monospace" font-weight="600">3D WING (HORSESHOE VORTEX LATTICE)</text>

            <!-- B-2 style swept flying wing with sawtooth TE -->
            <polygon points="572,38 422,124 460,140 504,114 538,134 572,116 606,134 640,114 684,140 722,124" fill="var(--paper-front)" stroke="var(--paper-stroke)" stroke-width="1.8"/>

            <!-- Lattice panel grid lines -->
            <line x1="572" y1="38" x2="572" y2="116" stroke="var(--border)" stroke-width="1"/>
            <line x1="538" y1="58" x2="538" y2="134" stroke="var(--border)" stroke-width="1"/>
            <line x1="504" y1="77" x2="504" y2="114" stroke="var(--border)" stroke-width="1"/>
            <line x1="462" y1="101" x2="460" y2="140" stroke="var(--border)" stroke-width="1"/>
            <line x1="606" y1="58" x2="606" y2="134" stroke="var(--border)" stroke-width="1"/>
            <line x1="640" y1="77" x2="640" y2="114" stroke="var(--border)" stroke-width="1"/>
            <line x1="682" y1="101" x2="684" y2="140" stroke="var(--border)" stroke-width="1"/>

            <!-- Bound vortices along local 1/4-chord -->
            <polyline points="442,122 572,56 702,122" fill="none" stroke="var(--primary)" stroke-width="2.6" stroke-linejoin="round"/>
            <!-- Collocation points at 3/4-chord -->
            <circle cx="484" cy="116" r="2.4" fill="var(--warning)"/>
            <circle cx="522" cy="108" r="2.4" fill="var(--warning)"/>
            <circle cx="555" cy="96" r="2.4" fill="var(--warning)"/>
            <circle cx="589" cy="96" r="2.4" fill="var(--warning)"/>
            <circle cx="622" cy="108" r="2.4" fill="var(--warning)"/>
            <circle cx="660" cy="116" r="2.4" fill="var(--warning)"/>

            <!-- Trailing vortex filaments to Trefftz plane -->
            <line x1="442" y1="122" x2="442" y2="180" stroke="var(--primary)" stroke-width="2" stroke-dasharray="5 3"/>
            <line x1="504" y1="90" x2="504" y2="178" stroke="var(--primary)" stroke-width="1.2" stroke-opacity="0.55" stroke-dasharray="4 3"/>
            <line x1="538" y1="73" x2="538" y2="178" stroke="var(--primary)" stroke-width="1.2" stroke-opacity="0.55" stroke-dasharray="4 3"/>
            <line x1="606" y1="73" x2="606" y2="178" stroke="var(--primary)" stroke-width="1.2" stroke-opacity="0.55" stroke-dasharray="4 3"/>
            <line x1="640" y1="90" x2="640" y2="178" stroke="var(--primary)" stroke-width="1.2" stroke-opacity="0.55" stroke-dasharray="4 3"/>
            <line x1="702" y1="122" x2="702" y2="180" stroke="var(--primary)" stroke-width="2" stroke-dasharray="5 3"/>

            <!-- Tip vortex roll-up spirals -->
            <path d="M 431 168 A 11 11 0 1 1 450 175" fill="none" stroke="var(--warning)" stroke-width="1.8"/>
            <path d="M 713 168 A 11 11 0 1 0 694 175" fill="none" stroke="var(--warning)" stroke-width="1.8"/>

            <!-- Trefftz plane line -->
            <line x1="416" y1="180" x2="728" y2="180" stroke="var(--muted-foreground)" stroke-width="1" stroke-dasharray="3 3"/>
            <text x="572" y="196" text-anchor="middle" fill="var(--muted-foreground)" font-size="10">Bound 1/4c vortices (blue), 3/4c control pts (amber), Trefftz wake drag</text>
          </svg>
        </figure>

        <details class="rounded-lg bg-[var(--background)] border border-[var(--border)] px-3.5 py-2.5">
          <summary class="flex items-center justify-between text-xs font-semibold text-[var(--primary)]">
            <span>Equations and numerical details</span>
            <span class="font-mono">▾</span>
          </summary>
          <div class="mt-2.5 space-y-2 text-xs text-[var(--muted-foreground)] leading-relaxed">
            <p>
              <strong>2D Airfoil (Hess-Smith Panel Method):</strong> The airfoil contour is split into cosine-clustered panels with constant source strength <em>q<sub>j</sub></em> and global vortex density <em>γ</em>. Solving the linear system enforces zero normal flow (<strong>V · n = 0</strong>) at every panel midpoint plus the <strong>Kutta condition</strong> (<em>V<sub>t,upper</sub> + V<sub>t,lower</sub> = 0</em>) at the trailing edge. Streamlines are integrated with curvature-adaptive 4th-order Runge-Kutta (RK4), and local pressure comes from Bernoulli's equation:
              <code class="px-1.5 py-0.5 rounded bg-[var(--card)] border border-[var(--border)] text-[var(--foreground)]">C<sub>p</sub> = 1 − (V / V<sub>∞</sub>)²</code>.
            </p>
            <p>
              <strong>3D Aircraft (Biot-Savart VLM):</strong> Every wing, tail, canard, keel, and winglet panel is divided into 48 to 96 horseshoe vortices (bound filament at 1/4-chord, normal-wash collocation at 3/4-chord). One LU factorization solves six canonical flow states (<em>α = 0, α, β, p, q, r</em>). Forces follow Kutta-Joukowski
              <code class="px-1.5 py-0.5 rounded bg-[var(--card)] border border-[var(--border)] text-[var(--foreground)]">dF = ρ Γ (V × l)</code>,
              far-field induced drag is integrated in the <strong>Trefftz plane</strong> to compute Oswald efficiency <em>e</em> in
              <code class="px-1.5 py-0.5 rounded bg-[var(--card)] border border-[var(--border)] text-[var(--foreground)]">C<sub>Di</sub> = C<sub>L</sub>² / (π AR e)</code>,
              and sharp swept deltas add <strong>Polhamus leading-edge vortex lift</strong>.
            </p>
          </div>
        </details>
      </section>

      <!-- 3. Air Friction and Low-Speed Flow -->
      <section class="space-y-3 pt-4 border-t border-[var(--border)]">
        <div class="flex items-center gap-2">
          <span class="w-6 h-6 rounded-full grid place-items-center text-xs font-mono font-bold shrink-0" style="background:var(--primary);color:var(--primary-foreground)">3</span>
          <h2 class="text-sm sm:text-base font-semibold">Air Friction and Low-Speed Flow</h2>
        </div>
        <p class="text-xs sm:text-sm text-[var(--muted-foreground)]">
          Air has viscosity, so molecules right against the paper stick to the surface and slow down the air immediately above them. This thin slowed layer is the <strong>boundary layer</strong>. Because a paper plane is small and glides slowly (roughly 5 to 8 m/s), viscous friction matters much more than it does on a commercial jet. Engineers capture that scale with the <strong>Reynolds number (Re)</strong>: an airliner flies near <em>Re ≈ 10,000,000</em>, while a paper glider operates between <em>Re ≈ 20,000</em> and <em>100,000</em>.
        </p>
        <p class="text-xs sm:text-sm text-[var(--muted-foreground)]">
          At paper-plane Reynolds numbers, smooth <em>laminar</em> air often lifts off the upper wing surface into a tiny recirculating pocket called a <strong>laminar separation bubble</strong> before reattaching as chaotic <em>turbulent</em> flow. Pitch the nose too steep and that bubble bursts open, causing the wing to stall and drag to spike.
        </p>

        <figure class="p-3.5 rounded-xl bg-[var(--background)] border border-[var(--border)]">
          <svg viewBox="0 0 760 154" class="w-full h-auto" role="img" aria-label="Boundary layer velocity profiles, laminar separation bubble, and turbulent wake">
            <defs>
              <pattern id="g-grid-3" width="18" height="18" patternUnits="userSpaceOnUse">
                <path d="M 18 0 L 0 0 0 18" fill="none" stroke="var(--grid-line)" stroke-width="0.7"/>
              </pattern>
            </defs>
            <rect x="0" y="0" width="760" height="154" rx="8" fill="url(#g-grid-3)"/>

            <!-- Wing top wall -->
            <rect x="34" y="114" width="692" height="8" rx="2" fill="var(--paper-front)" stroke="var(--paper-stroke)" stroke-width="1.5"/>

            <!-- Boundary layer outer edge -->
            <path d="M 34 114 Q 130 92 240 84" fill="none" stroke="var(--flow-accent)" stroke-width="2.2"/>
            <path d="M 240 84 Q 320 52 402 74" fill="none" stroke="var(--warning)" stroke-width="2.2" stroke-dasharray="5 3"/>
            <path d="M 402 74 Q 560 52 726 30" fill="none" stroke="var(--error)" stroke-width="2.2"/>

            <!-- Laminar velocity profile u(y) at x = 140 -->
            <line x1="140" y1="114" x2="140" y2="88" stroke="var(--muted-foreground)" stroke-width="1"/>
            <path d="M 140 114 Q 160 102 174 88" fill="none" stroke="var(--flow-accent)" stroke-width="1.8"/>
            <line x1="140" y1="104" x2="156" y2="104" stroke="var(--flow-accent)" stroke-width="1.2"/>
            <line x1="140" y1="95" x2="168" y2="95" stroke="var(--flow-accent)" stroke-width="1.2"/>
            <line x1="140" y1="88" x2="174" y2="88" stroke="var(--flow-accent)" stroke-width="1.2"/>

            <!-- Recirculation inside separation bubble -->
            <ellipse cx="320" cy="96" rx="64" ry="13" fill="var(--warning)" fill-opacity="0.10" stroke="var(--warning)" stroke-width="1.3" stroke-dasharray="3 2"/>
            <path d="M 288 92 Q 320 84 352 92" fill="none" stroke="var(--warning)" stroke-width="1.3"/>
            <path d="M 352 100 Q 320 107 288 100" fill="none" stroke="var(--warning)" stroke-width="1.3"/>
            <polygon points="355,93 347,89 349,96" fill="var(--warning)"/>
            <polygon points="285,99 293,96 291,103" fill="var(--warning)"/>

            <!-- Fuller turbulent velocity profile u(y) at x = 560 -->
            <line x1="560" y1="114" x2="560" y2="50" stroke="var(--muted-foreground)" stroke-width="1"/>
            <path d="M 560 114 Q 588 110 598 84 Q 604 66 608 50" fill="none" stroke="var(--error)" stroke-width="1.8"/>
            <line x1="560" y1="102" x2="588" y2="102" stroke="var(--error)" stroke-width="1.2"/>
            <line x1="560" y1="84" x2="598" y2="84" stroke="var(--error)" stroke-width="1.2"/>
            <line x1="560" y1="66" x2="604" y2="66" stroke="var(--error)" stroke-width="1.2"/>
            <line x1="560" y1="50" x2="608" y2="50" stroke="var(--error)" stroke-width="1.2"/>

            <!-- Region labels -->
            <text x="140" y="64" text-anchor="middle" fill="var(--flow-accent)" font-size="11" font-weight="600">Laminar BL</text>
            <text x="140" y="77" text-anchor="middle" fill="var(--muted-foreground)" font-size="9.5">Smooth u(y) profile</text>

            <text x="320" y="34" text-anchor="middle" fill="var(--warning)" font-size="11" font-weight="600">Separation Bubble (LSB)</text>
            <text x="320" y="47" text-anchor="middle" fill="var(--muted-foreground)" font-size="9.5">Reverses near wall, transitions</text>

            <text x="580" y="24" text-anchor="middle" fill="var(--error)" font-size="11" font-weight="600">Turbulent BL &amp; Wake Drag</text>
            <text x="580" y="37" text-anchor="middle" fill="var(--muted-foreground)" font-size="9.5">Fuller profile, higher wall shear</text>

            <text x="36" y="139" fill="var(--muted-foreground)" font-size="10" font-family="monospace">Leading Edge (s = 0)</text>
            <text x="320" y="139" text-anchor="middle" fill="var(--muted-foreground)" font-size="10" font-family="monospace">Re ≈ 20k to 100k</text>
            <text x="724" y="139" text-anchor="end" fill="var(--muted-foreground)" font-size="10" font-family="monospace">Trailing Edge (s = c)</text>
          </svg>
        </figure>

        <details class="rounded-lg bg-[var(--background)] border border-[var(--border)] px-3.5 py-2.5">
          <summary class="flex items-center justify-between text-xs font-semibold text-[var(--primary)]">
            <span>Boundary-layer equations</span>
            <span class="font-mono">▾</span>
          </summary>
          <div class="mt-2.5 space-y-2 text-xs text-[var(--muted-foreground)] leading-relaxed">
            <p>
              Starting from the Hess-Smith stagnation point, the background solver marches upper and lower surfaces with <strong>Thwaites' laminar integral method</strong>:
              <code class="px-1.5 py-0.5 rounded bg-[var(--card)] border border-[var(--border)] text-[var(--foreground)]">θ² = (0.45 ν / U<sub>e</sub>⁶) ∫ U<sub>e</sub>⁵ ds</code>.
              It checks <strong>Michel's transition criterion</strong> and laminar separation (<em>λ ≤ −0.09</em>), applies <strong>Horton's shear-layer transition length</strong> and <strong>Gaster's bubble-burst criterion</strong> for low-Re separation bubbles, marches <strong>Head's entrainment and Ludwieg-Tillmann</strong> turbulent skin friction to the trailing edge, and closes profile drag using the <strong>Squire-Young formula</strong> plus folded-paper nose step drag.
            </p>
          </div>
        </details>
      </section>

      <!-- 4. Balance, Stability, and Wing Stress -->
      <section class="space-y-3 pt-4 border-t border-[var(--border)]">
        <div class="flex items-center gap-2">
          <span class="w-6 h-6 rounded-full grid place-items-center text-xs font-mono font-bold shrink-0" style="background:var(--primary);color:var(--primary-foreground)">4</span>
          <h2 class="text-sm sm:text-base font-semibold">Balance, Stability, and Wing Stress</h2>
        </div>
        <p class="text-xs sm:text-sm text-[var(--muted-foreground)]">
          Stable flight depends on two balance points along the fuselage: the <strong>Center of Gravity (CG)</strong> where gravity pulls down, and the <strong>Neutral Point (NP)</strong> where extra lift acts when the nose pitches up. When the CG sits ahead of the NP (positive <strong>Static Margin</strong>), an upward bump creates extra lift behind the CG that pushes the nose right back to level, just like feathers on an arrow.
        </p>
        <p class="text-xs sm:text-sm text-[var(--muted-foreground)]">
          Place the CG behind the NP, as on the real F-117 Nighthawk or forward-swept X-29, and any small disturbance pitches the nose even further until the plane flips. Real stealth aircraft rely on flight computers (<strong>Fly-By-Wire</strong>) to correct those motions dozens of times per second. Without a computer, a folded paper version tumbles or yaw-diverges. Paper thickness also governs structural limits: light 60 gsm paper bends or buckles at high tunnel speeds, while stiff balsa wood cracks suddenly once root bending stress exceeds its fracture strength.
        </p>

        <figure class="p-3.5 rounded-xl bg-[var(--background)] border border-[var(--border)]">
          <svg viewBox="0 0 760 166" class="w-full h-auto" role="img" aria-label="Pitch stability comparison showing CG ahead of NP versus CG behind NP">
            <defs>
              <pattern id="g-grid-4" width="18" height="18" patternUnits="userSpaceOnUse">
                <path d="M 18 0 L 0 0 0 18" fill="none" stroke="var(--grid-line)" stroke-width="0.7"/>
              </pattern>
              <marker id="g-arr-r" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                <path d="M1 1.5 L8.5 5 L1 8.5 Z" fill="var(--error)"/>
              </marker>
            </defs>
            <rect x="0" y="0" width="760" height="166" rx="8" fill="url(#g-grid-4)"/>

            <!-- Left: Stable Glider -->
            <text x="188" y="20" text-anchor="middle" fill="var(--success)" font-size="11" font-family="monospace" font-weight="700">STABLE: CG AHEAD OF NP (+SM)</text>
            <!-- Side-view dart silhouette -->
            <polygon points="44,86 322,74 322,86 210,104 44,86" fill="var(--paper-front)" stroke="var(--paper-stroke)" stroke-width="1.6"/>
            <line x1="44" y1="86" x2="322" y2="86" stroke="var(--paper-stroke)" stroke-width="1.4"/>
            <!-- CG + Weight down -->
            <circle cx="144" cy="86" r="6.5" fill="var(--primary)"/>
            <line x1="144" y1="93" x2="144" y2="128" stroke="var(--primary)" stroke-width="2" marker-end="url(#g-arr-p)"/>
            <text x="144" y="143" text-anchor="middle" fill="var(--primary)" font-size="10" font-weight="700">CG (Weight)</text>
            <!-- NP + Restoring Lift up -->
            <circle cx="228" cy="86" r="6" fill="var(--success)"/>
            <line x1="228" y1="79" x2="228" y2="40" stroke="var(--success)" stroke-width="2.2" marker-end="url(#g-arr-g)"/>
            <text x="236" y="47" fill="var(--success)" font-size="10" font-weight="700">ΔLift at NP</text>
            <!-- Restoring nose-down arc -->
            <path d="M 90 66 A 48 48 0 0 0 80 96" fill="none" stroke="var(--success)" stroke-width="1.8" marker-end="url(#g-arr-g)"/>
            <text x="188" y="158" text-anchor="middle" fill="var(--muted-foreground)" font-size="9.5">Lift behind CG creates a restoring nose-down torque</text>

            <line x1="380" y1="14" x2="380" y2="154" stroke="var(--border)" stroke-width="1" stroke-dasharray="4 4"/>

            <!-- Right: Unstable FBW -->
            <text x="572" y="20" text-anchor="middle" fill="var(--error)" font-size="11" font-family="monospace" font-weight="700">UNSTABLE (FBW): CG BEHIND NP (−SM)</text>
            <!-- Side-view stealth silhouette -->
            <polygon points="428,86 706,74 706,86 594,104 428,86" fill="var(--paper-front)" stroke="var(--paper-stroke)" stroke-width="1.6"/>
            <line x1="428" y1="86" x2="706" y2="86" stroke="var(--paper-stroke)" stroke-width="1.4"/>
            <!-- NP ahead + Lift up -->
            <circle cx="520" cy="86" r="6" fill="var(--error)"/>
            <line x1="520" y1="79" x2="520" y2="40" stroke="var(--error)" stroke-width="2.2" marker-end="url(#g-arr-r)"/>
            <text x="528" y="47" fill="var(--error)" font-size="10" font-weight="700">ΔLift at NP</text>
            <!-- CG aft + Weight down -->
            <circle cx="604" cy="86" r="6.5" fill="var(--primary)"/>
            <line x1="604" y1="93" x2="604" y2="128" stroke="var(--primary)" stroke-width="2" marker-end="url(#g-arr-p)"/>
            <text x="604" y="143" text-anchor="middle" fill="var(--primary)" font-size="10" font-weight="700">CG (Weight)</text>
            <!-- Divergent nose-up arc -->
            <path d="M 464 96 A 48 48 0 0 1 474 64" fill="none" stroke="var(--error)" stroke-width="1.8" marker-end="url(#g-arr-r)"/>
            <text x="572" y="158" text-anchor="middle" fill="var(--muted-foreground)" font-size="9.5">Lift ahead of CG amplifies pitch-up without FBW</text>
          </svg>
        </figure>

        <details class="rounded-lg bg-[var(--background)] border border-[var(--border)] px-3.5 py-2.5">
          <summary class="flex items-center justify-between text-xs font-semibold text-[var(--primary)]">
            <span>6-DOF dynamics, ground effect, and stress equations</span>
            <span class="font-mono">▾</span>
          </summary>
          <div class="mt-2.5 space-y-2 text-xs text-[var(--muted-foreground)] leading-relaxed">
            <p>
              <strong>Flight Integration:</strong> Each chamber in Test Flight (including 16 Monte Carlo build variations in <em>Build Tolerance</em>) integrates the 6-degree-of-freedom Newton-Euler rigid-body equations using <strong>4th-order Runge-Kutta (RK4)</strong> at 10 ms time steps, with unit quaternions to avoid gimbal lock. Below 0.75 wingspans altitude, <strong>Wieselsberger ground effect</strong> scales induced drag by
              <code class="px-1.5 py-0.5 rounded bg-[var(--card)] border border-[var(--border)] text-[var(--foreground)]">(16 h/b)² / (1 + (16 h/b)²)</code>,
              reproducing the floor cushion flare of indoor paper planes.
            </p>
            <p>
              <strong>Balance &amp; Lateral Stability:</strong> For origami aircraft, total mass and longitudinal CG are integrated directly across the simulated folded-paper polygons (excluding scissor-trimmed offcuts). The 3D VLM evaluates lateral-directional derivatives (<em>C<sub>lβ</sub></em>, <em>C<sub>nβ</sub></em>) at cruise angle of attack, with panel-scale wake-core regularization between separate horizontal surfaces (such as canard wakes passing over the main wing) while keeping winglet and fin corner junctions sharp.
            </p>
            <p>
              <strong>Wing Stress:</strong> Root bending stress combines the 3D VLM spanwise lift arm with multi-ply section inertia (<em>I ∝ t<sub>eff</sub>³</em>), stiffened by dihedral V-folds, curved wing camber shells, and raised dorsal canopy ridges. Red contour isolines appear on the 3D wing as bending stress approaches the sheet's yield or fracture limit.
            </p>
          </div>
        </details>
      </section>

      <!-- 5. Origami Foldability -->
      <section class="space-y-3 pt-4 border-t border-[var(--border)]">
        <div class="flex items-center gap-2">
          <span class="w-6 h-6 rounded-full grid place-items-center text-xs font-mono font-bold shrink-0" style="background:var(--primary);color:var(--primary-foreground)">5</span>
          <h2 class="text-sm sm:text-base font-semibold">Origami Foldability</h2>
        </div>
        <p class="text-xs sm:text-sm text-[var(--muted-foreground)]">
          Sculpting a 3D shape does not automatically mean it can be folded from one uncut rectangle of paper. The <strong>Origami</strong> tab checks geometric and material constraints: half-sheet width budget (keel + wing span + winglet), sheet ductility, stacked nose layer thickness, maximum foldable camber, minimum crease flap width, and trailing-edge feasibility. When a constraint fails, <strong>Auto-Fix for Origami</strong> computes the minimal deterministic adjustments needed for a foldable single-sheet design.
        </p>
      </section>

      <!-- 6. Limitations & Further Reading -->
      <section class="space-y-3 pt-4 border-t border-[var(--border)]">
        <div class="flex items-center gap-2">
          <span class="w-6 h-6 rounded-full grid place-items-center text-xs font-mono font-bold shrink-0" style="background:var(--primary);color:var(--primary-foreground)">6</span>
          <h2 class="text-sm sm:text-base font-semibold">Limitations</h2>
        </div>
        <p class="text-xs sm:text-sm text-[var(--muted-foreground)]">
          Every physical model trades some detail for speed. The error badge in the top-right corner (<span class="font-mono text-[var(--foreground)]">±…% est.</span>) updates for the exact aircraft, angle of attack, and active view on screen:
        </p>
        <ul class="list-disc pl-5 space-y-1.5 text-xs sm:text-sm text-[var(--muted-foreground)]">
          <li><strong>Steady attached flight (about ±6% to ±8%):</strong> 3D VLM, 2D integral boundary layers, and RK4 6-DOF agree closely with low-Re thin-wing wind-tunnel measurements.</li>
          <li><strong>Deep stall and strong gusts (about ±20% to ±38%):</strong> Above roughly 20° angle of attack, separated 3D vortices and unsteady shedding exceed steady panel theory and fall back on empirical post-stall curves.</li>
          <li><strong>Large wing deflection and hand-launch scatter:</strong> Very thin paper can twist enough to feed back into the airflow (two-way fluid-structure coupling), and real hand throws add roughly ±8% to ±12% variation from release speed, launch pitch, and minor crease asymmetry.</li>
        </ul>

        <div class="p-3 rounded-xl bg-[var(--background)] border border-[var(--border)] space-y-1.5">
          <div class="text-xs font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">Further Reading</div>
          <ul class="space-y-1 text-xs text-[var(--muted-foreground)]">
            <li><strong class="text-[var(--foreground)]">J. D. Anderson</strong>, <em>Introduction to Flight</em>: accessible introduction to lift, drag, and flight stability.</li>
            <li><strong class="text-[var(--foreground)]">M. Drela</strong>, <em>Flight Vehicle Aerodynamics</em> (MIT Press): boundary layers, vortex lattices, and aircraft dynamics.</li>
            <li><strong class="text-[var(--foreground)]">J. Katz &amp; A. Plotkin</strong>, <em>Low-Speed Aerodynamics</em>: standard reference for 2D panel methods and 3D VLM.</li>
            <li><strong class="text-[var(--foreground)]">R. J. Lang</strong>, <em>Origami Design Secrets</em>: mathematical theory of flat-foldable crease patterns.</li>
          </ul>
        </div>
      </section>
    </div>
  `;
}
