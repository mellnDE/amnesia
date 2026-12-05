/**
 * 2.35 Frutiger Aero: glass bubbles rising slowly behind the content of Start, Ask AI, Lernen and the login (as in
 * vorschau-frutiger-aero.html). Pure CSS animation, fixed positions (no randomness per render); shown only in
 * Aero, still with reduced motion, gone in the low performance mode (styles.css `.theme-bubbles`).
 */
const BUBBLES: [size: number, left: number, duration: number, delay: number][] = [
  [14, 6, 19, -3],
  [30, 15, 24, -14],
  [10, 27, 16, -8],
  [22, 38, 21, -18],
  [12, 49, 17, -2],
  [34, 58, 27, -11],
  [16, 69, 18, -16],
  [9, 78, 15, -6],
  [26, 86, 23, -20],
  [18, 94, 20, -9],
];

export function ThemeBubbles() {
  return (
    <div className="theme-bubbles" aria-hidden="true">
      {BUBBLES.map(([s, x, d, delay], i) => (
        <i key={i} style={{ width: s, height: s, left: `${x}%`, animationDuration: `${d}s`, animationDelay: `${delay}s`, ['--rest' as string]: `${(i * 37) % 90}vh` }} />
      ))}
    </div>
  );
}
