// The starry sky from the Pine script "Night Sky + Lazy Levels" (part A): a seeded grid of cells
// fixed to the chart window. The same seed always gives the same sky.

export interface Sky {
  on: boolean;
  /** Cells with a star, in percent, and how many of those are big ones. */
  density: number;
  big: number;
  /** Largest big star: 0 tiny, 1 small, 2 normal, 3 large. */
  size: number;
  seed: number;
  /** Transparency of the brightest and dimmest star, in percent. */
  bright: number;
  dim: number;
}
export const SKY: Sky = { on: true, density: 10, big: 12, size: 2, seed: 4, bright: 10, dim: 20 };
export const COLUMNS = 64, ROWS = 36;

export interface Star {
  col: number;
  row: number;
  /** Where in its cell the star sits: 0, 0.5 or 1. */
  dx: number;
  dy: number;
  shape: 'dot' | 'full' | 'hollow';
  /** 0 to 3, as in Sky.size. */
  size: number;
  color: string;
  alpha: number;
}

export function rnd(a: number, b: number, seed: number, salt: number): number {
  const x = Math.sin(a * 12.9898 + b * 78.233 + seed * 37.719 + salt * 3.17) * 43758.5453;
  return x - Math.floor(x);
}
const third = (r: number) => (r < 0.33 ? 0 : r < 0.66 ? 0.5 : 1);

export function stars(sky: Sky, columns = COLUMNS, rows = ROWS): Star[] {
  const list: Star[] = [];
  if (!sky.on) return list;
  for (let col = 0; col < columns; col++) {
    for (let row = 0; row < rows; row++) {
      const r = (salt: number) => rnd(col, row, sky.seed, salt);
      if (r(0) >= sky.density / 100) continue;
      const c = r(2), d = r(3);
      let shape: Star['shape'] = 'dot', size = c < 0.8 ? 0 : 1, fade = sky.bright + (sky.dim - sky.bright) * (0.4 + 0.6 * d);
      if (r(1) < sky.big / 100) {
        shape = d < 0.55 ? 'full' : 'hollow';
        size = Math.min(sky.size, Math.floor(c * (sky.size + 1)));
        // Bigger is brighter.
        fade = sky.bright + (sky.dim - sky.bright) * (1 - (sky.size > 0 ? size / sky.size : 1)) * 0.5;
      }
      list.push({
        col, row, dx: third(r(4)), dy: third(r(5)), shape, size,
        color: d < 0.12 ? '#cfe0ff' : d > 0.92 ? '#fff1d9' : '#ffffff', alpha: 1 - Math.round(fade) / 100,
      });
    }
  }
  return list;
}
