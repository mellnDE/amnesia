import { AUDIT_AREA_NAMES, AUDIT_AREA_SHORT, AUDIT_LABELS, t, type AuditArea } from '@vault/shared';

/**
 * Readable names for the actions of the audit log (Administration → Protokoll, 2.18.1, U-7). Since 2.25 (E7) the German
 * names live in `@vault/shared` (`AUDIT_LABELS`, also used by the server's CSV export); here they are translated.
 * Unknown actions (added later on the server) show their code. `audit-labels.test.ts` checks every name is translated.
 */
export function auditLabel(action: string): string {
  const de = AUDIT_LABELS[action];
  return de ? t(de) : action;
}

/** Name of an area (filter) and its short form (badge of a row). */
export const auditAreaName = (area: AuditArea): string => t(AUDIT_AREA_NAMES[area]);
export const auditAreaShort = (area: AuditArea): string => t(AUDIT_AREA_SHORT[area]);

const MAX_VALUE = 60;
const MAX_TEXT = 200;

function valueText(v: unknown): string {
  if (v === true) return t('ja');
  if (v === false) return t('nein');
  if (Array.isArray(v)) return v.map(valueText).join(', ');
  // Nested objects as "(kind: vaults, vaultIds: a, b)" instead of JSON text (R3-U08).
  if (v && typeof v === 'object') {
    const inner = Object.entries(v as Record<string, unknown>)
      .filter(([, x]) => x !== undefined && x !== null && x !== '')
      .map(([k, x]) => `${k}: ${valueText(x)}`)
      .join(', ');
    return inner.length > MAX_VALUE ? `(${inner.slice(0, MAX_VALUE - 1)}…)` : `(${inner})`;
  }
  const s = String(v);
  return s.length > MAX_VALUE ? `${s.slice(0, MAX_VALUE - 1)}…` : s;
}

/**
 * The details of an audit entry as one compact line ("name: Garten · role: viewer") instead of raw JSON.
 * Empty values are left out; the line is cut at about 200 characters (the full JSON stays in the tooltip).
 */
export function auditDetails(details: unknown): string {
  if (details === null || details === undefined || details === '') return '';
  if (typeof details !== 'object' || Array.isArray(details)) return valueText(details);
  const parts = Object.entries(details as Record<string, unknown>)
    .filter(([, v]) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && v.length === 0))
    .map(([k, v]) => `${k}: ${valueText(v)}`);
  const text = parts.join(' · ');
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1)}…` : text;
}

/** An unfolded detail value (R3-U08, 2.25): text, a nested key/value list or a list of entries – never raw JSON. */
export type AuditDetailNode = { kind: 'text'; text: string } | { kind: 'map'; rows: [string, AuditDetailNode][] } | { kind: 'list'; items: AuditDetailNode[] };

const MAX_DEPTH = 4;

/** Turns a detail value into a tree for the unfolded row: objects become indented key/value lists, arrays of objects lists. */
export function auditDetailNode(v: unknown, depth = 0): AuditDetailNode {
  if (v === true) return { kind: 'text', text: t('ja') };
  if (v === false) return { kind: 'text', text: t('nein') };
  if (v === null || v === undefined || v === '') return { kind: 'text', text: '–' };
  if (Array.isArray(v)) {
    if (!v.length) return { kind: 'text', text: '–' };
    if (v.every((x) => x === null || typeof x !== 'object')) return { kind: 'text', text: v.map((x) => (x === null ? '–' : valueText(x))).join(', ') };
    if (depth >= MAX_DEPTH) return { kind: 'text', text: JSON.stringify(v) };
    return { kind: 'list', items: v.map((x) => auditDetailNode(x, depth + 1)) };
  }
  if (typeof v === 'object') {
    const rows = Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined && x !== '');
    if (!rows.length) return { kind: 'text', text: '–' };
    if (depth >= MAX_DEPTH) return { kind: 'text', text: JSON.stringify(v) };
    return { kind: 'map', rows: rows.map(([k, x]) => [k, auditDetailNode(x, depth + 1)]) };
  }
  return { kind: 'text', text: String(v) };
}
