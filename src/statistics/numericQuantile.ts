import { ensure } from '../validation.js';
import { checkedStatistics, type NumericStatistics } from './numericStatistics.js';
import { checkedWeightedStatistics, type NumericWeightedStatistics } from './numericWeighted.js';

/** One end of a quantile range; `inclusive: false` means the value lies strictly beyond it. */
export interface NumericRangeBound { readonly value: number; readonly inclusive: boolean }
/**
 * Where the nearest-rank quantile lies, read from the stored strict `>`
 * threshold counts and the min/max anchors. It is a RANGE between two
 * configured thresholds, never an interpolated point: the stored state does
 * not know where inside a bucket the values fell.
 */
export interface NumericQuantileRange { readonly quantile: number; readonly basis: 'samples' | 'weight';
  readonly rank: number; readonly total: number; readonly lower: NumericRangeBound; readonly upper: NumericRangeBound }

/**
 * Smallest integer ≥ q·n, computed exactly: q is read as the decimal it was
 * written as (0.7, not the binary 0.69999…), so neither rounding in q·n nor a
 * large total moves the rank.
 */
function nearestRank(quantile: number, total: number): number {
  const [mantissa, exponent = '0'] = String(quantile).split('e');
  const [whole, fraction = ''] = mantissa!.split('.');
  const scale = fraction.length - Number(exponent);
  const numerator = BigInt(whole! + fraction) * BigInt(total) * (scale < 0 ? 10n ** BigInt(-scale) : 1n);
  const denominator = scale > 0 ? 10n ** BigInt(scale) : 1n;
  const rank = (numerator + denominator - 1n) / denominator;
  return Math.max(1, Number(rank));
}

/**
 * The range holding the nearest-rank `quantile` (0 < q ≤ 1) of stored
 * statistics. `basis: 'samples'` ranks samples; `basis: 'weight'` (weighted
 * statistics only) ranks units of weight — but a unit inherits its sample's
 * AVERAGE, so a weight-basis p95 is the 95th percentile of operations
 * placed at their poll's average, not of individual operation latencies.
 * Returns `null` when nothing was counted.
 */
export function numericQuantileRange(state: NumericStatistics | NumericWeightedStatistics, quantile: number,
  basis: 'samples' | 'weight' = 'samples'): NumericQuantileRange | null {
  ensure(typeof quantile === 'number' && quantile > 0 && quantile <= 1, 'Numeric quantile must be greater than 0 and at most 1');
  ensure(basis === 'samples' || basis === 'weight', 'Numeric quantile basis must be samples or weight');
  const weighted = state !== null && typeof state === 'object' && 'weightedMean' in state;
  ensure(weighted || basis === 'samples', 'A weight-basis quantile needs weighted statistics');
  const checked = weighted ? checkedWeightedStatistics(state as NumericWeightedStatistics) : checkedStatistics(state as NumericStatistics);
  if (!checked.min || !checked.max) return null;
  const total = basis === 'weight' ? (checked as NumericWeightedStatistics).weight
    : weighted ? checked.count - (checked as NumericWeightedStatistics).zeroWeightCount : checked.count;
  const above = (index: number) => basis === 'weight'
    ? (checked as NumericWeightedStatistics).thresholds[index]!.weight : checked.thresholds[index]!.count;
  const rank = nearestRank(quantile, total), thresholds = checked.metric.gtThresholds, min = checked.min.value, max = checked.max.value;
  let index = thresholds.findIndex((_, i) => total - above(i) >= rank);
  if (index === -1) index = thresholds.length;
  const floor = index === 0 ? null : thresholds[index - 1]!, ceiling = index === thresholds.length ? null : thresholds[index]!;
  const lower = floor === null || min > floor ? { value: min, inclusive: true } : { value: floor, inclusive: false };
  const upper = ceiling === null || max < ceiling ? { value: max, inclusive: true } : { value: ceiling, inclusive: true };
  return { quantile, basis, rank, total, lower, upper };
}
