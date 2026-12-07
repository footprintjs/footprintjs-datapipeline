import type { ObservationRef, VersionedRef } from '../contracts.js';
import { canonical, ensure } from '../validation.js';
import {
  bag, checkedMetric, chronological, count, finite, inputRef, MAX_NUMERIC_SUPPORT, meanStep, numericDifference,
  numericInstant, numericJson, supportKey, text, type NumericAnchor, type NumericMetricDefinition,
} from './numericStatistics.js';

/**
 * A sample that is itself an average over a counted population — latency per
 * operation over one poll, with the poll's operation count as its weight. The
 * weighted mean is Σ(weight × value) / Σ(weight): the same figure as summing
 * every operation, never a mean of averages.
 */
export type NumericWeightedSample = { readonly inputRef: ObservationRef; readonly at: string } &
  ({ readonly status: 'valid'; readonly value: number; readonly weight: number } | { readonly status: 'missing' | 'invalid' });
/** `weight` is present exactly when the sample is valid. */
export interface NumericWeightedSupport { readonly inputRef: ObservationRef; readonly at: string;
  readonly status: 'valid' | 'missing' | 'invalid'; readonly weight?: number }
export interface NumericWeightedAnchor extends NumericAnchor { readonly weight: number }
/**
 * Per configured threshold: how many weighted samples had a value strictly
 * above it, and how much weight those samples carried. The weight above is
 * the operations in samples whose AVERAGE exceeded the threshold — not the
 * operations that were each slower than it, which an average cannot tell.
 */
export interface NumericWeightedThreshold { readonly threshold: number; readonly eligibleCount: number; readonly count: number;
  readonly eligibleWeight: number; readonly weight: number }
export interface NumericWeightedStatistics { readonly version: 1; readonly methodRef: VersionedRef;
  readonly metric: NumericMetricDefinition; readonly weightUnit: string;
  readonly count: number; readonly zeroWeightCount: number; readonly missingCount: number; readonly invalidCount: number;
  readonly weight: number; readonly weightedMean: number | null;
  readonly min: NumericWeightedAnchor | null; readonly max: NumericWeightedAnchor | null;
  readonly first: NumericWeightedAnchor | null; readonly last: NumericWeightedAnchor | null;
  readonly thresholds: readonly NumericWeightedThreshold[]; readonly support: readonly NumericWeightedSupport[] }
export const NUMERIC_WEIGHTED_STATISTICS_REF = Object.freeze({ id: 'datapipeline.numeric-weighted-mean', version: '1' });

const weightOk = (value: unknown): value is number => count(value);
function weightedSupport(value: unknown): NumericWeightedSupport {
  bag(value, ['inputRef', 'at', 'status', 'weight'], 'Numeric weighted support'); inputRef(value.inputRef);
  const status = value.status;
  ensure(status === 'valid' || status === 'missing' || status === 'invalid', 'Numeric weighted support status is invalid');
  if (status === 'valid') ensure(weightOk(value.weight), 'Numeric sample weights must be nonnegative safe integers');
  else ensure(value.weight === undefined, 'Only valid weighted samples carry a weight');
  return { inputRef: { ...value.inputRef }, at: numericInstant(value.at), status, ...(status === 'valid' && { weight: value.weight as number }) };
}
function weightedAnchor(value: unknown, weighted: readonly NumericWeightedSupport[], label: string): NumericWeightedAnchor {
  bag(value, ['inputRef', 'at', 'value', 'weight'], `Numeric weighted ${label} anchor`); inputRef(value.inputRef);
  const at = numericInstant(value.at), target = value.inputRef;
  ensure(finite(value.value) && weightOk(value.weight) && value.weight > 0, 'Numeric weighted anchors need a finite value and a positive weight');
  ensure(weighted.some(item => item.inputRef.id === target.id && item.at === at && item.weight === value.weight),
    'Numeric weighted anchor is outside positive-weight support');
  return { value: value.value, at, inputRef: { ...value.inputRef }, weight: value.weight };
}
function safeSum(left: number, right: number): number {
  const total = left + right; ensure(Number.isSafeInteger(total), 'Numeric total weight exceeds the safe integer range'); return total;
}

/** Validate persisted weighted statistics; authenticity still belongs to their evidence/store. */
export function checkedWeightedStatistics(input: NumericWeightedStatistics): NumericWeightedStatistics {
  const value = numericJson(input);
  bag(value, ['version', 'methodRef', 'metric', 'weightUnit', 'count', 'zeroWeightCount', 'missingCount', 'invalidCount', 'weight',
    'weightedMean', 'min', 'max', 'first', 'last', 'thresholds', 'support'], 'Numeric weighted statistics');
  ensure(value.version === 1 && canonical(value.methodRef) === canonical(NUMERIC_WEIGHTED_STATISTICS_REF), 'Numeric weighted statistics method revision is unsupported');
  const metric = checkedMetric(value.metric, 'sample-weight'); text(value.weightUnit);
  ensure(Array.isArray(value.support) && value.support.length <= MAX_NUMERIC_SUPPORT, 'Numeric weighted support exceeds 4096');
  const refs = value.support.map(weightedSupport).sort(chronological), seen = new Set<string>();
  for (const item of refs) { ensure(!seen.has(supportKey(item)), 'Numeric weighted support contains duplicate or overlapping observations'); seen.add(supportKey(item)); }
  const valid = refs.filter(item => item.status === 'valid'), weighted = valid.filter(item => item.weight! > 0);
  const total = valid.reduce((sum, item) => safeSum(sum, item.weight!), 0);
  ensure(value.count === valid.length && value.zeroWeightCount === valid.length - weighted.length
    && value.missingCount === refs.filter(item => item.status === 'missing').length
    && value.invalidCount === refs.filter(item => item.status === 'invalid').length && value.weight === total,
  'Numeric weighted counts or total weight disagree with exact support');
  let min: NumericWeightedAnchor | null = null, max: NumericWeightedAnchor | null = null;
  let first: NumericWeightedAnchor | null = null, last: NumericWeightedAnchor | null = null;
  if (weighted.length === 0) ensure(value.weightedMean === null && ['min', 'max', 'first', 'last'].every(key => value[key as keyof NumericWeightedStatistics] === null),
    'Weightless numeric statistics must contain no mean or anchors');
  else {
    ensure(finite(value.weightedMean), 'Numeric weighted mean must be finite');
    min = weightedAnchor(value.min, weighted, 'minimum'); max = weightedAnchor(value.max, weighted, 'maximum');
    first = weightedAnchor(value.first, weighted, 'first'); last = weightedAnchor(value.last, weighted, 'last');
    ensure(min.value <= value.weightedMean && value.weightedMean <= max.value && [first, last].every(item => item.value >= min!.value && item.value <= max!.value),
      'Numeric weighted mean/anchors disagree with extrema');
    ensure(first.inputRef.id === weighted[0]!.inputRef.id && last.inputRef.id === weighted.at(-1)!.inputRef.id,
      'Numeric weighted first/last anchors disagree with chronological support');
    const valueOf = new Map<string, number>();
    for (const item of [min, max, first, last]) {
      const known = valueOf.get(item.inputRef.id);
      ensure(known === undefined || known === item.value, 'Numeric weighted anchors give one observation two values');
      valueOf.set(item.inputRef.id, item.value);
    }
    if (weighted.length === 1) ensure(min.value === max.value, 'A single weighted observation is its own minimum and maximum');
    if (min.value === max.value) ensure(value.weightedMean === min.value, 'Constant weighted observations require the constant as their mean');
    else {
      // The maximum's sample pulls the mean up by at least its share of the range, the minimum's down by its share.
      const range = max.value - min.value, slack = range * 1e-9;
      ensure(value.weightedMean >= min.value + (max.weight / total) * range - slack
        && value.weightedMean <= max.value - (min.weight / total) * range + slack, 'Numeric weighted mean is impossible for its extrema weights');
    }
  }
  ensure(Array.isArray(value.thresholds) && value.thresholds.length === metric.gtThresholds.length, 'Numeric weighted threshold state is incomplete');
  let cached: { ascending: number[]; smallest(k: number): number; largest(k: number): number } | undefined;
  const pool = (low: NumericWeightedAnchor, high: NumericWeightedAnchor) => cached ??= (() => {
    const ascending = weighted.filter(item => item.inputRef.id !== low.inputRef.id && item.inputRef.id !== high.inputRef.id)
      .map(item => item.weight!).sort((a, b) => a - b);
    const prefix = [0]; for (const weight of ascending) prefix.push(prefix.at(-1)! + weight);
    return { ascending, smallest: (k: number) => prefix[k]!, largest: (k: number) => prefix.at(-1)! - prefix[ascending.length - k]! };
  })();
  const thresholds = value.thresholds.map((item, index) => {
    bag(item, ['threshold', 'eligibleCount', 'count', 'eligibleWeight', 'weight'], 'Numeric weighted threshold counter');
    ensure(item.threshold === metric.gtThresholds[index] && item.eligibleCount === weighted.length && item.eligibleWeight === total
      && count(item.count) && item.count <= weighted.length && weightOk(item.weight) && item.weight <= total
      && (item.count === 0) === (item.weight === 0), 'Numeric weighted threshold counters are invalid');
    const threshold = metric.gtThresholds[index]!;
    if (min && max) {
      if (min.value > threshold) ensure(item.count === weighted.length && item.weight === total, 'Numeric weighted threshold contradicts minimum');
      if (max.value <= threshold) ensure(item.count === 0, 'Numeric weighted threshold contradicts maximum');
      if (min.value <= threshold && max.value > threshold) {
        ensure(item.count > 0 && item.count < weighted.length, 'Numeric weighted strict threshold contradicts extrema');
        // The maximum's sample is above, the minimum's is not; the other count − 1 come from the rest.
        const picks = item.count - 1, rest = pool(min, max);
        ensure(picks <= rest.ascending.length && item.weight - max.weight >= rest.smallest(picks) && item.weight - max.weight <= rest.largest(picks),
          'Numeric weighted threshold weight is impossible for its count');
      }
    }
    return { threshold: threshold, eligibleCount: weighted.length, count: item.count, eligibleWeight: total, weight: item.weight };
  });
  ensure(thresholds.every((item, index) => index === 0 || (thresholds[index - 1]!.count >= item.count && thresholds[index - 1]!.weight >= item.weight)),
    'Numeric weighted threshold counters must be monotonic');
  return { version: 1, methodRef: { ...NUMERIC_WEIGHTED_STATISTICS_REF }, metric, weightUnit: value.weightUnit, count: valid.length,
    zeroWeightCount: valid.length - weighted.length, missingCount: value.missingCount, invalidCount: value.invalidCount, weight: total,
    weightedMean: value.weightedMean, min, max, first, last, thresholds, support: refs };
}

function emptyWeighted(metric: NumericMetricDefinition, weightUnit: string): NumericWeightedStatistics {
  return { version: 1, methodRef: { ...NUMERIC_WEIGHTED_STATISTICS_REF }, metric, weightUnit, count: 0, zeroWeightCount: 0,
    missingCount: 0, invalidCount: 0, weight: 0, weightedMean: null, min: null, max: null, first: null, last: null,
    thresholds: metric.gtThresholds.map(threshold => ({ threshold, eligibleCount: 0, count: 0, eligibleWeight: 0, weight: 0 })), support: [] };
}
/** The weighted mean moved toward `value` by `share` of the distance; precision loss is refused. */
function toward(mean: number, value: number, share: number, spread: number, carry: number): readonly [number, number] {
  const delta = numericDifference(value, mean), step = delta * share;
  ensure(delta === 0 || step !== 0, 'Numeric weighted arithmetic underflow would lose a nonzero difference');
  return meanStep(mean, step, spread, carry);
}
const earlier = (a: NumericWeightedAnchor, b: NumericWeightedAnchor) => chronological(a, b) <= 0 ? a : b;
const later = (a: NumericWeightedAnchor, b: NumericWeightedAnchor) => chronological(a, b) >= 0 ? a : b;

/**
 * Summarise samples that are averages over a counted population (the metric's
 * `weighting` must be `sample-weight`; `weightUnit` names what the weight
 * counts, e.g. `operations`). Samples of weight zero stay on the record
 * (`zeroWeightCount`) but take no part in the mean, the anchors or the
 * thresholds: an average over nothing is not a reading. No variance is kept —
 * the spread inside each sample is not recoverable from its average.
 */
export function summarizeNumericWeightedSamples(metric: NumericMetricDefinition, weightUnit: string,
  samples: readonly NumericWeightedSample[]): NumericWeightedStatistics {
  const definition = checkedMetric(metric, 'sample-weight'); text(weightUnit);
  const input = numericJson(samples);
  ensure(Array.isArray(input) && input.length <= MAX_NUMERIC_SUPPORT, 'Numeric weighted samples exceed 4096');
  const values = input.map(item => {
    bag(item, item.status === 'valid' ? ['inputRef', 'at', 'status', 'value', 'weight'] : ['inputRef', 'at', 'status'], 'Numeric weighted sample');
    const checked = weightedSupport({ inputRef: item.inputRef, at: item.at, status: item.status,
      ...(item.status === 'valid' && { weight: (item as { weight: unknown }).weight }) });
    if (checked.status === 'valid') ensure(finite((item as { value: unknown }).value), 'Numeric sample values must be finite');
    return { ...checked, ...(checked.status === 'valid' && { value: (item as { value: number }).value }) };
  }).sort(chronological);
  const seen = new Set<string>(); let total = 0, mean = 0, carry = 0, zero = 0, valid = 0;
  let min: NumericWeightedAnchor | null = null, max: NumericWeightedAnchor | null = null;
  let first: NumericWeightedAnchor | null = null, last: NumericWeightedAnchor | null = null;
  const thresholds = definition.gtThresholds.map(threshold => ({ threshold, eligibleCount: 0, count: 0, eligibleWeight: 0, weight: 0 }));
  for (const item of values) {
    ensure(!seen.has(supportKey(item)), 'Numeric weighted samples contain duplicate or overlapping observations'); seen.add(supportKey(item));
    if (item.status !== 'valid') continue;
    valid++;
    const weight = item.weight!, value = item.value!;
    if (weight === 0) { zero++; continue; }
    const before = total; total = safeSum(total, weight);
    if (before === 0) mean = value;
    else [mean, carry] = toward(mean, value, weight / total, Math.max(max!.value, value) - Math.min(min!.value, value), carry);
    const current = { value, at: item.at, inputRef: { ...item.inputRef }, weight };
    if (!min || value < min.value) min = current;
    if (!max || value > max.value) max = current;
    first ??= current; last = current;
    for (const counter of thresholds) {
      counter.eligibleCount++;
      if (value > counter.threshold) { counter.count++; counter.weight = safeSum(counter.weight, weight); }
    }
  }
  for (const counter of thresholds) counter.eligibleWeight = total;
  return checkedWeightedStatistics({ ...emptyWeighted(definition, weightUnit), count: valid, zeroWeightCount: zero,
    missingCount: values.filter(item => item.status === 'missing').length, invalidCount: values.filter(item => item.status === 'invalid').length,
    weight: total, weightedMean: total ? mean + carry : null, min, max, first, last, thresholds,
    support: values.map(({ inputRef, at, status, weight }) => ({ inputRef, at, status, ...(status === 'valid' && { weight: weight! }) })) });
}

/** Merge disjoint exact support only; a weighted mean cannot deduplicate overlap. */
export function mergeNumericWeightedStatistics(states: readonly NumericWeightedStatistics[]): NumericWeightedStatistics {
  ensure(Array.isArray(states) && states.length > 0 && states.length <= MAX_NUMERIC_SUPPORT, 'Numeric weighted merge needs 1–4096 states');
  const inputs = states.map(checkedWeightedStatistics).sort((a, b) => a.support[0]?.at.localeCompare(b.support[0]?.at ?? '') ?? -1);
  const { metric, weightUnit } = inputs[0]!; let result = emptyWeighted(metric, weightUnit), carry = 0; const seen = new Set<string>();
  for (const state of inputs) {
    ensure(canonical(state.metric) === canonical(metric) && state.weightUnit === weightUnit, 'Numeric weighted metric identities are incompatible');
    for (const item of state.support) { ensure(!seen.has(supportKey(item)), 'Numeric weighted merge has duplicate or overlapping support'); seen.add(supportKey(item)); }
    ensure(seen.size <= MAX_NUMERIC_SUPPORT, 'Numeric weighted merged support exceeds 4096');
    const total = safeSum(result.weight, state.weight);
    let weightedMean = !state.weight ? result.weightedMean : state.weightedMean;
    if (state.weight && result.weight) [weightedMean, carry] = toward(result.weightedMean!, state.weightedMean!, state.weight / total,
      Math.max(result.max!.value, state.max!.value) - Math.min(result.min!.value, state.min!.value), carry);
    const pick = (a: NumericWeightedAnchor | null, b: NumericWeightedAnchor | null, better: (x: number, y: number) => boolean) =>
      !a ? b : !b ? a : better(b.value, a.value) ? b : b.value === a.value ? earlier(a, b) : a;
    result = { ...result, count: result.count + state.count, zeroWeightCount: result.zeroWeightCount + state.zeroWeightCount,
      missingCount: result.missingCount + state.missingCount, invalidCount: result.invalidCount + state.invalidCount,
      weight: total, weightedMean, min: pick(result.min, state.min, (x, y) => x < y), max: pick(result.max, state.max, (x, y) => x > y),
      first: !result.first ? state.first : !state.first ? result.first : earlier(result.first, state.first),
      last: !result.last ? state.last : !state.last ? result.last : later(result.last, state.last),
      thresholds: result.thresholds.map((item, index) => {
        const other = state.thresholds[index]!;
        return { threshold: item.threshold, eligibleCount: item.eligibleCount + other.eligibleCount, count: item.count + other.count,
          eligibleWeight: total, weight: safeSum(item.weight, other.weight) };
      }), support: [...result.support, ...state.support] };
  }
  return checkedWeightedStatistics(result.weightedMean === null ? result : { ...result, weightedMean: result.weightedMean + carry });
}
