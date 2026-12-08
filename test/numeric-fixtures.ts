import type { NumericMetricDefinition, NumericSample } from '../src/statistics/numericStatistics.js';
import type { NumericWeightedSample } from '../src/statistics/numericWeighted.js';

export const metric: NumericMetricDefinition = {
  sourceRef: { id: 'synthetic-gauge-source', version: '1' }, metricRef: { id: 'synthetic-sample-value', version: '1' },
  unit: 'example-unit', grain: 'retained-observation', weighting: 'equal-per-sample', clock: 'collection',
  dimensions: { entity: 'synthetic-a' }, populationRef: { id: 'selected-population', version: '1' },
  retentionPolicyRef: { id: 'selection-policy', version: '1' }, gtThresholds: [0, 3, 8],
};
export function samples(values: readonly number[], prefix = 'sample', start = 0): NumericSample[] {
  return values.map((value, index) => ({ inputRef: { kind: 'observation', id: `${prefix}-${index}` },
    at: new Date(Date.UTC(2026, 9, 18, 0, start + index)).toISOString(), status: 'valid', value }));
}

export const weightedMetric: NumericMetricDefinition = { ...metric, metricRef: { id: 'synthetic-mean-per-operation', version: '1' },
  weighting: 'sample-weight', gtThresholds: [0, 8, 15] };
export const at = (minute: number) => new Date(Date.UTC(2026, 9, 18, 0, minute)).toISOString();
export function weighted(pairs: readonly (readonly [number, number])[], prefix = 'poll', start = 0): NumericWeightedSample[] {
  return pairs.map(([value, weight], index) => ({ inputRef: { kind: 'observation', id: `${prefix}-${index}` },
    at: at(start + index), status: 'valid', value, weight }));
}

