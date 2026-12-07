import { describe, expect, it } from 'vitest';
import { summarizeNumericSamples } from '../src/statistics/numericStatistics.js';
import { checkedWeightedStatistics, mergeNumericWeightedStatistics, summarizeNumericWeightedSamples } from '../src/statistics/numericWeighted.js';
import { at, metric as equalMetric, samples, weighted, weightedMetric } from './numeric-fixtures.js';

describe('weighted numeric statistics (averages over counted populations)', () => {
  it('matches an independent Σw·v / Σw oracle, keeping zero-weight, missing and invalid samples on the record', () => {
    // Oracle: positive pairs (10,1) (20,3) (5,4): Σw = 8, Σw·v = 10 + 60 + 20 = 90, mean 11.25.
    // A naive mean of the three averages would be 35/3 ≈ 11.67; the (40,0) sample counts nothing.
    const input = [...weighted([[10, 1], [20, 3], [40, 0], [5, 4]]),
      { inputRef: { kind: 'observation' as const, id: 'gap' }, at: at(10), status: 'missing' as const },
      { inputRef: { kind: 'observation' as const, id: 'bad' }, at: at(11), status: 'invalid' as const }];
    const state = summarizeNumericWeightedSamples(weightedMetric, 'operations', input);
    expect(state.weightedMean).toBe(11.25); expect(state.weight).toBe(8); expect(state.weightUnit).toBe('operations');
    expect([state.count, state.zeroWeightCount, state.missingCount, state.invalidCount]).toEqual([4, 1, 1, 1]);
    expect(state.min).toEqual({ value: 5, at: input[3]!.at, inputRef: input[3]!.inputRef, weight: 4 });
    expect(state.max?.value).toBe(20); expect(state.first?.value).toBe(10); expect(state.last?.value).toBe(5);
    expect(state.thresholds).toEqual([
      { threshold: 0, eligibleCount: 3, count: 3, eligibleWeight: 8, weight: 8 },
      { threshold: 8, eligibleCount: 3, count: 2, eligibleWeight: 8, weight: 4 },
      { threshold: 15, eligibleCount: 3, count: 1, eligibleWeight: 8, weight: 3 }]);
    expect(state.support.find(item => item.inputRef.id === 'poll-2')).toMatchObject({ status: 'valid', weight: 0 });
    expect(state.support.find(item => item.inputRef.id === 'gap')).not.toHaveProperty('weight');
  });

  it('equals the sample mean when every weight is equal, and is exact for a constant series', () => {
    const values = [2, 4, 4, 4, 5, 5, 7, 9];
    const plain = summarizeNumericSamples(equalMetric, samples(values));
    const even = summarizeNumericWeightedSamples(weightedMetric, 'operations', weighted(values.map(v => [v, 7] as const)));
    expect(even.weightedMean).toBeCloseTo(plain.mean!, 12);
    const constant = summarizeNumericWeightedSamples(weightedMetric, 'operations', weighted([[0.1, 3], [0.1, 11], [0.1, 1]]));
    expect(constant.weightedMean).toBe(0.1);
  });

  it('has no mean or anchors when nothing carried weight', () => {
    const state = summarizeNumericWeightedSamples(weightedMetric, 'operations', weighted([[12, 0], [30, 0]]));
    expect([state.weightedMean, state.min, state.max, state.first, state.last]).toEqual([null, null, null, null, null]);
    expect([state.count, state.zeroWeightCount, state.weight]).toEqual([2, 2, 0]);
    expect(summarizeNumericWeightedSamples(weightedMetric, 'operations', []).count).toBe(0);
  });

  it('merges disjoint partitions in any order to the whole-window result', () => {
    const pairs: [number, number][] = [[10, 1], [20, 3], [40, 0], [5, 4], [8, 2], [15, 6], [3, 1]];
    const input = weighted(pairs), whole = summarizeNumericWeightedSamples(weightedMetric, 'operations', input);
    const parts = [input.slice(0, 2), input.slice(2, 3), input.slice(3)].map(part => summarizeNumericWeightedSamples(weightedMetric, 'operations', part));
    for (const order of [parts, [...parts].reverse(), [parts[1]!, parts[2]!, parts[0]!]]) {
      const merged = mergeNumericWeightedStatistics(order);
      expect(merged.weightedMean).toBeCloseTo(whole.weightedMean!, 12);
      expect({ ...merged, weightedMean: 0 }).toEqual({ ...whole, weightedMean: 0 });
    }
  });

  it('refuses the wrong weighting, malformed weights and overlapping input', () => {
    expect(() => summarizeNumericWeightedSamples(equalMetric, 'operations', [])).toThrow(/sample-weight/);
    expect(() => summarizeNumericSamples(weightedMetric, [])).toThrow(/equal-per-sample/);
    for (const weight of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1])
      expect(() => summarizeNumericWeightedSamples(weightedMetric, 'operations', weighted([[1, weight]]))).toThrow(/weight/);
    expect(() => summarizeNumericWeightedSamples(weightedMetric, 'operations', weighted([[1, Number.NaN]]))).toThrow(/finite/);
    expect(() => summarizeNumericWeightedSamples(weightedMetric, 'operations',
      [{ inputRef: { kind: 'observation', id: 'x' }, at: at(0), status: 'missing', weight: 1 } as never])).toThrow();
    expect(() => summarizeNumericWeightedSamples(weightedMetric, 'operations', weighted([[1, 1], [2, 2]], 'same', 0).map(s => ({ ...s, inputRef: { kind: 'observation', id: 'dup' } }))))
      .toThrow(/duplicate/);
    expect(() => summarizeNumericWeightedSamples(weightedMetric, 'operations', weighted([[1, Number.MAX_SAFE_INTEGER], [2, 1]]))).toThrow(/safe integer/);
    const a = summarizeNumericWeightedSamples(weightedMetric, 'operations', weighted([[1, 1]], 'a'));
    const b = summarizeNumericWeightedSamples(weightedMetric, 'requests', weighted([[1, 1]], 'b'));
    expect(() => mergeNumericWeightedStatistics([a, b])).toThrow(/incompatible/);
    expect(() => mergeNumericWeightedStatistics([a, a])).toThrow(/duplicate/);
  });

  it('refuses forged persisted state', () => {
    const state = summarizeNumericWeightedSamples(weightedMetric, 'operations', weighted([[10, 1], [20, 3], [5, 4]]));
    expect(checkedWeightedStatistics(state)).toEqual(state);
    const forged = [
      { ...state, weightedMean: 25 },
      { ...state, weight: 9 },
      { ...state, count: 2 },
      { ...state, thresholds: state.thresholds.map((t, i) => i === 1 ? { ...t, weight: 5 } : t) },
      { ...state, thresholds: state.thresholds.map((t, i) => i === 2 ? { ...t, count: 0 } : t) },
      { ...state, min: { ...state.min!, weight: 2 } },
      { ...state, support: state.support.map((s, i) => i === 0 ? { ...s, weight: 2 } : s) },
      { ...state, methodRef: { id: 'datapipeline.numeric-weighted-mean', version: '2' } },
    ];
    forged.forEach((item, index) => expect(() => checkedWeightedStatistics(item), `forged case ${index}`).toThrow());
  });
});
