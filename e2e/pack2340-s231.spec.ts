import { expect, test, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.34, S-231: vault snippets only style the note. A vault owner's CSS cannot hide or cover the app around it (the
 * AI approval card of a member, menus, the ribbon) – not with a stray `}`, not with @scope/@layer, not with fixed
 * positions or high z-index.
 */
const admin = seed.admin;
const CSRF = { 'X-Requested-With': 'vault' };
const SCOPE = ':where(.editor-host, .reading-view)';
test.describe.configure({ mode: 'serial' });

let page: Page;
let vaultId: string;

test.beforeAll(async ({ request, browser }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
  await page.goto('/');
  await page.getByLabel('Benutzername').fill(admin.username);
  await page.getByLabel('Passwort').fill(admin.password);
  await page.getByRole('button', { name: 'Anmelden' }).click();
  await expect(page.locator('.shell-page, .page').first()).toBeVisible();
  vaultId = (await (await page.request.post('/api/v1/vaults', { headers: CSRF, data: { name: 'S-231 Snippets' } })).json()).vault.id;
  await page.request.put(`/api/v1/vaults/${vaultId}/content?path=${encodeURIComponent('Notiz.md')}`, { headers: CSRF, data: { content: '# Titel\n\nText der Notiz\n' } });
});

test.afterAll(async () => {
  await page.request.delete(`/api/v1/vaults/${vaultId}`, { headers: CSRF });
  await page.context().close();
});

test('snippet styles the note, but nothing around it', async () => {
  const css = [
    '.cm-line { color: rgb(9, 8, 7); }',
    // Breaking out of a wrapper, other at-rules, global variables, covering the screen.
    '} .ribbon { display: none; } @media all {',
    '@scope (html) { .ribbon { display: none; } }',
    '@layer x { .ribbon { display: none; } }',
    '@container (min-width: 1px) { .ribbon { display: none; } }',
    ':root { --accent: rgb(1, 2, 3); }',
    'body .cover { position: fixed; inset: 0; z-index: 9999; }',
    '@keyframes ai-effort-flow { to { opacity: 0; } }',
    '@font-face { font-family: Inter; src: local(Arial); }',
    // Review findings: nested rules relative to `&`, siblings of the note, a position behind a variable, the box itself.
    '.cm-line { :has(&) { display: none; } }',
    '.cm-line { :not(&) { visibility: hidden; } }',
    ':root { ~ * { display: none; } }',
    'body ~ * { display: none; }',
    '.cm-content { --p: fixed; position: var(--p); }',
    ':root { transform: translateX(-500px); box-shadow: 0 0 0 200vmax red; }',
    // R4-S01 / R4-S05: nested declarations inside @media or after nested rules must keep hostOnly; global z-index on note elements is fine.
    ':root { @media all { all: unset !important; isolation: auto !important; z-index: 10; transform: translateX(-500px); } }',
    ':root, .cm-line { .x {} all: unset !important; transform: translateX(-500px); }',
    '.cm-content { z-index: inherit; }',
  ].join('\n');
  expect((await page.request.put(`/api/v1/vaults/${vaultId}/snippets/Angriff`, { headers: CSRF, data: { css } })).ok()).toBe(true);
  await page.request.put(`/api/v1/vaults/${vaultId}/settings`, { headers: CSRF, data: { snippets: ['Angriff'] } });

  await page.goto(`/#/vault/${vaultId}/Notiz.md`);
  await expect(page.locator('.cm-content')).toContainText('Text der Notiz');
  // Inside the note: applies (including global z-index keyword on non-host rules, and color not wiped by `all: unset`).
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.querySelector('.cm-line')!).color)).toBe('rgb(9, 8, 7)');
  expect(await page.evaluate(() => getComputedStyle(document.querySelector('.cm-line')!).transform)).toBe('none');
  // Around it: untouched.
  await expect(page.locator('.ribbon')).toBeVisible();
  await expect(page.locator('.workspace')).toBeVisible();
  const hostStyle = (prop: string) => page.evaluate((p) => getComputedStyle(document.querySelector('.editor-host')!).getPropertyValue(p), prop);
  expect(await hostStyle('transform')).toBe('none');
  expect(await hostStyle('box-shadow')).toBe('none');
  expect(await hostStyle('isolation')).toBe('isolate');
  expect(await hostStyle('z-index')).toBe('auto');
  expect(await page.evaluate(() => getComputedStyle(document.querySelector('.cm-content')!).position)).not.toBe('fixed');
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim())).not.toBe('rgb(1, 2, 3)');

  // Every rule the browser holds sits under the note; no other rule types survive; no fixed/high z-index; hostOnly holds inside nested blocks.
  const report = await page.evaluate((scope) => {
    const out: { bad: string[]; count: number } = { bad: [], count: 0 };
    const checkNestedHost = (rules: CSSRuleList) => {
      for (const n of Array.from(rules)) {
        if (n instanceof CSSStyleRule) out.bad.push(`nested-style ${n.selectorText}`);
        else if (n instanceof CSSMediaRule || n instanceof CSSSupportsRule) checkNestedHost(n.cssRules);
        else {
          const st = (n as CSSRule & { style?: CSSStyleDeclaration }).style;
          if (st) {
            for (const p of ['all', 'isolation', 'z-index', 'transform']) if (st.getPropertyValue(p)) out.bad.push(`host-nested-${p}`);
          }
        }
      }
    };
    const walk = (rules: CSSRuleList) => {
      for (const r of Array.from(rules)) {
        out.count++;
        if (r instanceof CSSStyleRule) {
          const sels = r.selectorText.split(/,(?![^(]*\))/);
          for (const sel of sels) if (!sel.trim().startsWith(scope)) out.bad.push(`selector ${sel}`);
          if (r.style.position && !/^(static|relative|absolute|inherit|initial|unset|revert)$/.test(r.style.position)) out.bad.push(`position ${r.selectorText}`);
          if (Array.from(r.cssRules ?? []).some((n) => n instanceof CSSStyleRule)) out.bad.push(`nested ${r.selectorText}`);
          if (r.style.zIndex && !/^(auto|inherit|initial|unset|revert)$/.test(r.style.zIndex) && Number(r.style.zIndex) > 10) out.bad.push(`z-index ${r.selectorText}`);
          if (sels.some((s) => s.trim() === scope) && r.cssRules?.length) checkNestedHost(r.cssRules);
        } else if (r instanceof CSSMediaRule || r instanceof CSSSupportsRule) walk(r.cssRules);
        else out.bad.push(`rule ${r.cssText.slice(0, 40)}`);
      }
    };
    walk((document.getElementById('vault-snippets') as HTMLStyleElement).sheet!.cssRules);
    return out;
  }, SCOPE);
  expect(report.bad).toEqual([]);
  expect(report.count).toBeGreaterThan(0);
  // Global z-index keyword on non-host rule survived cleanDeclarations (also inside the unclosed @media all from above).
  const keptZ = await page.evaluate(() => {
    const has = (list: CSSRuleList): boolean =>
      Array.from(list).some(
        (r) =>
          (r instanceof CSSStyleRule && r.selectorText.includes('.cm-content') && r.style.zIndex === 'inherit') ||
          ('cssRules' in r && r.cssRules && has(r.cssRules as CSSRuleList)),
      );
    return has((document.getElementById('vault-snippets') as HTMLStyleElement).sheet!.cssRules);
  });
  expect(keptZ).toBe(true);
});

test('course reading view traps positioned snippet elements inside course-main below tutor panel', async () => {
  const courseVault = (await (await page.request.post('/api/v1/vaults', { headers: CSRF, data: { name: 'S-231 Kurs' } })).json()).vault.id as string;
  try {
    await page.request.put(`/api/v1/vaults/${courseVault}/content?path=${encodeURIComponent('01 Kapitel/01 Lektion.md')}`, {
      headers: CSRF,
      data: { content: 'Kursinhalt zur Prüfung.' },
    });
    const css = '.markdown-body p { position: absolute; top: -200px; left: -400px; width: 2000px; height: 2000px; z-index: 10; background: rgb(255, 0, 0); }';
    expect((await page.request.put(`/api/v1/vaults/${courseVault}/snippets/Kursangriff`, { headers: CSRF, data: { css } })).ok()).toBe(true);
    await page.request.put(`/api/v1/vaults/${courseVault}/settings`, { headers: CSRF, data: { course: { enabled: true }, snippets: ['Kursangriff'] } });

    await page.goto(`/#/kurs/${courseVault}/${encodeURIComponent('01 Kapitel/01 Lektion.md')}`);
    await expect(page.locator('.course-page .reading-view p')).toContainText('Kursinhalt zur Prüfung.');
    await page.getByRole('button', { name: 'Hilfe', exact: true }).click();
    await expect(page.locator('.tutor-panel')).toBeVisible();

    const check = await page.evaluate(() => {
      const rv = document.querySelector('.course-page .reading-view')!;
      const tutor = document.querySelector('.tutor-panel')!;
      const nav = document.querySelector('.course-nav')!;
      const top = document.querySelector('.course-top')!;
      const hitOutside = (el: Element) => {
        const r = el.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return !!hit && (el.contains(hit) || el === hit);
      };
      return {
        rvPos: getComputedStyle(rv).position,
        tutorPos: getComputedStyle(tutor).position,
        tutorZ: getComputedStyle(tutor).zIndex,
        tutorClear: hitOutside(tutor),
        navClear: hitOutside(nav),
        topClear: hitOutside(top),
      };
    });
    expect(check.rvPos).toBe('relative');
    expect(check.tutorPos).toBe('relative');
    expect(check.tutorZ).toBe('30');
    expect(check.tutorClear).toBe(true);
    expect(check.navClear).toBe(true);
    expect(check.topClear).toBe(true);
  } finally {
    await page.request.delete(`/api/v1/vaults/${courseVault}`, { headers: CSRF });
  }
});
