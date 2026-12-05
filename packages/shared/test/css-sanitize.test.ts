import { describe, expect, it } from 'vitest';
import { sanitizeSharedCss } from '../src/vault-settings.js';

/** S-12 (docs/security/FINDINGS.md): shared CSS must not load anything from elsewhere. */
const loads = (css: string) => /url\s*\(\s*['"]?(?!data:)|@import|image-set\s*\(|(?<![\w-])image\s*\(|cross-fade\s*\(/i.test(css);

describe('sanitizeSharedCss', () => {
  it('keeps ordinary CSS and data: images', () => {
    const css = '.markdown-body h1 { color: var(--accent); background: url("data:image/png;base64,AAAA"); }';
    expect(sanitizeSharedCss(css)).toBe(css);
  });

  it.each([
    'a { background: url(https://x.example/p.png) }',
    '@import "https://x.example/a.css";',
    'a { background: u\\72l(https://x.example/p.png) }',
    'a { background: \\75 \\72 \\6c (https://x.example/p.png) }',
    '@\\69mport "https://x.example/a.css";',
    'a { background: u/**/rl(https://x.example/p.png) }',
    'a { background-image: image-set("https://x.example/p.png" 1x) }',
    'a { background-image: -webkit-image-set("https://x.example/p.png" 1x) }',
    'a { background: url(https://x.example/p.png',
    'a { background: \\5c 75rl(https://x.example/p.png) }',
  ])('removes remote loading: %s', (css) => {
    expect(loads(sanitizeSharedCss(css))).toBe(false);
  });

  it('cannot close the style element', () => {
    expect(sanitizeSharedCss('a{}</style><script>x</script>')).not.toContain('</style');
    expect(sanitizeSharedCss('a{}\\3c /style>')).not.toContain('</style');
  });
});
