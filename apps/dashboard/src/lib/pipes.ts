export type Point = readonly [x: number, y: number];

/** An SVG path through right-angled points, with every corner bent like pipe. */
export function bend(points: readonly Point[], radius: number): string {
  const [first, ...rest] = points;
  if (first === undefined) return '';
  let d = `M${first[0]} ${first[1]}`;
  rest.forEach((p, i) => {
    const prev = points[i]!;
    const next = points[i + 2];
    if (next === undefined) { d += `L${p[0]} ${p[1]}`; return; }
    const inLen = Math.hypot(p[0] - prev[0], p[1] - prev[1]);
    const outLen = Math.hypot(next[0] - p[0], next[1] - p[1]);
    if (inLen === 0 || outLen === 0) return;
    const r = Math.min(radius, inLen / 2, outLen / 2);
    const from = [p[0] - ((p[0] - prev[0]) / inLen) * r, p[1] - ((p[1] - prev[1]) / inLen) * r];
    const to = [p[0] + ((next[0] - p[0]) / outLen) * r, p[1] + ((next[1] - p[1]) / outLen) * r];
    d += `L${from[0]} ${from[1]}Q${p[0]} ${p[1]} ${to[0]} ${to[1]}`;
  });
  return d;
}

export const isStandby = (provider: string): boolean => provider.toLowerCase().endsWith('standby');

/**
 * A provider's colour comes from its name, so it is the same on every screen
 * however the rows are sorted or filtered. Text never uses these.
 */
export function providerPipe(provider: string): string {
  if (isStandby(provider)) return 'var(--color-standby)';
  if (provider === 'anthropic') return 'var(--color-pipe-3)';
  if (provider === 'gemini') return 'var(--color-pipe-4)';
  return 'var(--color-primary)';
}
