type ClaimableTiming = Readonly<{ kind: 'cutoff' | 'start' | 'estimated-start'; timestampMs: number }>;

function predicateFields(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function epochMillis(value: unknown): number | undefined {
  const seconds = typeof value === 'string' && /^\d{1,13}$/.test(value) ? Number(value) : value;
  // Only show instants that JS Date can represent at full-second accuracy.
  return typeof seconds === 'number' &&
    Number.isSafeInteger(seconds) &&
    seconds >= 0 &&
    seconds <= 8_640_000_000_000
    ? seconds * 1000
    : undefined;
}

function absoluteMillis(value: unknown): number | undefined {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value))
    return epochMillis(value);
  const millis = Date.parse(value);
  // Date.parse may roll an invalid calendar day into the next month.
  return millis >= 0 && Number.isFinite(millis) && new Date(millis).toISOString().replace('.000Z', 'Z') === value
    ? millis
    : undefined;
}

function readAbsoluteBoundary(value: unknown): number | undefined {
  const fields = predicateFields(value);
  if (!fields) return undefined;
  const keys = Object.keys(fields);
  const absolute = keys.filter(key => key === 'abs_before' || key === 'absBefore');
  const epoch = keys.filter(key => key === 'abs_before_epoch' || key === 'absBeforeEpoch');
  if (keys.length === 0 || keys.length !== absolute.length + epoch.length || absolute.length > 1 || epoch.length > 1)
    return undefined;
  if (absolute.length === 0) return epochMillis(fields[epoch[0]]);
  const millis = absoluteMillis(fields[absolute[0]]);
  return epoch.length === 0 || millis === epochMillis(fields[epoch[0]]) ? millis : undefined;
}

// Public presentation only. Neither a boundary nor the absence of one
// authorizes a claim. Do not flatten OR/AND/nested NOT into a single deadline,
// and never use last_modified_time as the origin of a relative predicate.
export function claimableTiming(predicate: unknown, nextEligibleAt?: number): ClaimableTiming | undefined {
  const fields = predicateFields(predicate);
  const keys = fields && Object.keys(fields);
  const start = keys?.length === 1 && keys[0] === 'not';
  const timestampMs = readAbsoluteBoundary(start ? fields?.not : fields);
  if (timestampMs !== undefined) return { kind: start ? 'start' : 'cutoff', timestampMs };
  // Preserve the existing eligibility evaluator's computed next transition.
  // This is an estimate for a locked record, not a single absolute predicate.
  const estimatedStartMs = epochMillis(nextEligibleAt);
  return estimatedStartMs === undefined ? undefined : { kind: 'estimated-start', timestampMs: estimatedStartMs };
}
