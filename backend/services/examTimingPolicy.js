const STANDARD_SECTION_SECONDS = 60 * 60;
const SECTION_COUNT = 3;
const MAX_EXTRA_PERCENT = 100;
const MAX_BREAK_SECONDS = 15 * 60;

const DISALLOWED_DIAGNOSIS_KEYS = new Set([
  'diagnosis',
  'diagnoses',
  'medicalCondition',
  'medical_condition',
  'condition',
  'disability',
  'medicalRecord',
  'medical_record',
]);

/**
 * Validates and normalizes user-level exam timing accommodation preferences
 * without collecting any medical or diagnostic information.
 * @param {object} input
 * @returns {{ extraTimePercent: number, breakSeconds: number }}
 */
function validatePolicyInput(input = {}) {
  const safeInput = input && typeof input === 'object' && !Array.isArray(input) ? input : {};

  for (const key of Object.keys(safeInput)) {
    if (DISALLOWED_DIAGNOSIS_KEYS.has(key)) {
      throw new RangeError('Diagnostic or medical information is not accepted');
    }
  }

  const extraTimePercent = safeInput.extraTimePercent ?? 0;
  const breakSeconds = safeInput.breakSeconds ?? 0;

  if (
    !Number.isInteger(extraTimePercent) ||
    extraTimePercent < 0 ||
    extraTimePercent > MAX_EXTRA_PERCENT ||
    !Number.isInteger(breakSeconds) ||
    breakSeconds < 0 ||
    breakSeconds > MAX_BREAK_SECONDS
  ) {
    throw new RangeError(
      `Invalid exam timing accommodation: extraTimePercent must be 0-${MAX_EXTRA_PERCENT} and breakSeconds must be 0-${MAX_BREAK_SECONDS}`
    );
  }

  return { extraTimePercent, breakSeconds };
}

/**
 * Creates an immutable policy snapshot anchored to the server start timestamp.
 * @param {object} input
 * @param {Date|string|number} startedAt
 * @returns {Readonly<object>}
 */
function snapshotPolicy(input = {}, startedAt = new Date()) {
  const { extraTimePercent, breakSeconds } = validatePolicyInput(input);
  const startDate = new Date(startedAt);
  if (Number.isNaN(startDate.getTime())) {
    throw new RangeError('Invalid start timestamp');
  }

  const sectionSeconds = Math.round(STANDARD_SECTION_SECONDS * (1 + extraTimePercent / 100));
  const totalSeconds = SECTION_COUNT * sectionSeconds;
  const isAccommodated = extraTimePercent > 0 || breakSeconds > 0;
  const timingCategory = isAccommodated ? 'accommodated' : 'standard';

  return Object.freeze({
    extraTimePercent,
    breakSeconds,
    sectionSeconds,
    totalSections: SECTION_COUNT,
    totalSeconds,
    isAccommodated,
    timingCategory,
    startedAt: startDate.toISOString(),
    expiresAt: new Date(startDate.getTime() + totalSeconds * 1000).toISOString(),
  });
}

/**
 * Computes authoritative server timing state from a snapshotted policy.
 * @param {object} policy
 * @param {Date|string|number} now
 * @param {number} pausedSeconds
 * @param {Date|string|number|null} pauseStartedAt
 * @returns {object}
 */
function timingState(policy, now = new Date(), pausedSeconds = 0, pauseStartedAt = null) {
  const effectivePolicy = policy && policy.sectionSeconds ? policy : snapshotPolicy({}, now);
  const nowMs = new Date(now).getTime();
  const startMs = new Date(effectivePolicy.startedAt).getTime();

  const wallSeconds = Math.max(0, Math.floor((nowMs - startMs) / 1000));
  const currentPause = pauseStartedAt
    ? Math.max(0, Math.floor((nowMs - new Date(pauseStartedAt).getTime()) / 1000))
    : 0;
  const safePausedSeconds = Math.max(0, pausedSeconds || 0);
  const rawPausedTotal = safePausedSeconds + currentPause;
  const consumedBreak = Math.min(effectivePolicy.breakSeconds, rawPausedTotal);
  const elapsed = Math.max(0, wallSeconds - consumedBreak);
  const total = SECTION_COUNT * effectivePolicy.sectionSeconds;
  const expired = elapsed >= total;
  const active = expired
    ? SECTION_COUNT - 1
    : Math.min(SECTION_COUNT - 1, Math.floor(elapsed / effectivePolicy.sectionSeconds));
  const elapsedTimeLeft = expired
    ? 0
    : Math.max(
        0,
        Math.min(effectivePolicy.sectionSeconds, (active + 1) * effectivePolicy.sectionSeconds - elapsed)
      );

  const isAccommodated =
    effectivePolicy.extraTimePercent > 0 || effectivePolicy.breakSeconds > 0;
  const timingCategory = isAccommodated ? 'accommodated' : 'standard';
  const breakRemainingSeconds = Math.max(0, effectivePolicy.breakSeconds - consumedBreak);
  const isPaused = Boolean(pauseStartedAt) && breakRemainingSeconds > 0 && !expired;

  return {
    expired,
    activeSectionIndex: active,
    elapsedTimeLeft,
    totalRemainingSeconds: Math.max(0, total - elapsed),
    expiresAt: new Date(startMs + (total + consumedBreak) * 1000).toISOString(),
    breakRemainingSeconds,
    consumedBreakSeconds: consumedBreak,
    isPaused,
    isAccommodated,
    timingCategory,
    accommodation: {
      extraTimePercent: effectivePolicy.extraTimePercent,
      breakSeconds: effectivePolicy.breakSeconds,
    },
  };
}

/**
 * Summarizes completed mock exam sessions grouped by standard vs accommodated timing
 * so result comparisons remain transparent.
 * @param {Array<object>} sessions
 * @returns {object}
 */
function buildResultComparison(sessions = []) {
  const buckets = {
    standard: [],
    accommodated: [],
  };

  const attempts = sessions.map((session) => {
    const policy = session.timingPolicy && session.timingPolicy.sectionSeconds
      ? session.timingPolicy
      : { extraTimePercent: 0, breakSeconds: 0, sectionSeconds: STANDARD_SECTION_SECONDS };
    const isAccommodated = (policy.extraTimePercent || 0) > 0 || (policy.breakSeconds || 0) > 0;
    const timingCategory = isAccommodated ? 'accommodated' : 'standard';
    const score = typeof session.score === 'number' ? session.score : 0;

    if (session.status === 'submitted') {
      buckets[timingCategory].push(score);
    }

    return {
      sessionId: session.id,
      examId: session.examId,
      status: session.status,
      score,
      startTime: session.startTime,
      endTime: session.endTime,
      timingCategory,
      isAccommodated,
      timingPolicy: {
        extraTimePercent: policy.extraTimePercent || 0,
        breakSeconds: policy.breakSeconds || 0,
        sectionSeconds: policy.sectionSeconds || STANDARD_SECTION_SECONDS,
      },
    };
  });

  const summarize = (scores) => ({
    count: scores.length,
    averageScore: scores.length > 0
      ? Number((scores.reduce((sum, s) => sum + s, 0) / scores.length).toFixed(2))
      : null,
    bestScore: scores.length > 0 ? Math.max(...scores) : null,
  });

  return {
    standard: summarize(buckets.standard),
    accommodated: summarize(buckets.accommodated),
    attempts,
  };
}

module.exports = {
  STANDARD_SECTION_SECONDS,
  SECTION_COUNT,
  MAX_EXTRA_PERCENT,
  MAX_BREAK_SECONDS,
  validatePolicyInput,
  snapshotPolicy,
  timingState,
  buildResultComparison,
};
