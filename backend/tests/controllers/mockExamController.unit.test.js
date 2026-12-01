const { MockExamSession, User } = require('../../models');
const { sequelize } = require('../../config/db');
const mockExamController = require('../../controllers/mockExamController');
const userController = require('../../controllers/userController');
const { snapshotPolicy } = require('../../services/examTimingPolicy');

function createRes() {
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
  return res;
}

describe('mockExamController timing accommodations', () => {
  const fakeTx = { LOCK: { UPDATE: 'UPDATE' } };

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(sequelize, 'transaction').mockImplementation(async (cb) => cb(fakeTx));
  });

  it('snapshots user policy once at start and resumes without double-applying extensions', async () => {
    const user = { id: 'user-1', examTimingPolicy: { extraTimePercent: 50, breakSeconds: 600 } };
    vi.spyOn(User, 'findByPk').mockResolvedValue(user);

    const createdSession = {
      id: 'sess-1',
      userId: 'user-1',
      examId: 'exam-1',
      startTime: new Date(),
      status: 'started',
      timingPolicy: snapshotPolicy(user.examTimingPolicy, new Date()),
      pausedSeconds: 0,
      pauseStartedAt: null,
      timingEvents: [],
      answers: {},
      violationsCount: 0,
      toJSON() {
        return { ...this };
      },
    };

    const findOneSpy = vi
      .spyOn(MockExamSession, 'findOne')
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(createdSession);
    const createSpy = vi.spyOn(MockExamSession, 'create').mockResolvedValue(createdSession);

    const req1 = { params: { id: 'exam-1' }, user: { id: 'user-1' }, body: { extraTimePercent: 100 } };
    const res1 = createRes();
    await mockExamController.startMockExam(req1, res1);

    expect(res1.statusCode).toBe(201);
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(res1.body.data.timingPolicy.extraTimePercent).toBe(50);
    expect(res1.body.data.timing.timingCategory).toBe('accommodated');

    // User changes preferences mid-attempt; duplicate start resumes existing snapshot unchanged
    user.examTimingPolicy = { extraTimePercent: 100, breakSeconds: 900 };
    const req2 = { params: { id: 'exam-1' }, user: { id: 'user-1' }, body: {} };
    const res2 = createRes();
    await mockExamController.startMockExam(req2, res2);

    expect(findOneSpy).toHaveBeenCalledTimes(2);
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(res2.statusCode).toBe(200);
    expect(res2.body.data.resumed).toBe(true);
    expect(res2.body.data.timingPolicy.extraTimePercent).toBe(50);
  });

  it('enforces ownership on heartbeat, sync, break, and submit', async () => {
    vi.spyOn(MockExamSession, 'findOne').mockResolvedValue(null);

    const req = { params: { sessionId: 'sess-other' }, user: { id: 'user-2' }, body: { action: 'start' } };
    for (const handler of [
      mockExamController.submitHeartbeat,
      mockExamController.syncMockExam,
      mockExamController.toggleBreak,
      mockExamController.submitMockExam,
    ]) {
      const res = createRes();
      await handler(req, res);
      expect(res.statusCode).toBe(404);
    }
  });

  it('records audited break events and clamps pausedSeconds to policy limit', async () => {
    const startTime = new Date(Date.now() - 120_000);
    const session = {
      id: 'sess-1',
      userId: 'user-1',
      examId: 'exam-1',
      startTime,
      status: 'started',
      timingPolicy: snapshotPolicy({ extraTimePercent: 25, breakSeconds: 60 }, startTime),
      pausedSeconds: 0,
      pauseStartedAt: null,
      timingEvents: [],
      save: vi.fn().mockResolvedValue(true),
    };
    vi.spyOn(MockExamSession, 'findOne').mockResolvedValue(session);

    const startRes = createRes();
    await mockExamController.toggleBreak(
      { params: { sessionId: 'sess-1' }, user: { id: 'user-1' }, body: { action: 'start' } },
      startRes
    );
    expect(startRes.statusCode).toBe(200);
    expect(session.pauseStartedAt).toBeInstanceOf(Date);
    expect(session.timingEvents).toHaveLength(1);
    expect(session.timingEvents[0].action).toBe('break_started');

    // Simulate pause started 90s ago (exceeds 60s allowance)
    session.pauseStartedAt = new Date(Date.now() - 90_000);
    const endRes = createRes();
    await mockExamController.toggleBreak(
      { params: { sessionId: 'sess-1' }, user: { id: 'user-1' }, body: { action: 'end' } },
      endRes
    );
    expect(endRes.statusCode).toBe(200);
    expect(session.pausedSeconds).toBe(60);
    expect(session.pauseStartedAt).toBeNull();
    expect(session.timingEvents).toHaveLength(2);
    expect(session.timingEvents[1].action).toBe('break_ended');
  });

  it('marks expired sessions and rejects late heartbeat or submit with 409', async () => {
    const expiredStart = new Date(Date.now() - 4 * 3600 * 1000);
    const session = {
      id: 'sess-exp',
      userId: 'user-1',
      examId: 'exam-1',
      startTime: expiredStart,
      status: 'started',
      timingPolicy: snapshotPolicy({}, expiredStart),
      pausedSeconds: 0,
      pauseStartedAt: null,
      timingEvents: [],
      save: vi.fn().mockResolvedValue(true),
    };
    vi.spyOn(MockExamSession, 'findOne').mockResolvedValue(session);

    const res = createRes();
    await mockExamController.submitHeartbeat(
      { params: { sessionId: 'sess-exp' }, user: { id: 'user-1' }, body: { answers: {} } },
      res
    );
    expect(res.statusCode).toBe(409);
    expect(session.status).toBe('expired');
    expect(session.save).toHaveBeenCalled();
  });

  it('rejects diagnostic fields when updating user exam timing policy', async () => {
    const res = createRes();
    await userController.updateExamTimingPolicy(
      { user: { id: 'user-1' }, body: { extraTimePercent: 25, diagnosis: 'dyslexia' } },
      res,
      vi.fn()
    );
    expect(res.statusCode).toBe(400);
    expect(res.body.success).toBe(false);
  });
});
