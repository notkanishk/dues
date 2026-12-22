// The Advance tube's arithmetic, ported from the Argon board's gen.py (bounds, seglist, rule, chain): pure, so the page
// draws it from the tube's measured width and recomputes on resize.

export type Parts = { readonly left: number; readonly waiting: number; readonly ready: number; readonly sent: number };
export type TubeSegment = { readonly cls: "lit" | "em" | "w" | "r" | "f" | "o"; readonly x0: number; readonly x1: number };

/** Segment boundaries [0, left, +waiting, +ready, W] in whole pixels. With nothing in the tube at all, it is all left. */
export function bounds(W: number, p: Parts): [number, number, number, number, number] {
  const total = Math.max(p.left, 0) + p.waiting + p.ready + p.sent;
  if (total <= 0) return [0, W, W, W, W];
  const at = (x: number) => Math.round((W * x) / total);
  const l = Math.max(p.left, 0);
  return [0, at(l), at(l + p.waiting), at(l + p.waiting + p.ready), W];
}

/** The segments to draw: the lit left with its ember (none when red), then waiting, ready, sent; any under 2px is not drawn. */
export function segments(b: readonly number[], ember: number, red: boolean): TubeSegment[] {
  const W = b[4];
  const out: TubeSegment[] = [];
  if (red) out.push({ cls: "o", x0: 0, x1: Math.min(8, W) });
  else if (b[1] > ember + 6) {
    const end = b[1] - 1;
    out.push({ cls: "lit", x0: 0, x1: end - ember - 2 }, { cls: "em", x0: end - ember, x1: end });
  } else if (b[1] >= 2) out.push({ cls: "lit", x0: 0, x1: b[1] });
  (["w", "r", "f"] as const).forEach((cls, i) => {
    const x0 = Math.max(b[i + 1] + 1, red ? 10 : 0);
    const x1 = i === 2 ? W : b[i + 2] - 1;
    if (x1 - x0 >= 2) out.push({ cls, x0, x1 });
  });
  return out;
}

/** The rule's ticks: 20 on a phone, 40 on a laptop, the reserve tick (15%) long and amber, ink up to the left boundary. */
export function ticks(W: number, b1: number, lap: boolean) {
  const n = lap ? 40 : 20;
  const H = lap ? 11 : 9;
  const ri = lap ? 6 : 3;
  const out: { x: number; h: number; cls: "ri" | "rt" | "rl" }[] = [];
  for (let i = 0; i <= n; i++) {
    const x = Math.min(Math.round((i * W) / n), W - 1);
    const h = lap ? ([0, 20, 40].includes(i) ? 10 : [10, 30].includes(i) ? 7 : i % 2 === 0 ? 5 : 3) : [0, 10, 20].includes(i) ? 8 : [5, 15].includes(i) ? 6 : 4;
    out.push(i === ri ? { x, h: H, cls: "rl" } : { x, h, cls: x <= b1 ? "ri" : "rt" });
  }
  return { H, ticks: out, reserveX: out[ri].x };
}
