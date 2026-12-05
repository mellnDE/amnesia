import { basename, dirname, noteTitle, type GalaxyShape, type VaultUniverse } from '@vault/shared';
import { makeGalaxy, type Galaxy, type GalaxyItem, type GalaxyOptions } from './galaxy';

/** Most stars and clouds of the vault graph, as a share of the login galaxy (more would cost frames). */
export const MAX_GRAPH_DUST = 2;

/**
 * How big the vault graph is drawn: `size` is the galaxy radius as a share of the room (1 = like the login page),
 * `dust` the share of its stars and clouds. It never stops growing, but ever more slowly: every vault adds a
 * little, every 200 notes about as much as a vault (2.13.1: was 50 – many notes made it grow too fast). Without vaults there is just the core with a few dozen stars;
 * about 16 vaults are as big as the login galaxy, many more reach out beyond the room (the canvas zooms out a bit,
 * so nothing gets squeezed). The stars keep the login page's density on screen: a galaxy drawn smaller holds
 * size² of its stars, a larger one (seen from 1/√size further away, see GalaxyCanvas) size of them – in steps of
 * 5 % and at most MAX_GRAPH_DUST.
 */
export function graphScale(vaults: number, notes = 0): { size: number; dust: number } {
  const v = Math.max(0, Math.floor(vaults));
  if (v === 0) return { size: 0.38, dust: 0.015 };
  const m = v + Math.max(0, notes) / 200;
  const size = 0.38 + 1.8 * (Math.sqrt(1 + m / 20) - 1);
  // Area on screen relative to the login galaxy: size² below 1; above, the canvas zooms out by 1/√size (area = size).
  const area = size < 1 ? size * size : size;
  const dust = Math.min(MAX_GRAPH_DUST, Math.max(0.05, Math.round(area * 20) / 20));
  return { size: Math.round(size * 1000) / 1000, dust };
}

/**
 * The vault graph as a galaxy: the server's name is the core and holds every vault; each vault is a cluster
 * (its hub the vault's name) with its folders and notes, hanging on their folder. A link into another vault joins
 * the linking note with the target note (or the vault, when no note is named); linked vaults lie next to each other.
 */
export function vaultGalaxy(u: VaultUniverse, opts: { shape: GalaxyShape; dust: number; serverName: string; nebula?: number }): Galaxy {
  const clusters: GalaxyItem[][] = [[{ key: 'server', label: opts.serverName, ref: { kind: 'server' } }]];
  /** Index of every entry per vault: [cluster, entry]. */
  const index = new Map<string, Map<string, number>>();
  for (const v of u.vaults) {
    const items: GalaxyItem[] = [{ key: `v:${v.id}`, label: v.name, ref: { kind: 'vault', vaultId: v.id } }];
    const at = new Map<string, number>();
    // Parents first: by depth, then by path.
    const entries = [...v.entries].sort((a, b) => a.path.split('/').length - b.path.split('/').length || a.path.localeCompare(b.path));
    for (const e of entries) {
      const folder = e.type === 'folder';
      at.set(e.path, items.length);
      items.push({
        key: `v:${v.id}:${e.path}`,
        label: folder ? basename(e.path) : noteTitle(e.path),
        ref: { kind: folder ? 'folder' : 'file', vaultId: v.id, path: e.path },
        parent: at.get(dirname(e.path)) ?? 0,
        folder,
      });
    }
    index.set(v.id, at);
    clusters.push(items);
  }
  const cluster = new Map(u.vaults.map((v, i) => [v.id, i + 1]));
  // Threads only where a note links: from that note to the target note, or to the vault's hub for [[Vault:]].
  // Many notes may link the same two nodes: makeGalaxy keeps one thread per pair.
  const extraEdges: NonNullable<GalaxyOptions['extraEdges']> = [];
  const affinity: NonNullable<GalaxyOptions['affinity']> = [];
  for (const l of u.links) {
    const a = cluster.get(l.fromVault);
    const b = cluster.get(l.toVault);
    if (!a || !b) continue;
    affinity.push([a, b, 1]);
    const from = index.get(l.fromVault)?.get(l.fromPath);
    const to = (l.toPath ? index.get(l.toVault)?.get(l.toPath) : undefined) ?? 0;
    if (from !== undefined) extraEdges.push([
      [a, from],
      [b, to],
    ]);
  }
  return makeGalaxy(2026, opts.dust, { shape: opts.shape, clusters, explicit: true, extraEdges, affinity, coreOnly: u.vaults.length === 0, nebula: opts.nebula });
}

/** The graph without courses (2.30, B: off by default, "Kurse zeigen" brings them in) – their links go with them. */
export function withoutCourses(u: VaultUniverse): VaultUniverse {
  if (!u.vaults.some((v) => v.course)) return u;
  const courses = new Set(u.vaults.filter((v) => v.course).map((v) => v.id));
  return { ...u, vaults: u.vaults.filter((v) => !courses.has(v.id)), links: u.links.filter((l) => !courses.has(l.fromVault) && !courses.has(l.toVault)) };
}
