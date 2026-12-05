import type { GalaxyShape, GalaxyView } from '@vault/shared';

/**
 * Galaxies made of graph nodes. The login and setup screens show one of easter eggs – films, series, games,
 * studies, school subjects and IT, grouped in clusters (a hub per theme) – the vault graph one of the
 * server's vaults, folders and notes. Pure and seeded, so a galaxy is the same on every visit. Its form
 * (spiral, barred spiral, irregular, elliptical, ring) decides where hubs, notes and the dust go.
 */

/** What a node stands for in the vault graph (a click opens it). */
export interface GalaxyRef {
  kind: 'server' | 'vault' | 'folder' | 'file';
  vaultId?: string;
  path?: string;
}

export interface GalaxyNode {
  id: number;
  /** Stable identity across rebuilds (vault graph): matches nodes of an old and a new galaxy for the transitions. */
  key?: string;
  label: string;
  cluster: number;
  hub: boolean;
  /** Orbit in galaxy coordinates: radius (0…1) and angle (rad) at t = 0. */
  r: number;
  theta: number;
  /** Dot radius in px (at zoom 1). */
  size: number;
  /** Colour family: 0 core (warm), 1 arm (accent), 2 blue, 3 pink. */
  tone: 0 | 1 | 2 | 3;
  /** Phase of the slight shimmer. */
  phase: number;
  ref?: GalaxyRef;
  /** A folder of the vault graph (its name shows earlier than the notes'). */
  folder?: boolean;
}

export interface Galaxy {
  nodes: GalaxyNode[];
  edges: [number, number][];
  /** The strands: links from hub to hub (along an arm, or towards the core), from the inside out (also in `edges`). */
  strands: { from: number; to: number; arm: number }[];
  /** Stars without labels that make up the arms, spurs and the core (r, theta, size, alpha, colour family). */
  dust: { r: number; theta: number; size: number; alpha: number; tone: GalaxyNode['tone'] }[];
  /** Soft clouds along the arms (light mode): size is the radius as a share of the galaxy radius. */
  nebula: { r: number; theta: number; size: number; alpha: number; tone: GalaxyNode['tone']; arm: number }[];
  /** Angular speeds (rad/s) of the bulge (r < CORE_R) and of the disk: each turns as one piece. */
  speeds: { core: number; disk: number };
}

/** An entry of a cluster with its own structure (vault graph): `parent` is the index of the entry it hangs on. */
export interface GalaxyItem {
  label: string;
  /** Stable identity (vault graph): its position comes from it, so other entries don't move it. */
  key?: string;
  ref?: GalaxyRef;
  parent?: number;
  /** A folder: a bigger dot. */
  folder?: boolean;
}

export interface GalaxyOptions {
  shape?: GalaxyShape;
  /** Clusters; the first entry of each is its hub, the first cluster the core. Default: the easter eggs. */
  clusters?: (string | GalaxyItem)[][];
  /**
   * Explicit structure (vault graph): entries link to their parent only, every hub to the core, plus `extraEdges`
   * ([cluster, entry] pairs). Otherwise notes link at random, like notes that mention each other.
   */
  explicit?: boolean;
  extraEdges?: [[number, number], [number, number]][];
  /**
   * Explicit only: how strongly clusters belong together ([cluster a, cluster b, weight]). Linked clusters are
   * placed next to each other (a chain along one arm); without it they keep their order.
   */
  affinity?: [number, number, number][];
  /** Nothing but the core (vault graph without vaults): warm dust in the bulge, a few accent stars round it, no clouds. */
  coreOnly?: boolean;
  /** Number of soft clouds (light mode); default 220. */
  nebula?: number;
}
/**
 * Themes: the first entry is the hub. The first cluster forms the core; the others go round the arms from
 * the inside out (cluster c sits on arm (c - 1) % ARMS), so neighbours in this list end up on different arms.
 */
export const GALAXY_CLUSTERS: string[][] = [
  ['Vault', 'Second Brain', 'Zettelkasten', 'Daily Note', 'Inbox', 'Ideen', 'Projekte', 'Archiv', 'Homelab', 'Unraid', 'Canvas', 'Backlinks'],
  ['Star Wars', 'Todesstern – Baupläne', 'Kessel-Flug in 12 Parsec', 'Order 66', 'Möge die Macht mit dir sein', 'Tatooine – Reiseführer', 'Yodas Grammatik', 'Lichtschwert-Wartung', 'Hoth – Packliste'],
  ['K-Pop', 'ENHYPEN – Bite Me', 'ILLIT – Magnetic', 'TWICE – TT', 'NewJeans – Super Shy', 'aespa – Supernova', 'LE SSERAFIM – Antifragile', 'IVE – Love Dive', 'Stray Kids – Maniac', 'Comeback-Kalender', 'Fanchant üben', 'Photocards tauschen', 'Lightstick laden'],
  ['Mittelerde', 'Zweites Frühstück', 'Der Eine Ring', 'Mordor – Anreise zu Fuß', 'Elbisch – Vokabeln', 'Lembas-Rezept', 'Du kommst nicht vorbei!', 'Bruchtal – Wochenende'],
  ['IT', 'localhost', 'Hello World', 'Merge-Konflikt', 'It works on my machine', 'Es war DNS', 'Tabs vs. Spaces', 'Docker Compose', 'Regex-Spickzettel', "418 I'm a teapot", 'Aus- und wieder einschalten', 'git blame', 'sudo make me a sandwich'],
  ['Hogwarts', 'Zaubertränke – Hausaufgaben', 'Quidditch-Taktik', 'Gleis 9¾', 'Karte des Rumtreibers', 'Patronus üben', 'Wingardium Leviosa'],
  ['Runeterra', 'Piltover & Zaun', 'Jinx – Pow-Pow', 'Vi – Handschuhe', 'Hextech', 'Schimmer', 'Baron Nashor', 'Ward setzen!', 'Teemo – Pilze', 'Yasuo 0/10', 'Elo-Hölle', 'Get Jinxed'],
  ['Resident Evil', 'Jill Sandwich', 'T-Virus', 'Raccoon City – Stadtplan', 'Kräuter mischen', 'Schreibmaschine – Speicherpunkt', 'S.T.A.R.S.', 'Nemesis', 'Lady Dimitrescu – Maße', 'Umbrella Corp.'],
  ['Enterprise – Logbuch', 'Oberste Direktive', 'Warp-Antrieb', 'Kobayashi Maru', 'Klingonisch für Anfänger', 'Beam me up'],
  ['Rusty Lake', 'Cube Escape', 'Mr. Crow', 'Der schwarze Würfel', 'Laura Vanderboom', 'Paradox', 'Hotel – Zimmer 4', 'Roots', 'Samsara', 'The White Door'],
  ['Per Anhalter durch die Galaxis', '42', 'Handtuch nicht vergessen', 'Babelfisch', 'Deep Thought', 'Marvins Laune'],
  ['Avengers', 'Infinity-Steine', 'Wakanda Forever', 'Shawarma danach', 'Mjölnir – Gewicht'],
  ['Hyrule', 'Master-Schwert', '900 Krog-Samen', "It's dangerous to go alone", 'Triforce', 'Mario Kart – Abkürzungen'],
  ['Pokédex', 'Schnapp sie dir alle', 'Pikachu', 'Team Rocket – Pläne', 'Professor Eich', 'Arenaorden'],
  ['Serien', 'Say my name', 'Los Pollos Hermanos', 'Dunder Mifflin – Papier', 'Upside Down', 'Winter is coming', 'Central Perk', 'Bazinga', 'Legen… wait for it… där'],
  ['Filme', 'Rote oder blaue Pille', '1,21 Gigawatt', 'Jurassic Park – Zaun prüfen', 'Inception – Traumebenen', 'Who you gonna call?', 'To infinity and beyond', 'Hakuna Matata'],
  ['Studium', 'Informatik B.Sc.', 'Maschinenbau', 'Medizin – Physikum', 'BWL', 'Psychologie', 'Jura – Staatsexamen', 'Lehramt', 'Architektur', 'Elektrotechnik', 'Wirtschaftsinformatik'],
  ['Schule', 'Mathe LK', 'Gedichtanalyse', 'Englisch – Vokabeln', 'Physik – Formelsammlung', 'Periodensystem', 'Zellatmung', 'Geschichte – Zeitstrahl', 'Latein – Deklinationen', 'Erdkunde'],
  ['Mathe & Physik', 'Satz des Pythagoras', 'Eulersche Identität', 'Schrödingers Katze', 'E = mc²', 'Fourier-Transformation', 'P = NP?', 'Riemann-Vermutung'],
  ['Games', 'The cake is a lie', 'Konami-Code', 'Redstone-Schaltung', 'Half-Life 3', 'Do a barrel roll', 'Tetris-Weltrekord'],
  ['Science-Fiction', 'TARDIS', 'Allons-y', 'Stargate – Adressen', 'Serenity', 'Die drei Gesetze der Robotik'],
  ['Bücher', '1984', 'Der kleine Prinz', 'Momo – Zeitdiebe', 'Die unendliche Geschichte', 'Der Hobbit'],
];

/** Seed from a string (FNV-1a). */
export function hashSeed(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

/** Small seeded random generator (mulberry32). */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const ARMS = 5;
/** Winding of the arms: angle grows with ln(r). */
const PITCH = 2.6;
/** Radius of the bulge: inside it everything turns a bit faster (as one piece, like the disk outside). */
export const CORE_R = 0.14;

/** Angle of an arm at radius r (0…1). */
export function armAngle(arm: number, r: number): number {
  return (arm / ARMS) * Math.PI * 2 + PITCH * Math.log(Math.max(r, 0.04) / 0.04) * 0.55;
}

/** Base speed: one turn in five minutes. */
const BASE_SPEED = (Math.PI * 2) / 300;

type Rnd = () => number;
interface Placed {
  r: number;
  theta: number;
}

/** Where a form puts hubs, notes, dust and clouds. */
interface Layout {
  /** Number of arms the hubs are chained along (0: hubs link towards the core). */
  arms: number;
  /** Arm of cluster c (≥ 1), -1 without arms. */
  armOf(c: number): number;
  hub(c: number, clusters: number): Placed;
  member(hub: Placed, c: number, rnd: Rnd, gauss: Rnd, spread: number): Placed;
  /** Called once before the dust (may use the generator, e.g. for spurs). */
  prepare(rnd: Rnd): void;
  dust(rnd: Rnd, gauss: Rnd): Placed;
  cloud(i: number, rnd: Rnd, gauss: Rnd): Placed & { arm: number };
  /** Colour family of a cloud on an arm. */
  cloudTone(arm: number): GalaxyNode['tone'];
  speeds: { core: number; disk: number };
}

const polar = (x: number, y: number): Placed => ({ r: Math.hypot(x, y), theta: Math.atan2(y, x) });
/** Keeps a point inside the galaxy (r ≤ max). */
const clampR = (p: Placed, max = 1.1): Placed => (p.r > max ? { r: max - (p.r - max) * 0.1, theta: p.theta } : p);
const ARM_TONES = [1, 2, 3, 1, 2] as const;

function spiralLayout(): Layout {
  let spurs: { arm: number; r: number; len: number; side: number }[] = [];
  return {
    arms: ARMS,
    armOf: (c) => (c - 1) % ARMS,
    hub: (c, clusters) => {
      const r = 0.2 + 0.72 * ((c - 1) / Math.max(1, clusters - 2));
      return { r, theta: armAngle((c - 1) % ARMS, r) };
    },
    member: (hub, c, rnd, gauss, spread) => {
      // Spread along the arm more than across it.
      const along = gauss() * 0.045 * spread;
      const r = Math.max(CORE_R + 0.01, hub.r + along);
      return { r, theta: armAngle((c - 1) % ARMS, r) + gauss() * 0.08 * spread };
    },
    prepare: (rnd) => {
      // Spurs: short feathers that branch off the arms and wind less, so they drift away from them.
      spurs = Array.from({ length: 18 }, () => ({ arm: Math.floor(rnd() * ARMS), r: 0.22 + rnd() * 0.66, len: 0.08 + rnd() * 0.14, side: rnd() < 0.5 ? -1 : 1 }));
    },
    dust: (rnd, gauss) => {
      const kind = rnd();
      if (kind < 0.2) {
        // Dense, warm bulge in the middle.
        return { r: Math.abs(gauss()) * 0.08, theta: rnd() * Math.PI * 2 };
      }
      if (kind < 0.76) {
        // Along an arm, spreading out towards the rim.
        const r = 0.06 + Math.pow(rnd(), 0.8) * 1.0;
        return { r, theta: armAngle(Math.floor(rnd() * ARMS), r) + gauss() * (0.05 + 0.07 * r) };
      }
      if (kind < 0.9) {
        const s = spurs[Math.floor(rnd() * spurs.length)];
        const along = rnd() * s.len;
        return { r: s.r + along, theta: armAngle(s.arm, s.r) + s.side * along * 0.9 + gauss() * 0.025 };
      }
      // Thin halo between the arms.
      return { r: Math.pow(rnd(), 0.6) * 1.1, theta: rnd() * Math.PI * 2 };
    },
    cloud: (i, rnd, gauss) => {
      const arm = i % ARMS;
      const r = 0.15 + Math.pow(rnd(), 0.9) * 0.8;
      return { r, theta: armAngle(arm, r) + gauss() * (0.04 + 0.05 * r), arm };
    },
    // One colour per arm: clouds of different colours on top of each other turn grey on a light page.
    cloudTone: (arm) => ARM_TONES[arm % 5],
    speeds: { core: BASE_SPEED * 1.3, disk: BASE_SPEED },
  };
}

/** Half length of the bar of the barred spiral. */
export const BAR = 0.28;

/** Angle of an arm of the barred spiral: straight along the bar, winding from its ends. */
export function barredAngle(arm: number, r: number): number {
  return arm * Math.PI + (r <= BAR ? 0 : 1.9 * Math.log(r / BAR));
}

function barredLayout(): Layout {
  return {
    arms: 2,
    armOf: (c) => (c - 1) % 2,
    hub: (c, clusters) => {
      const perArm = Math.ceil((clusters - 1) / 2);
      const j = Math.floor((c - 1) / 2);
      const r = 0.34 + 0.6 * (j / Math.max(1, perArm - 1));
      return { r, theta: barredAngle((c - 1) % 2, r) };
    },
    member: (hub, c, rnd, gauss, spread) => {
      const r = Math.max(CORE_R + 0.01, hub.r + gauss() * 0.045 * spread);
      return { r, theta: barredAngle((c - 1) % 2, r) + gauss() * 0.08 * spread };
    },
    prepare: () => {},
    dust: (rnd, gauss) => {
      const kind = rnd();
      if (kind < 0.16) return { r: Math.abs(gauss()) * 0.07, theta: rnd() * Math.PI * 2 };
      // The bar: a dense, narrow band of old stars straight through the core.
      if (kind < 0.4) return polar((rnd() * 2 - 1) * BAR * 1.08, gauss() * 0.028);
      if (kind < 0.88) {
        const r = BAR * 0.9 + Math.pow(rnd(), 0.85) * (1.02 - BAR);
        return { r, theta: barredAngle(rnd() < 0.5 ? 0 : 1, r) + gauss() * (0.05 + 0.08 * r) };
      }
      return { r: Math.pow(rnd(), 0.6) * 1.1, theta: rnd() * Math.PI * 2 };
    },
    cloud: (i, rnd, gauss) => {
      const arm = i % 2;
      const r = BAR + Math.pow(rnd(), 0.9) * 0.68;
      return { r, theta: barredAngle(arm, r) + gauss() * (0.04 + 0.05 * r), arm };
    },
    cloudTone: (arm) => (arm ? 2 : 1),
    // Bar and disk turn together, so the bar stays straight.
    speeds: { core: BASE_SPEED, disk: BASE_SPEED },
  };
}

function ellipticalLayout(): Layout {
  return {
    arms: 0,
    armOf: () => -1,
    hub: (c, clusters) => {
      // Golden-angle spiral: evenly spread over the disk, from the inside out.
      const f = (c - 1) / Math.max(1, clusters - 2);
      return { r: 0.24 + 0.66 * Math.sqrt(f), theta: (c - 1) * 2.399963 + 0.5 };
    },
    member: (hub, _c, _rnd, gauss, spread) => {
      const x = hub.r * Math.cos(hub.theta) + gauss() * 0.05 * spread;
      const y = hub.r * Math.sin(hub.theta) + gauss() * 0.05 * spread;
      const p = clampR(polar(x, y));
      return p.r < CORE_R + 0.01 ? { r: CORE_R + 0.01, theta: p.theta } : p;
    },
    prepare: () => {},
    // Smooth, without structure: dense in the middle, thinning out towards the rim.
    dust: (rnd) => clampR({ r: Math.sqrt(-2 * Math.log(1 - rnd() * 0.995)) * 0.27, theta: rnd() * Math.PI * 2 }),
    cloud: (i, rnd) => ({ r: 0.08 + Math.pow(rnd(), 1.3) * 0.62, theta: rnd() * Math.PI * 2, arm: i % 5 }),
    cloudTone: (arm) => (arm % 2 ? 0 : 1),
    speeds: { core: BASE_SPEED * 0.8, disk: BASE_SPEED * 0.8 },
  };
}

function irregularLayout(seed: number): Layout {
  // Clumps of stars from their own generator: the same for every count of clusters.
  const lr = seeded(seed * 7 + 3);
  const clumps = Array.from({ length: 6 }, (_, i) => {
    const a = (i / 6) * Math.PI * 2 + lr() * 0.9;
    const d = 0.25 + lr() * 0.5;
    return { x: Math.cos(a) * d * 1.15, y: Math.sin(a) * d * 0.85, s: 0.07 + lr() * 0.09 };
  });
  const hubs = new Map<number, Placed>();
  const lgauss = () => Math.sqrt(-2 * Math.log(Math.max(lr(), 1e-9))) * Math.cos(2 * Math.PI * lr());
  return {
    arms: 0,
    armOf: () => -1,
    hub: (c) => {
      let p = hubs.get(c);
      if (!p) {
        const k = clumps[(c - 1) % clumps.length];
        p = clampR(polar(k.x + lgauss() * k.s * 0.9, k.y + lgauss() * k.s * 0.9), 1);
        if (p.r < CORE_R + 0.05) p = { r: CORE_R + 0.05, theta: p.theta };
        hubs.set(c, p);
      }
      return p;
    },
    member: (hub, _c, _rnd, gauss, spread) => {
      const p = clampR(polar(hub.r * Math.cos(hub.theta) + gauss() * 0.05 * spread, hub.r * Math.sin(hub.theta) + gauss() * 0.05 * spread));
      return p.r < CORE_R + 0.01 ? { r: CORE_R + 0.01, theta: p.theta } : p;
    },
    prepare: () => {},
    dust: (rnd, gauss) => {
      const kind = rnd();
      if (kind < 0.12) return { r: Math.abs(gauss()) * 0.07, theta: rnd() * Math.PI * 2 };
      if (kind < 0.72) {
        const k = clumps[Math.floor(rnd() * clumps.length)];
        return clampR(polar(k.x + gauss() * k.s, k.y + gauss() * k.s));
      }
      // A lopsided, diffuse cloud round everything.
      return clampR(polar(gauss() * 0.42 + 0.06, gauss() * 0.3 - 0.04));
    },
    cloud: (i, rnd, gauss) => {
      const k = clumps[i % clumps.length];
      return { ...clampR(polar(k.x + gauss() * k.s * 1.2, k.y + gauss() * k.s * 1.2)), arm: i % clumps.length };
    },
    cloudTone: (arm) => ARM_TONES[arm % 5],
    speeds: { core: BASE_SPEED * 0.7, disk: BASE_SPEED * 0.6 },
  };
}

/** Radius of the ring of the ring galaxy. */
export const RING = 0.78;

function ringLayout(seed: number): Layout {
  const lr = seeded(seed * 5 + 1);
  return {
    arms: 0,
    armOf: () => -1,
    hub: (c, clusters) => ({ r: RING + (lr() - 0.5) * 0.05, theta: ((c - 1) / Math.max(1, clusters - 1)) * Math.PI * 2 + 0.3 }),
    member: (hub, _c, _rnd, gauss, spread) => ({ r: Math.max(0.5, Math.min(1.05, hub.r + gauss() * 0.035 * spread)), theta: hub.theta + gauss() * 0.07 * spread }),
    prepare: () => {},
    dust: (rnd, gauss) => {
      const kind = rnd();
      // A round, bright core, an almost empty gap and the ring of young stars.
      if (kind < 0.3) return { r: Math.abs(gauss()) * 0.09, theta: rnd() * Math.PI * 2 };
      if (kind < 0.9) return { r: Math.max(0.55, RING + gauss() * 0.045), theta: rnd() * Math.PI * 2 };
      if (kind < 0.95) return { r: 0.2 + rnd() * 0.35, theta: rnd() * Math.PI * 2 };
      return { r: Math.pow(rnd(), 0.5) * 1.1, theta: rnd() * Math.PI * 2 };
    },
    cloud: (i, rnd, gauss) => ({ r: RING + gauss() * 0.03, theta: rnd() * Math.PI * 2, arm: i % 5 }),
    cloudTone: (arm) => ARM_TONES[arm % 5],
    speeds: { core: BASE_SPEED * 1.3, disk: BASE_SPEED },
  };
}

function layoutFor(shape: GalaxyShape, seed: number): Layout {
  switch (shape) {
    case 'barred':
      return barredLayout();
    case 'elliptical':
      return ellipticalLayout();
    case 'irregular':
      return irregularLayout(seed);
    case 'ring':
      return ringLayout(seed);
    default:
      return spiralLayout();
  }
}

/** Symmetric link weights between clusters 1…n-1 (self links and the core ignored). */
function linkWeights(n: number, affinity: [number, number, number][]): Map<number, Map<number, number>> {
  const w = new Map<number, Map<number, number>>();
  for (const [a, b, x] of affinity) {
    if (a === b || a < 1 || b < 1 || a >= n || b >= n || !(x > 0)) continue;
    for (const [p, q] of [[a, b], [b, a]]) {
      const m = w.get(p) ?? w.set(p, new Map()).get(p)!;
      m.set(q, (m.get(q) ?? 0) + x);
    }
  }
  return w;
}

/**
 * Linked clusters as groups, the strongest first; inside a group the order in which they are placed: the cluster
 * with the most links, then always the one bound most strongly to those already placed (so a vault linked to
 * several others is placed before them and they gather round it).
 */
function linkGroups(n: number, w: Map<number, Map<number, number>>): number[][] {
  const total = (x: number) => [...(w.get(x)?.values() ?? [])].reduce((s, v) => s + v, 0);
  const seen = new Set<number>();
  const groups: { order: number[]; weight: number }[] = [];
  for (let c = 1; c < n; c++) {
    if (seen.has(c) || !w.has(c)) continue;
    const comp: number[] = [];
    const stack = [c];
    seen.add(c);
    while (stack.length) {
      const x = stack.pop()!;
      comp.push(x);
      for (const y of w.get(x)!.keys()) if (!seen.has(y)) (seen.add(y), stack.push(y));
    }
    comp.sort((a, b) => a - b);
    const order: number[] = [comp.reduce((best, x) => (total(x) > total(best) ? x : best), comp[0])];
    const done = new Set(order);
    while (order.length < comp.length) {
      let next = -1;
      let bestW = -1;
      for (const y of comp) {
        if (done.has(y)) continue;
        let s = 0;
        for (const [z, x] of w.get(y)!) if (done.has(z)) s += x;
        if (s > bestW) (bestW = s), (next = y);
      }
      order.push(next);
      done.add(next);
    }
    groups.push({ order, weight: comp.reduce((s, x) => s + total(x), 0) });
  }
  groups.sort((a, b) => b.order.length - a.order.length || b.weight - a.weight || a.order[0] - b.order[0]);
  return groups.map((g) => g.order);
}

/**
 * Places the clusters 1…n-1 on hub slots so that linked ones lie close together – by real distance, the same for
 * every form. `at` are the candidate slots (index ≥ 1): the first `base` are the form's usual places for n-1 hubs,
 * further ones are extra places of a denser layout (few vaults spread wide; linked ones may then sit closer).
 *
 * A group of linked clusters is placed from every possible start slot (each further member next to its placed
 * partners, weighted by the number of links) and the placement with the shortest links is kept; then moving a
 * cluster to another slot (or swapping two) is tried while it brings linked ones closer. With many vaults on a spiral the nearest slots lie on
 * the same arm, so a chain runs along it as a strand. Unlinked clusters take the usual places in their order.
 * Returns the slot per cluster (index 0 unused); without links simply 1…n-1.
 */
export function arrangeClusters(n: number, affinity: [number, number, number][], _arms: number, at: Placed[], base = at.length - 1): number[] {
  const slot = Array.from({ length: n }, (_, c) => c);
  if (n <= 2 || !affinity.length) return slot;
  const w = linkWeights(n, affinity);
  if (!w.size) return slot;
  const pts = at.map((p, s) => (s ? [p.r * Math.cos(p.theta), p.r * Math.sin(p.theta)] : [0, 0]));
  const dist = (s: number, t: number) => Math.hypot(pts[s][0] - pts[t][0], pts[s][1] - pts[t][1]);
  const all = Array.from({ length: at.length - 1 }, (_, i) => i + 1);
  const free = new Set(all);
  const owner = new Map<number, number>();
  const take = (c: number, s: number) => {
    slot[c] = s;
    free.delete(s);
    owner.set(s, c);
  };
  const placed = new Set<number>();
  /** Greedy placement of a group from a start slot: every further member next to its placed partners. */
  const tryGroup = (group: number[], start: number) => {
    const at2 = new Map<number, number>([[group[0], start]]);
    const left = new Set(free);
    left.delete(start);
    let total = start > base ? 1e-3 : 0;
    for (const c of group.slice(1)) {
      let best = -1;
      let bestCost = Infinity;
      for (const s of left) {
        let cost = s > base ? 1e-3 : 0;
        for (const [p, x] of w.get(c) ?? []) {
          const ps = at2.get(p) ?? (placed.has(p) ? slot[p] : undefined);
          if (ps !== undefined) cost += x * dist(s, ps);
        }
        if (cost < bestCost - 1e-12 || (Math.abs(cost - bestCost) <= 1e-12 && s < best)) (bestCost = cost), (best = s);
      }
      if (best < 0) break;
      at2.set(c, best);
      left.delete(best);
      total += bestCost;
    }
    return { at2, total };
  };
  for (const group of linkGroups(n, w)) {
    // Every free slot is tried as the group's start; the placement with the shortest links wins (ties: further in).
    let best: { at2: Map<number, number>; total: number } | null = null;
    let bestR = Infinity;
    const starts = [...free].sort((x, y) => x - y);
    // Very many vaults: an even selection of starts is enough (the swaps below refine it).
    const step = Math.max(1, Math.ceil(starts.length / MAX_STARTS));
    for (let i = 0; i < starts.length; i += step) {
      const s = starts[i];
      const t = tryGroup(group, s);
      if (!best || t.total < best.total - 1e-9 || (Math.abs(t.total - best.total) <= 1e-9 && at[s].r < bestR)) (best = t), (bestR = at[s].r);
    }
    for (const [c, s] of best!.at2) {
      take(c, s);
      placed.add(c);
    }
  }
  // Unlinked clusters: the usual places in order, extra ones (innermost first) only when those ran out.
  const rest = [...free].sort((x, y) => (x <= base ? 0 : 1) - (y <= base ? 0 : 1) || (x <= base ? x - y : at[x].r - at[y].r));
  for (let c = 1; c < n; c++) if (!placed.has(c)) take(c, rest.shift()!);
  // Improve: a linked cluster moves to a free slot or swaps with another while the weighted distance of all links drops.
  const costAt = (c: number, s: number, moved: number, movedTo: number) => {
    let sum = 0;
    for (const [p, x] of w.get(c) ?? []) sum += x * dist(s, p === moved ? movedTo : slot[p]);
    return sum;
  };
  const linked = [...w.keys()].sort((x, y) => x - y);
  for (let round = 0; round < 8; round++) {
    let improved = false;
    for (const c of linked) {
      for (const s of all) {
        const d = owner.get(s);
        if (d === c) continue;
        // An unlinked cluster only swaps between usual places (it keeps the picture's spread).
        if (d !== undefined && !w.has(d) && slot[c] > base) continue;
        const from = slot[c];
        const before = costAt(c, from, -1, 0) + (d !== undefined && w.has(d) ? costAt(d, s, -1, 0) : 0);
        const after = costAt(c, s, d ?? -1, from) + (d !== undefined && w.has(d) ? costAt(d, from, c, s) : 0);
        if (after < before - 1e-9) {
          slot[c] = s;
          owner.set(s, c);
          if (d !== undefined) {
            slot[d] = from;
            owner.set(from, d);
          } else owner.delete(from);
          improved = true;
        }
      }
    }
    if (!improved) break;
  }
  return slot;
}

/** Start slots tried per group of linked vaults at most. */
const MAX_STARTS = 64;

/** Extra slots offered to linked vaults: the places of a galaxy with at least this many hubs (twice the vaults). */
export const DENSE_SLOTS = 16;

/**
 * Where a note that links into another vault leans: a share of the way towards that vault's hub, so the clouds of
 * linked vaults reach for each other and form a bridge (without extra lines).
 */
export const LEAN = 0.3;

export function makeGalaxy(seed = 5141, dustCount = 3000, opts: GalaxyOptions = {}): Galaxy {
  const layout = layoutFor(opts.shape ?? 'spiral', seed);
  const explicit = !!opts.explicit;
  const input = (opts.clusters ?? GALAXY_CLUSTERS).map((items) => items.map((x): GalaxyItem => (typeof x === 'string' ? { label: x } : x)));
  const rnd = seeded(seed);
  const gaussOf = (g: Rnd) => () => Math.sqrt(-2 * Math.log(Math.max(g(), 1e-9))) * Math.cos(2 * Math.PI * g());
  const gauss = gaussOf(rnd);
  const rootRnd = rnd;
  const rootGauss = gauss;
  const nodes: GalaxyNode[] = [];
  const edges: [number, number][] = [];
  const known = new Set<string>();
  const link = (a: number, b: number) => {
    const key = a < b ? `${a}-${b}` : `${b}-${a}`;
    if (a === b || known.has(key)) return;
    known.add(key);
    edges.push([a, b]);
  };
  /** Index of the first node (the hub) per cluster, and how many nodes it has. */
  const ranges: { first: number; count: number }[] = [];
  // The vault graph puts linked clusters together: every cluster gets a slot (the hub positions in their usual order).
  const slots = explicit ? input.map((_, c) => (c ? layout.hub(c, input.length) : { r: 0, theta: 0 })) : [];
  /** Per slot the index the form's member placement uses (its arm or clump). */
  const slotPlace = slots.map((_, s) => s);
  if (explicit && opts.affinity?.length) {
    // The usual places lie far apart with few vaults: linked ones may also take the places of a denser galaxy (not
    // right next to a usual one).
    const usual = slots.slice(1);
    const gap = (p: Placed, q: Placed) => Math.hypot(p.r * Math.cos(p.theta) - q.r * Math.cos(q.theta), p.r * Math.sin(p.theta) - q.r * Math.sin(q.theta));
    const dense = Math.max(DENSE_SLOTS, 2 * input.length);
    for (let k = 1; k < dense; k++) {
      const p = layout.hub(k, dense);
      if ([...usual, ...slots.slice(usual.length + 1)].some((q) => gap(p, q) < 0.07)) continue;
      slots.push(p);
      slotPlace.push(k);
    }
  }
  const slotOf = explicit ? arrangeClusters(input.length, opts.affinity ?? [], layout.arms, slots, input.length - 1) : [];
  // Notes with a link into another vault lean towards it (both ends of the link).
  const leanTo = new Map<string, number>();
  if (explicit)
    for (const [[ca, ia], [cb, ib]] of opts.extraEdges ?? []) {
      if (ca === cb || !ca || !cb) continue;
      if (ia > 0 && !leanTo.has(`${ca}:${ia}`)) leanTo.set(`${ca}:${ia}`, cb);
      if (ib > 0 && !leanTo.has(`${cb}:${ib}`)) leanTo.set(`${cb}:${ib}`, ca);
    }
  input.forEach((items, c) => {
    // The core cluster sits in the middle; the others go where the form puts them.
    const core = c === 0;
    const place = explicit ? slotPlace[slotOf[c]] : c;
    const at = core ? { r: 0, theta: 0 } : explicit ? slots[slotOf[c]] : layout.hub(c, input.length);
    // Big clusters (a vault with many notes) spread wider, so their notes don't pile up.
    const spread = explicit ? Math.min(3.2, Math.max(1, Math.sqrt(items.length / 12))) : 1;
    const first = nodes.length;
    items.forEach((item, i) => {
      const hub = i === 0;
      // With a key (vault graph) every entry draws from its own generator: a new note leaves the others where they are.
      const own = explicit && item.key ? seeded(seed ^ hashSeed(item.key)) : null;
      const rnd = own ?? rootRnd;
      const gauss = own ? gaussOf(own) : rootGauss;
      let r: number;
      let theta: number;
      if (core) {
        r = hub ? 0 : Math.min(CORE_R - 0.01, 0.03 + Math.abs(gauss()) * 0.05);
        theta = rnd() * Math.PI * 2;
      } else if (hub) {
        ({ r, theta } = at);
      } else {
        ({ r, theta } = layout.member(at, place, rnd, gauss, spread));
        const to = leanTo.get(`${c}:${i}`);
        if (to !== undefined && slots[slotOf[to]]) {
          const target = slots[slotOf[to]];
          const x = r * Math.cos(theta) + LEAN * (target.r * Math.cos(target.theta) - at.r * Math.cos(at.theta));
          const y = r * Math.sin(theta) + LEAN * (target.r * Math.sin(target.theta) - at.r * Math.sin(at.theta));
          r = Math.hypot(x, y);
          theta = Math.atan2(y, x);
        }
      }
      const tone: GalaxyNode['tone'] = core ? 0 : rnd() < 0.18 ? 3 : rnd() < 0.45 ? 2 : 1;
      const size = hub ? 4.6 : item.folder ? 2.9 + rnd() * 0.4 : 1.8 + rnd() * 1.4;
      nodes.push({ id: nodes.length, ...(item.key ? { key: item.key } : {}), label: item.label, cluster: c, hub, r, theta, size, tone, phase: rnd() * Math.PI * 2, ...(item.ref ? { ref: item.ref } : {}), ...(item.folder ? { folder: true } : {}) });
      if (!hub) {
        const me = nodes.length - 1;
        if (explicit) link(first + Math.min(i - 1, Math.max(0, item.parent ?? 0)), me);
        else {
          link(first, me);
          // Links inside the cluster, like notes that mention each other.
          if (i > 1 && rnd() < 0.7) link(me, first + 1 + Math.floor(rnd() * (i - 1)));
          if (i > 2 && rnd() < 0.25) link(me, first + 1 + Math.floor(rnd() * (i - 1)));
        }
      }
    });
    ranges.push({ first, count: items.length });
  });
  const hub = (c: number) => ranges[c].first;
  const member = (c: number) => (ranges[c].count > 1 ? ranges[c].first + 1 + Math.floor(rnd() * (ranges[c].count - 1)) : ranges[c].first);
  const strands: Galaxy['strands'] = [];
  const A = layout.arms;
  // The vault graph has threads only where notes link (and from the core to every vault), no strands.
  if (!explicit && A > 0) {
    // Strands: the hubs chained along each arm, starting at the core.
    for (let c = 1; c < ranges.length; c++) {
      const arm = layout.armOf(c);
      if (c <= A) {
        link(hub(0), hub(c));
        strands.push({ from: hub(0), to: hub(c), arm });
      }
      if (c + A < ranges.length) {
        link(hub(c), hub(c + A));
        strands.push({ from: hub(c), to: hub(c + A), arm });
      }
    }
  } else if (!explicit) {
    // Without arms every hub reaches for the nearest hub closer to the core (or the core itself).
    for (let c = 1; c < ranges.length; c++) {
      const me = nodes[hub(c)];
      let best = 0;
      let bestD = Infinity;
      for (let o = 1; o < ranges.length; o++) {
        const other = nodes[hub(o)];
        if (o === c || other.r >= me.r) continue;
        const d = me.r ** 2 + other.r ** 2 - 2 * me.r * other.r * Math.cos(me.theta - other.theta);
        if (d < bestD && d < me.r ** 2) {
          bestD = d;
          best = o;
        }
      }
      link(hub(best), hub(c));
      strands.push({ from: hub(best), to: hub(c), arm: -1 });
    }
  }
  if (explicit) {
    // The core holds every cluster; cross references as given.
    for (let c = 1; c < ranges.length; c++) link(hub(0), hub(c));
    for (const [[ca, ia], [cb, ib]] of opts.extraEdges ?? []) {
      if (ranges[ca] && ranges[cb] && ia < ranges[ca].count && ib < ranges[cb].count) link(ranges[ca].first + ia, ranges[cb].first + ib);
    }
  } else {
    // Bridges: every theme links to the nearest theme on another arm when it is close (notes across topics).
    const pos = (n: GalaxyNode) => [n.r * Math.cos(n.theta), n.r * Math.sin(n.theta)];
    for (let c = 1; c < ranges.length; c++) {
      const [x, y] = pos(nodes[hub(c)]);
      let best = -1;
      let bestD = Infinity;
      for (let o = 1; o < ranges.length; o++) {
        if (o === c || (A > 0 && layout.armOf(o) === layout.armOf(c))) continue;
        const [ox, oy] = pos(nodes[hub(o)]);
        const d = (ox - x) ** 2 + (oy - y) ** 2;
        if (d < bestD) {
          bestD = d;
          best = o;
        }
      }
      if (best < 0 || Math.sqrt(bestD) > 0.15 + 0.4 * nodes[hub(c)].r) continue;
      link(member(c), member(best));
      if (rnd() < 0.5) link(member(c), member(best));
    }
    // A few notes of the core reach out to the inner themes.
    for (let c = 1; c <= Math.min(ARMS, ranges.length - 1); c++) link(member(0), member(c));
  }

  // The vault graph's dust has its own generator: it stays the same while notes come and go.
  const drnd = explicit ? seeded(seed + 7) : rnd;
  const dgauss = explicit ? gaussOf(drnd) : gauss;
  layout.prepare(drnd);
  const dust: Galaxy['dust'] = [];
  for (let i = 0; i < dustCount; i++) {
    let r: number;
    let theta: number;
    let tone: GalaxyNode['tone'];
    if (opts.coreOnly) {
      // Only the core: most of it warm in the bulge, a loose swarm of accent stars round it.
      theta = drnd() * Math.PI * 2;
      if (drnd() < 0.6) {
        r = Math.abs(dgauss()) * 0.06;
        tone = 0;
      } else {
        r = CORE_R + Math.pow(drnd(), 1.4) * 0.22;
        tone = 1;
      }
    } else {
      ({ r, theta } = layout.dust(drnd, dgauss));
      tone = r < CORE_R - 0.01 ? 0 : drnd() < 0.08 ? 3 : drnd() < 0.55 ? 2 : 1;
    }
    const bright = drnd() < 0.04;
    dust.push({ r, theta, size: bright ? 1.8 : 0.7 + drnd() * 0.8, alpha: bright ? 0.9 : 0.18 + drnd() * 0.5 * (1.1 - Math.min(1, r) * 0.5), tone });
  }
  // Clouds from their own generator, so the dust (and the dark look) stays exactly the same.
  const crnd = seeded(seed + 1);
  const cgauss = () => Math.sqrt(-2 * Math.log(Math.max(crnd(), 1e-9))) * Math.cos(2 * Math.PI * crnd());
  const nebula: Galaxy['nebula'] = [];
  const clouds = opts.coreOnly ? 0 : (opts.nebula ?? 220);
  for (let i = 0; i < clouds; i++) {
    const { r, theta, arm } = layout.cloud(i, crnd, cgauss);
    nebula.push({ r, theta, size: 0.05 + crnd() * 0.06, alpha: 0.6 + crnd() * 0.4, tone: layout.cloudTone(arm), arm });
  }
  return { nodes, edges, strands, dust, nebula, speeds: layout.speeds };
}

/** Angular speed of a galaxy at radius r: the bulge and the disk each turn as one piece. */
export function speedAt(g: Pick<Galaxy, 'speeds'>, r: number): number {
  return r < CORE_R ? g.speeds.core : g.speeds.disk;
}

/** Neighbours per node (for hover highlighting and the springs while dragging). */
export function neighbourMap(g: Galaxy): Map<number, Set<number>> {
  const m = new Map<number, Set<number>>();
  for (const n of g.nodes) m.set(n.id, new Set());
  for (const [a, b] of g.edges) {
    m.get(a)!.add(b);
    m.get(b)!.add(a);
  }
  return m;
}

/**
 * Angular speed at radius r (rad/s): the disk turns slowly as one piece, the bulge a bit faster. Two rigid
 * layers instead of a speed per radius, so each can be drawn as one pre-rendered image.
 */
export function angularSpeed(r: number, base = (Math.PI * 2) / 300): number {
  return r < CORE_R ? base * 1.3 : base;
}

/** Zoom of the "zoom" view: the names of the hubs show (not yet all), the core up in a corner (a section, like a photo). */
export const ZOOM_VIEW_K = 1.6;

/** The view a mode starts with, for a screen of w × h (the zoomed one puts the core top right, above the card on phones). */
export function baseView(mode: GalaxyView, w: number, h: number): { x: number; y: number; k: number } {
  if (mode === 'full') return { x: 0, y: 0, k: 1 };
  return h > w ? { x: w * 0.12, y: -h * 0.26, k: ZOOM_VIEW_K } : { x: w * 0.3, y: -h * 0.28, k: ZOOM_VIEW_K };
}
