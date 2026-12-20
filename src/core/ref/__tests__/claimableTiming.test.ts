// Verbatim unit test migrated from ref-mobile/src/capabilities/claimable/__tests__/claimableTiming.test.ts
import "nsh/test";
import { afterEach, beforeEach, describe, expect, it, jest, test } from "./jestShim";
import { claimableTiming } from '../claimableTiming';

const exactMs = 1_893_456_005_000;
const iso = '2030-01-01T00:00:05Z';
const epoch = '1893456005';

describe('display-only claimable timing', () => {
  it.each([
    { abs_before: epoch },
    { absBefore: Number(epoch) },
    { absBefore: iso },
    { abs_before_epoch: epoch },
    { abs_before: iso, abs_before_epoch: epoch },
  ])('keeps a simple absolute cutoff exact (%j)', predicate => {
    expect(claimableTiming(predicate)).toEqual({ kind: 'cutoff', timestampMs: exactMs });
  });

  it('represents a single absolute inverse as a start, not a deadline', () => {
    expect(claimableTiming({ not: { absBefore: iso, absBeforeEpoch: epoch } })).toEqual({
      kind: 'start',
      timestampMs: exactMs,
    });
  });

  it.each([
    { abs_before: '2030-02-30T00:00:05Z' },
    { abs_before: iso, abs_before_epoch: '1893456006' },
    { abs_before: undefined, abs_before_epoch: epoch },
    { abs_before: iso, absBefore: iso },
    { abs_before_epoch: '9223372036854775807' },
    { abs_before_epoch: 1.5 },
    { rel_before: epoch, last_modified_time: iso },
    { not: { relBefore: epoch } },
    { not: { not: { abs_before_epoch: epoch } } },
    { or: [{ abs_before_epoch: epoch }, { unconditional: true }] },
    { and: [{ abs_before_epoch: epoch }, { unconditional: true }] },
    { unconditional: true },
  ])('omits invalid, non-absolute or compound times (%j)', predicate => {
    expect(claimableTiming(predicate)).toBeUndefined();
  });
});
