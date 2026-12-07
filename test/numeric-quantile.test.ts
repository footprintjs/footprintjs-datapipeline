import { describe, expect, it } from 'vitest';
import { numericQuantileRange, type NumericQuantileRange } from '../src/statistics/numericQuantile.js';
import { summarizeNumericSamples } from '../src/statistics/numericStatistics.js';
import { summarizeNumericWeightedSamples } from '../src/statistics/numericWeighted.js';
import { metric, samples, weighted, weightedMetric } from './numeric-fixtures.js';

const inside = (value: number, range: NumericQuantileRange) =>
  (range.lower.inclusive ? value >= range.lower.value : value > range.lower.value)
  && (range.upper.inclusive ? value <= range.upper.value : value < range.upper.value);
/** Independent oracle: the nearest-rank quantile of the raw values. */
const nearestRank = (values: readonly number[], q: number, rank: number) => [...values].sort((a, b) => a - b)[rank - 1]!;

describe('quantile range from stored threshold counts', () => {
  const state = summarizeNumericSamples(metric, samples([2, 4, 4, 4, 5, 5, 7, 9])); // thresholds 0, 3, 8

  it('names the bucket holding the nearest-rank quantile, clamped by the anchors', () => {
    expect(numericQuantileRange(state, 0.5)).toEqual({ quantile: 0.5, basis: 'samples', rank: 4, total: 8,
      lower: { value: 3, inclusive: false }, upper: { value: 8, inclusive: true } });
    expect(numericQuantileRange(state, 0.1)).toMatchObject({ rank: 1, lower: { value: 2, inclusive: true }, upper: { value: 3, inclusive: true } });
    expect(numericQuantileRange(state, 0.95)).toMatchObject({ rank: 8, lower: { value: 8, inclusive: false }, upper: { value: 9, inclusive: true } });
    expect(numericQuantileRange(state, 1)).toMatchObject({ rank: 8, upper: { value: 9, inclusive: true } });
  });

  it('does not let a rounding error in q·n move the rank', () => {
    // 0.7 × 10 is 7.000000000000001 in IEEE754; the nearest rank is 7, not 8.
    const ten = summarizeNumericSamples(metric, samples([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]));
    expect(numericQuantileRange(ten, 0.7)?.rank).toBe(7);
    // A weight total past 2^49: 0.9 × (1e15 + 7) = 900000000000006.3, so the rank is …007, not …006.
    const big = summarizeNumericWeightedSamples({ ...weightedMetric, gtThresholds: [] }, 'operations', weighted([[1, 1e15], [2, 7]]));
    expect(numericQuantileRange(big, 0.9, 'weight')?.rank).toBe(900000000000007);
    expect(numericQuantileRange(big, 1e-7, 'weight')?.rank).toBe(100000001);
  });

  it('always contains the true nearest-rank value (generated cases)', () => {
    let seed = 7;
    const next = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    for (let run = 0; run < 200; run++) {
      const values = Array.from({ length: 1 + Math.floor(next() * 40) }, () => 1 + Math.round(next() * 200) / 10);
      const stats = summarizeNumericSamples(metric, samples(values));
      for (const q of [0.01, 0.25, 0.5, 0.9, 0.95, 0.99, 1]) {
        const range = numericQuantileRange(stats, q)!;
        expect(inside(nearestRank(values, q, range.rank), range)).toBe(true);
      }
      const pairs = values.map(v => [v, Math.floor(next() * 5)] as const);
      const w = summarizeNumericWeightedSamples(weightedMetric, 'operations', weighted(pairs));
      const expanded = pairs.flatMap(([v, n]) => Array.from({ length: n }, () => v));
      for (const q of [0.5, 0.95]) {
        const range = numericQuantileRange(w, q, 'weight');
        if (expanded.length === 0) { expect(range).toBeNull(); continue; }
        expect(range!.total).toBe(expanded.length);
        expect(inside(nearestRank(expanded, q, range!.rank), range!)).toBe(true);
      }
    }
  });

  it('ranks weighted statistics by weight or by positive-weight samples', () => {
    // Sorted by value: 5 (w4), 10 (w1), 20 (w3); weight units 1–4 = 5, 5 = 10, 6–8 = 20.
    const w = summarizeNumericWeightedSamples(weightedMetric, 'operations', weighted([[10, 1], [20, 3], [40, 0], [5, 4]]));
    expect(numericQuantileRange(w, 0.5, 'weight')).toMatchObject({ rank: 4, total: 8, lower: { value: 5, inclusive: true }, upper: { value: 8, inclusive: true } });
    expect(numericQuantileRange(w, 0.75, 'weight')).toMatchObject({ rank: 6, lower: { value: 15, inclusive: false }, upper: { value: 20, inclusive: true } });
    expect(numericQuantileRange(w, 0.5)).toMatchObject({ rank: 2, total: 3, lower: { value: 8, inclusive: false }, upper: { value: 15, inclusive: true } });
  });

  it('returns null when empty and refuses bad requests', () => {
    expect(numericQuantileRange(summarizeNumericSamples(metric, []), 0.5)).toBeNull();
    for (const q of [0, -0.1, 1.01, Number.NaN]) expect(() => numericQuantileRange(state, q)).toThrow(/quantile/);
    expect(() => numericQuantileRange(state, 0.5, 'weight')).toThrow(/weighted/);
    expect(() => numericQuantileRange({ ...state, count: 3 }, 0.5)).toThrow();
  });
});
