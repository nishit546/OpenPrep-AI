const {
  STANDARD_SECTION_SECONDS,
  MAX_EXTRA_PERCENT,
  MAX_BREAK_SECONDS,
  validatePolicyInput,
  snapshotPolicy,
  timingState,
  buildResultComparison,
} = require('../../services/examTimingPolicy');

describe('examTimingPolicy', () => {
  const start = new Date('2026-11-27T00:00:00.000Z');

  it('retains standard timing by default and snapshots extended deadlines from server start', () => {
    const standard = snapshotPolicy({}, start);
    const extended = snapshotPolicy({ extraTimePercent: 50, breakSeconds: 600 }, start);

    expect(standard.sectionSeconds).toBe(STANDARD_SECTION_SECONDS);
    expect(standard.isAccommodated).toBe(false);
    expect(standard.timingCategory).toBe('standard');

    expect(extended.sectionSeconds).toBe(5400);
    expect(extended.isAccommodated).toBe(true);
    expect(extended.timingCategory).toBe('accommodated');

    expect(timingState(standard, new Date(start.getTime() + 3601_000)).activeSectionIndex).toBe(1);
    expect(timingState(extended, new Date(start.getTime() + 3601_000)).activeSectionIndex).toBe(0);
    expect(timingState(extended, new Date(start.getTime() + 16_200_000)).expired).toBe(true);
  });

  it('freezes the effective clock during bounded breaks and resumes once exhausted', () => {
    const policy = snapshotPolicy({ breakSeconds: 60 }, start);
    const now = new Date(start.getTime() + 120_000);

    // Pause started at +30s; by +120s only 60s of break is allowed, so 60s of exam time elapsed
    const whilePaused = timingState(policy, now, 0, new Date(start.getTime() + 30_000));
    expect(whilePaused.elapsedTimeLeft).toBe(3540);
    expect(whilePaused.breakRemainingSeconds).toBe(0);
    expect(whilePaused.isPaused).toBe(false);

    // Resumed after 30s break; 90s of exam time elapsed
    const afterResume = timingState(policy, now, 30, null);
    expect(afterResume.elapsedTimeLeft).toBe(3510);
    expect(afterResume.breakRemainingSeconds).toBe(30);
  });

  it('rejects out-of-range, non-integer, and diagnostic/medical fields', () => {
    expect(() => snapshotPolicy({ extraTimePercent: MAX_EXTRA_PERCENT + 1 }, start)).toThrow(RangeError);
    expect(() => snapshotPolicy({ breakSeconds: MAX_BREAK_SECONDS + 1 }, start)).toThrow(RangeError);
    expect(() => snapshotPolicy({ breakSeconds: -1 }, start)).toThrow(RangeError);
    expect(() => snapshotPolicy({ extraTimePercent: '50' }, start)).toThrow(RangeError);
    expect(() => validatePolicyInput({ extraTimePercent: 25, diagnosis: 'ADHD' })).toThrow(RangeError);
    expect(() => validatePolicyInput({ medicalCondition: 'anxiety' })).toThrow(RangeError);
  });

  it('groups result comparisons separately for standard vs accommodated attempts', () => {
    const comparison = buildResultComparison([
      { id: 's1', examId: 'e1', status: 'submitted', score: 80, timingPolicy: { extraTimePercent: 0, breakSeconds: 0, sectionSeconds: 3600 } },
      { id: 's2', examId: 'e1', status: 'submitted', score: 90, timingPolicy: { extraTimePercent: 50, breakSeconds: 300, sectionSeconds: 5400 } },
      { id: 's3', examId: 'e1', status: 'expired', score: 0, timingPolicy: { extraTimePercent: 0, breakSeconds: 0, sectionSeconds: 3600 } },
    ]);

    expect(comparison.standard).toEqual({ count: 1, averageScore: 80, bestScore: 80 });
    expect(comparison.accommodated).toEqual({ count: 1, averageScore: 90, bestScore: 90 });
    expect(comparison.attempts.map((a) => a.timingCategory)).toEqual(['standard', 'accommodated', 'standard']);
  });
});
