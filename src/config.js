/**
 * Single source of truth for physical constants, sheet dimensions, material mechanics,
 * parameter bounds, slider schemas, origami foldability limits, and aircraft presets.
 */

export const RHO = 1.225;       // Sea-level air density [kg/m^3]
export const NU = 1.5e-5;       // Air kinematic viscosity [m^2/s]
export const GRAVITY = 9.80665; // Standard gravity [m/s^2]
export const DEG = Math.PI / 180;

export const SHEETS = Object.freeze({
  a4:     Object.freeze({ id: 'a4',     label: 'A4 Sheet',  widthMm: 210.0, lengthMm: 297.0 }),
  letter: Object.freeze({ id: 'letter', label: 'US Letter', widthMm: 215.9, lengthMm: 279.4 }),
});

/**
 * Sheet materials spanning ductile papers (elastic flex -> crease buckling)
 * and rigid brittle materials (low flex -> sudden fracture).
 */
export const MATERIALS = Object.freeze({
  tissue60:     Object.freeze({ id: 'tissue60',     name: '60 gsm Tissue Paper', optionLabel: '60 gsm Tissue Paper (Very Flimsy)', gsm: 60,  thickMm: 0.075, youngsGPa: 1.5,  limitMPa: 2.6,  brittle: false, foldable: true,  trait: 'Very Flimsy · Bends',  rgb: [0.96, 0.95, 0.91] }),
  office80:     Object.freeze({ id: 'office80',     name: '80 gsm Office Paper', optionLabel: '80 gsm Office Paper (Balanced)',    gsm: 80,  thickMm: 0.102, youngsGPa: 3.4,  limitMPa: 8.2,  brittle: false, foldable: true,  trait: 'Ductile · Bends',      rgb: [0.95, 0.93, 0.88] }),
  heavy120:     Object.freeze({ id: 'heavy120',     name: '120 gsm Bristol',     optionLabel: '120 gsm Bristol Paper (Crisp)',     gsm: 120, thickMm: 0.155, youngsGPa: 4.6,  limitMPa: 11.5, brittle: false, foldable: true,  trait: 'Crisp · Low Flex',     rgb: [0.92, 0.90, 0.85] }),
  cardstock220: Object.freeze({ id: 'cardstock220', name: '220 gsm Cardstock',   optionLabel: '220 gsm Cardstock (Stiff · Tears)', gsm: 220, thickMm: 0.28,  youngsGPa: 5.6,  limitMPa: 11.2, brittle: true,  foldable: true,  trait: 'Stiff · Tears/Cracks', rgb: [0.87, 0.83, 0.75] }),
  balsa:        Object.freeze({ id: 'balsa',        name: '0.8 mm Balsa Wood',   optionLabel: '0.8 mm Balsa Wood (Brittle · Cracks)', gsm: 115, thickMm: 0.75, youngsGPa: 4.1, limitMPa: 4.8,  brittle: true,  foldable: false, trait: 'Brittle · Cracks',     rgb: [0.86, 0.74, 0.56] }),
  carbon:       Object.freeze({ id: 'carbon',       name: 'Rigid Composite',     optionLabel: '0.35 mm Rigid Composite (Brittle)', gsm: 155, thickMm: 0.34,  youngsGPa: 17.5, limitMPa: 9.5,  brittle: true,  foldable: false, trait: 'Ultra-Stiff · Cracks', rgb: [0.30, 0.34, 0.40] }),
});

export function getSheet(sheetId) {
  const sheet = SHEETS[sheetId];
  if (!sheet) throw new Error(`Unknown sheet size: "${sheetId}"`);
  return sheet;
}

export function getMaterial(materialId) {
  const mat = MATERIALS[materialId];
  if (!mat) throw new Error(`Unknown material: "${materialId}"`);
  return mat;
}

/** Shared physical & geometric constraints enforced by both buildOrigamiReport and autoFixOrigami. */
export const ORIGAMI_LIMITS = Object.freeze({
  maxStackMm: 2.25,       // Practical flat-crease thickness ceiling (Gallivan bound)
  maxCamberPct: 4.2,      // Developable paper curvature ceiling (Gauss K = 0)
  autoFixCamberPct: 4.0,  // Safe target below maxCamberPct
  minFoldMm: 4.0,         // Minimum hand-foldable crease tab width
  autoFixFoldMm: 6.0,     // Comfortable target when fixing sub-4 mm folds
  maxNoseSawSum: 0.84,    // Max sum of nose fold depth + 0.26 * trailing sawtooth
  autoFixNoseSawSum: 0.80,
  widthToleranceMm: 0.5,  // Allowance before flagging sheet-width violation
  autoFixMarginMm: 2.0,   // Clearance margin targeted by the auto-fix solver
  inboardTailFactor: 0.55,// Fraction of canted twin-tail height drawn from half-sheet width
});

/** Canonical parameter ranges shared by sliders, 3D sculpt handles, and geometry compilation. */
export const PARAM_BOUNDS = Object.freeze({
  origami: Object.freeze({
    wing_span_ratio:   [0.36, 0.95],
    sweep_deg:         [-35, 74],
    nose_fold_ratio:   [0.20, 0.70],
    nose_lock_layers:  [0, 4],
    camber_pct:        [-1, 6],
    keel_depth_mm:     [0, 34],
    dihedral_deg:      [-8, 20],
    winglet_height_mm: [0, 30],
    winglet_cant_deg:  [-25, 48],
    elevator_deg:      [-10, 14],
    trailing_sawtooth: [0, 1],
    canard_ratio:      [0, 0.45],
  }),
  sandbox: Object.freeze({
    wingspan_mm:       [110, 340],
    root_chord_mm:     [65, 280],
    tip_chord_mm:      [20, 150],
    sweep_deg:         [-35, 72],
    camber_pct:        [-1, 7],
    dihedral_deg:      [-10, 22],
    tail_span_mm:      [0, 130],
    fin_height_mm:     [0, 50],
    winglet_height_mm: [0, 32],
    elevator_deg:      [-10, 14],
    ballast_grams:     [0, 8],
    ballast_x_pct:     [4, 65],
  }),
});

export const ORIGAMI_SLIDERS = Object.freeze({
  primary: [
    { key: 'wing_span_ratio',  label: 'Wing Span',        unit: '%',   min: 36,  max: 95, step: 1,   get: (s) => Math.round(s.origami.wing_span_ratio * 100), set: (s, v) => { s.origami.wing_span_ratio = v / 100; } },
    { key: 'sweep_deg',        label: 'Sweep Angle',      unit: '°',   min: -35, max: 74, step: 1,   get: (s) => s.origami.sweep_deg,                        set: (s, v) => { s.origami.sweep_deg = v; } },
    { key: 'nose_fold_ratio',  label: 'Nose Fold Depth',  unit: '%',   min: 20,  max: 70, step: 1,   get: (s) => Math.round(s.origami.nose_fold_ratio * 100), set: (s, v) => { s.origami.nose_fold_ratio = v / 100; } },
    { key: 'nose_lock_layers', label: 'Nose Lock Layers', unit: '×',   min: 0,   max: 4,  step: 1,   get: (s) => s.origami.nose_lock_layers,                 set: (s, v) => { s.origami.nose_lock_layers = Math.round(v); } },
    { key: 'camber_pct',       label: 'Wing Camber',      unit: '%',   min: -1,  max: 6,  step: 0.2, get: (s) => Number(s.origami.camber_pct.toFixed(1)),     set: (s, v) => { s.origami.camber_pct = v; } },
  ],
  trim: [
    { key: 'keel_depth_mm',     label: 'Keel Depth',       unit: ' mm', min: 0,   max: 34,  step: 1,   get: (s) => s.origami.keel_depth_mm,                      set: (s, v) => { s.origami.keel_depth_mm = v; } },
    { key: 'dihedral_deg',      label: 'Dihedral',         unit: '°',   min: -8,  max: 20,  step: 0.5, get: (s) => s.origami.dihedral_deg,                       set: (s, v) => { s.origami.dihedral_deg = v; } },
    { key: 'winglet_height_mm', label: 'Winglets / V-Tail',unit: ' mm', min: 0,   max: 30,  step: 1,   get: (s) => s.origami.winglet_height_mm,                  set: (s, v) => { s.origami.winglet_height_mm = v; } },
    { key: 'elevator_deg',      label: 'TE Reflex Trim',   unit: '°',   min: -10, max: 14,  step: 0.5, get: (s) => s.origami.elevator_deg,                       set: (s, v) => { s.origami.elevator_deg = v; } },
    { key: 'trailing_sawtooth', label: 'Stealth Sawtooth', unit: '%',   min: 0,   max: 100, step: 5,   get: (s) => Math.round(s.origami.trailing_sawtooth * 100), set: (s, v) => { s.origami.trailing_sawtooth = v / 100; } },
  ],
});

export const SANDBOX_SLIDERS = Object.freeze({
  primary: [
    { key: 'wingspan_mm',   label: 'Wingspan',       unit: ' mm', min: 110, max: 340, step: 2,   get: (s) => s.sandbox.wingspan_mm,                     set: (s, v) => { s.sandbox.wingspan_mm = v; } },
    { key: 'root_chord_mm', label: 'Root Chord',     unit: ' mm', min: 65,  max: 280, step: 2,   get: (s) => s.sandbox.root_chord_mm,                   set: (s, v) => { s.sandbox.root_chord_mm = v; } },
    { key: 'tip_chord_mm',  label: 'Tip Chord',      unit: ' mm', min: 20,  max: 150, step: 2,   get: (s) => s.sandbox.tip_chord_mm,                    set: (s, v) => { s.sandbox.tip_chord_mm = v; } },
    { key: 'sb_sweep',      label: 'Sweep',          unit: '°',   min: -35, max: 72,  step: 1,   get: (s) => s.sandbox.sweep_deg,                       set: (s, v) => { s.sandbox.sweep_deg = v; } },
    { key: 'sb_camber',     label: 'Airfoil Camber', unit: '%',   min: -1,  max: 7,   step: 0.2, get: (s) => Number(s.sandbox.camber_pct.toFixed(1)),    set: (s, v) => { s.sandbox.camber_pct = v; } },
  ],
  trim: [
    { key: 'sb_dihed',      label: 'Dihedral',        unit: '°',   min: -10, max: 22,  step: 0.5, get: (s) => s.sandbox.dihedral_deg,   set: (s, v) => { s.sandbox.dihedral_deg = v; } },
    { key: 'tail_span_mm',  label: 'Horizontal Tail', unit: ' mm', min: 0,   max: 130, step: 4,   get: (s) => s.sandbox.tail_span_mm,   set: (s, v) => { s.sandbox.tail_span_mm = v; } },
    { key: 'fin_height_mm', label: 'Vertical Fin',    unit: ' mm', min: 0,   max: 50,  step: 2,   get: (s) => s.sandbox.fin_height_mm,  set: (s, v) => { s.sandbox.fin_height_mm = v; } },
    { key: 'sb_elev',       label: 'Elevator Trim',   unit: '°',   min: -10, max: 14,  step: 0.5, get: (s) => s.sandbox.elevator_deg,   set: (s, v) => { s.sandbox.elevator_deg = v; } },
    { key: 'ballast_grams', label: 'Nose Ballast',    unit: ' g',  min: 0,   max: 8,   step: 0.2, get: (s) => s.sandbox.ballast_grams,  set: (s, v) => { s.sandbox.ballast_grams = v; } },
  ],
});

/** Baseline 3D Sandbox parameters used when switching an origami preset into freeform 3D mode. */
export const DEFAULT_SANDBOX_SPEC = Object.freeze({
  wingspan_mm: 215,
  root_chord_mm: 215,
  tip_chord_mm: 55,
  sweep_deg: 46,
  dihedral_deg: 6.5,
  camber_pct: 2.5,
  tail_span_mm: 0,
  fin_height_mm: 22,
  winglet_height_mm: 12,
  elevator_deg: 5.5,
  ballast_grams: 1.6,
  ballast_x_pct: 16,
});

export const CHAMBER_IDS = Object.freeze([
  'calm_glide',
  'headwind',
  'tailwind',
  'crosswind_gust',
  'launch_turn',
  'build_tolerance',
]);

export const DEFAULT_STUDIO_ORBIT = Object.freeze({ theta: 0.68, phi: 1.08, radius: 0.48 });
export const DEFAULT_CHAMBER_ORBIT = Object.freeze({ theta: 1.75, phi: 1.18, distMul: 1.0 });

/** Fourteen aircraft presets spanning classic paper gliders, supersonic/stealth jets, forward-swept FBW, spaceplane, and 3D sandbox. */
export const PRESETS = Object.freeze([
  {
    id: 'nakamura_lock',
    name: 'Nakamura Lock (All-Rounder)',
    cat: 'Classic',
    catCol: '#2563eb',
    mat: 'office80',
    mode: 'origami',
    fbw: null,
    tagline: 'Multi-layer locked nose & broad wings — forgiving, wind-steady classic.',
    origami: { family: 'nakamura', nose_fold_ratio: 0.36, nose_lock_layers: 3, wing_span_ratio: 0.68, sweep_deg: 54, keel_depth_mm: 20, dihedral_deg: 8.5, winglet_height_mm: 11, winglet_cant_deg: 0, elevator_deg: 6.2, camber_pct: 1.6, canard_ratio: 0, trailing_sawtooth: 0, landmark_snap: true },
  },
  {
    id: 'classic_dart',
    name: 'Classic Dart (Balanced)',
    cat: 'Classic',
    catCol: '#2563eb',
    mat: 'office80',
    mode: 'origami',
    fbw: null,
    tagline: 'Crisp 5-step spear dart with deep V-keel and fast straight glide.',
    origami: { family: 'dart', nose_fold_ratio: 0.50, nose_lock_layers: 1, wing_span_ratio: 0.56, sweep_deg: 68, keel_depth_mm: 24, dihedral_deg: 7.5, winglet_height_mm: 0, winglet_cant_deg: 0, elevator_deg: 5.2, camber_pct: 1.0, canard_ratio: 0, trailing_sawtooth: 0, landmark_snap: true },
  },
  {
    id: 'distance_glider',
    name: 'Suzanne Distance Glider',
    cat: 'Glider',
    catCol: '#16a34a',
    mat: 'heavy120',
    mode: 'origami',
    fbw: null,
    tagline: 'World-record-style nose-weighted glider for maximum calm-air distance.',
    origami: { family: 'glider', nose_fold_ratio: 0.42, nose_lock_layers: 4, wing_span_ratio: 0.68, sweep_deg: 52, keel_depth_mm: 18, dihedral_deg: 6.5, winglet_height_mm: 9, winglet_cant_deg: 5, elevator_deg: 6.4, camber_pct: 1.4, canard_ratio: 0, trailing_sawtooth: 0, landmark_snap: true },
  },
  {
    id: 'sky_king',
    name: 'Sky King Floater (60 gsm Demo)',
    cat: 'Glider',
    catCol: '#16a34a',
    mat: 'tissue60',
    mode: 'origami',
    fbw: null,
    tagline: 'Wide low-loading floater — increase airspeed to inspect 60 gsm wing flex and stress isolines.',
    origami: { family: 'floater', nose_fold_ratio: 0.28, nose_lock_layers: 3, wing_span_ratio: 0.71, sweep_deg: 38, keel_depth_mm: 18, dihedral_deg: 10.5, winglet_height_mm: 12, winglet_cant_deg: 0, elevator_deg: 8.8, camber_pct: 2.6, canard_ratio: 0, trailing_sawtooth: 0, landmark_snap: true },
  },
  {
    id: 'canard_wing',
    name: 'Canard Dart (Agile)',
    cat: 'Agile',
    catCol: '#0891b2',
    mat: 'office80',
    mode: 'origami',
    fbw: null,
    tagline: 'Forward canard foreplane adds lively pitch authority & crisp turns.',
    origami: { family: 'canard', nose_fold_ratio: 0.34, nose_lock_layers: 3, wing_span_ratio: 0.64, sweep_deg: 58, keel_depth_mm: 20, dihedral_deg: 7.5, winglet_height_mm: 12, winglet_cant_deg: 8, elevator_deg: 5.4, camber_pct: 1.1, canard_ratio: 0.28, trailing_sawtooth: 0, landmark_snap: true },
  },
  {
    id: 'concorde_delta',
    name: 'Concorde Ogival Delta',
    cat: 'Supersonic',
    catCol: '#7c3aed',
    mat: 'heavy120',
    mode: 'origami',
    fbw: null,
    tagline: 'Slender S-curved ogival double-delta, needle droop nose & tall dorsal fin.',
    origami: { family: 'concorde', nose_fold_ratio: 0.56, nose_lock_layers: 2, wing_span_ratio: 0.48, sweep_deg: 70, keel_depth_mm: 24, dihedral_deg: 4.5, winglet_height_mm: 0, winglet_cant_deg: 0, elevator_deg: 5.8, camber_pct: 0.8, canard_ratio: 0, trailing_sawtooth: 0.14, landmark_snap: true },
  },
  {
    id: 'sr71_blackbird',
    name: 'SR-71 Blackbird (Mach 3 · Chine)',
    cat: 'Supersonic',
    catCol: '#4f46e5',
    mat: 'heavy120',
    mode: 'origami',
    fbw: null,
    tagline: 'Blended fuselage chines, 60° delta wings, twin J58 nacelles & inward-canted rudders.',
    origami: { family: 'sr71', nose_fold_ratio: 0.46, nose_lock_layers: 2, wing_span_ratio: 0.60, sweep_deg: 60, keel_depth_mm: 16, dihedral_deg: 2.5, winglet_height_mm: 16, winglet_cant_deg: -15, elevator_deg: 5.4, camber_pct: 0.6, canard_ratio: 0, trailing_sawtooth: 0.12, landmark_snap: true },
  },
  {
    id: 'eurofighter_typhoon',
    name: 'Eurofighter Typhoon (Canard Delta)',
    cat: 'Fighter',
    catCol: '#ea580c',
    mat: 'heavy120',
    mode: 'origami',
    fbw: null,
    tagline: '53° cropped delta wings, close-coupled forward canards & tall single vertical tail.',
    origami: { family: 'typhoon', nose_fold_ratio: 0.40, nose_lock_layers: 2, wing_span_ratio: 0.66, sweep_deg: 53, keel_depth_mm: 16, dihedral_deg: 3.0, winglet_height_mm: 0, winglet_cant_deg: 0, elevator_deg: 5.2, camber_pct: 0.9, canard_ratio: 0.34, trailing_sawtooth: 0, landmark_snap: true },
  },
  {
    id: 'f22_raptor',
    name: 'F-22 Raptor (Twin-Tail Stealth)',
    cat: 'Fighter',
    catCol: '#ea580c',
    mat: 'heavy120',
    mode: 'origami',
    fbw: 'Real F-22A pairs 42° clipped-tip diamond wings, aft horizontal stabilators, and twin 27.5° outward-canted vertical tails.',
    tagline: '42° clipped diamond wings, aft stabilators & twin outward-canted stealth tails.',
    origami: { family: 'f22', nose_fold_ratio: 0.42, nose_lock_layers: 2, wing_span_ratio: 0.68, sweep_deg: 42, keel_depth_mm: 14, dihedral_deg: 3.5, winglet_height_mm: 18, winglet_cant_deg: 27.5, elevator_deg: 5.0, camber_pct: 0.6, canard_ratio: 0, trailing_sawtooth: 0.38, landmark_snap: true },
  },
  {
    id: 'f117_nighthawk',
    name: 'F-117 Nighthawk (Stealth · FBW)',
    cat: 'Stealth FBW',
    catCol: '#dc2626',
    mat: 'heavy120',
    mode: 'origami',
    fbw: "Real F-117A ('Wobblin' Goblin') uses flat triangular stealth facets, 67.5° swept arrow wings, a notched W-chevron trailing edge, and outward butterfly V-tails with quad-redundant FBW.",
    tagline: 'Faceted triangular pyramid fuselage, 67.5° arrow wings, W-notch tail & butterfly V-tail.',
    origami: { family: 'f117', nose_fold_ratio: 0.30, nose_lock_layers: 0, wing_span_ratio: 0.66, sweep_deg: 67.5, keel_depth_mm: 6, dihedral_deg: -2.0, winglet_height_mm: 22, winglet_cant_deg: 36, elevator_deg: -1.0, camber_pct: 0.0, canard_ratio: 0, trailing_sawtooth: 0.85, landmark_snap: true },
  },
  {
    id: 'b2_spirit',
    name: 'B-2 Spirit (Tailless · FBW)',
    cat: 'Stealth FBW',
    catCol: '#dc2626',
    mat: 'heavy120',
    mode: 'origami',
    fbw: 'Real B-2A Spirit has 33° swept flying wings (2.4:1 span-to-length), a parallel double-W sawtooth trailing edge, and zero vertical tail (split-drag FBW rudders). Unaugmented it yaw-diverges while remaining foldable.',
    tagline: '33° tailless flying wing with parallel ±33° double-W sawtooth trailing edge.',
    origami: { family: 'b2', nose_fold_ratio: 0.28, nose_lock_layers: 1, wing_span_ratio: 0.90, sweep_deg: 33, keel_depth_mm: 0, dihedral_deg: 0, winglet_height_mm: 0, winglet_cant_deg: 0, elevator_deg: 1.5, camber_pct: 0.5, canard_ratio: 0, trailing_sawtooth: 0.95, landmark_snap: true },
  },
  {
    id: 'x29_forward',
    name: 'Grumman X-29 (Forward-Swept · FBW)',
    cat: 'Experimental FBW',
    catCol: '#dc2626',
    mat: 'heavy120',
    mode: 'origami',
    fbw: 'Real Grumman X-29 used -30° forward-swept aeroelastic composite wings + close-coupled canards with ~35% static pitch instability, flown continuously by triple-redundant digital FBW.',
    tagline: '-30° forward-swept wings, close-coupled canards, aft strakes & tall vertical fin.',
    origami: { family: 'x29', nose_fold_ratio: 0.34, nose_lock_layers: 0, wing_span_ratio: 0.62, sweep_deg: -30, keel_depth_mm: 14, dihedral_deg: 2.0, winglet_height_mm: 0, winglet_cant_deg: 0, elevator_deg: 1.0, camber_pct: 0.8, canard_ratio: 0.36, trailing_sawtooth: 0, landmark_snap: true },
  },
  {
    id: 'space_shuttle',
    name: 'Space Shuttle Orbiter (Double-Delta)',
    cat: 'Spaceplane',
    catCol: '#0284c7',
    mat: 'heavy120',
    mode: 'origami',
    fbw: null,
    tagline: 'Blunt hypersonic nose, 81°/45° double-delta wings & tall 45° vertical tail — authentic low-L/D glide.',
    origami: { family: 'shuttle', nose_fold_ratio: 0.36, nose_lock_layers: 3, wing_span_ratio: 0.64, sweep_deg: 45, keel_depth_mm: 16, dihedral_deg: 3.5, winglet_height_mm: 0, winglet_cant_deg: 0, elevator_deg: 6.5, camber_pct: 0.6, canard_ratio: 0, trailing_sawtooth: 0, landmark_snap: true },
  },
  {
    id: 'balsa_glider',
    name: 'Balsa T-Tail Sailplane (Brittle)',
    cat: '3D Sandbox',
    catCol: '#b45309',
    mat: 'balsa',
    mode: 'sandbox',
    fbw: null,
    tagline: 'High-aspect cambered balsa T-tail sailplane — increase airspeed to test brittle cracking, or use Auto-Fix to convert to foldable origami.',
    origami: { family: 'glider', nose_fold_ratio: 0.40, nose_lock_layers: 3, wing_span_ratio: 0.70, sweep_deg: 24, keel_depth_mm: 18, dihedral_deg: 8.0, winglet_height_mm: 12, winglet_cant_deg: 0, elevator_deg: 5.5, camber_pct: 3.4, canard_ratio: 0, trailing_sawtooth: 0, landmark_snap: true },
    sandbox: { wingspan_mm: 320, root_chord_mm: 78, tip_chord_mm: 40, sweep_deg: 8, dihedral_deg: 8.0, camber_pct: 4.5, tail_span_mm: 112, fin_height_mm: 34, winglet_height_mm: 0, elevator_deg: 4.0, ballast_grams: 8.5, ballast_x_pct: 2 },
  },
]);

export function getPreset(presetId) {
  const preset = PRESETS.find((p) => p.id === presetId);
  if (!preset) throw new Error(`Unknown aircraft preset: "${presetId}"`);
  return preset;
}
