import { describe, expect, it } from 'vitest';
import { layoutDonutArcs } from './DonutRing';

const C = 2 * Math.PI * 104;
const T = 26;
const GAP = 5;
const PICK = 10;
const EPS = 1e-6;

type Arc = ReturnType<typeof layoutDonutArcs>[number];

/** Де фарба дуги починається й закінчується, разом із заокругленими кінцями. */
const painted = (arc: Arc) => {
  const cap = arc.round ? (T + (arc.picked ? PICK : 0)) / 2 : 0;
  return { from: arc.start - cap, to: arc.start + arc.length + cap };
};

const expectNoOverlap = (arcs: Arc[]) => {
  arcs.forEach((arc, i) => {
    const next = arcs[(i + 1) % arcs.length];
    const a = painted(arc);
    const b = painted(next);
    const nextFrom = i === arcs.length - 1 ? b.from + C : b.from;
    expect(nextFrom - a.to).toBeGreaterThanOrEqual(GAP - EPS);
  });
};

describe('layoutDonutArcs', () => {
  it('keeps round ends and a clear gap when a few small categories sit next to big ones', () => {
    const amounts = [5200, 3700, 950, 900, 450, 90];
    const arcs = layoutDonutArcs(amounts, { circumference: C, thickness: T, gap: GAP, pickedExtra: PICK });

    expect(arcs.every((arc) => arc.round)).toBe(true);
    expectNoOverlap(arcs);
  });

  it('stays true to the shares when one category dwarfs ten small ones', () => {
    const amounts = [12000, 5200, 2400, 1300, 950, 900, 450, 300, 200, 150, 120];
    const total = amounts.reduce((a, b) => a + b, 0);
    const arcs = layoutDonutArcs(amounts, { circumference: C, thickness: T, gap: GAP, pickedExtra: PICK });

    expect(arcs).toHaveLength(11);
    expectNoOverlap(arcs);
    arcs.forEach((arc, i) => {
      const next = arcs[(i + 1) % arcs.length];
      const slot = (i === arcs.length - 1 ? next.start + C : next.start) - arc.start;
      expect(Math.abs(slot / C - amounts[i] / total)).toBeLessThanOrEqual(0.08);
    });
    // Більший сегмент і далі довший за менший.
    for (let i = 1; i < arcs.length; i += 1) {
      expect(arcs[i - 1].length).toBeGreaterThanOrEqual(arcs[i].length - EPS);
    }
  });

  it('keeps the gap around a picked tiny arc, which is drawn thicker', () => {
    const amounts = [5000, 10, 10, 10];
    for (let picked = 0; picked < amounts.length; picked += 1) {
      const arcs = layoutDonutArcs(amounts, {
        circumference: C,
        thickness: T,
        gap: GAP,
        pickedExtra: PICK,
        pickedIndex: picked,
      });
      expect(arcs[picked].picked).toBe(true);
      expectNoOverlap(arcs);
    }
  });

  it('switches to flat ends when round ones cannot fit, still without overlap', () => {
    const amounts = Array.from({ length: 40 }, (_, i) => (i === 0 ? 10000 : 5));
    const arcs = layoutDonutArcs(amounts, { circumference: C, thickness: T, gap: GAP, pickedExtra: PICK });

    expect(arcs.every((arc) => !arc.round)).toBe(true);
    expectNoOverlap(arcs);
  });

  it('draws one category as a whole ring', () => {
    const [arc] = layoutDonutArcs([42], { circumference: C, thickness: T, gap: GAP, pickedExtra: PICK });
    expect(arc.length).toBeCloseTo(C);
  });
});
