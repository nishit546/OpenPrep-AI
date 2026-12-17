import { describe, it, expect, vi, beforeEach } from 'vitest';
const request = require('supertest');
const express = require('express');

const deckImportController = require('../../controllers/deckImportController');
const deckImporterService = require('../../services/deckImporterService');

function buildTestApp(userId = 'user-1') {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { id: userId };
    next();
  });
  app.post('/api/deck-import/preview', deckImportController.previewImport);
  app.post('/api/deck-import/finalize', deckImportController.finalizeImport);
  return app;
}

describe('deckImportController', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('returns 400 when preview input is missing', async () => {
    const app = buildTestApp();
    const res = await request(app).post('/api/deck-import/preview').send({});
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('MISSING_INPUT');
  });

  it('returns 200 with validated import plan on preview', async () => {
    const app = buildTestApp();
    vi.spyOn(deckImporterService, 'previewDeckImport').mockResolvedValueOnce({
      planId: 'plan-1',
      planVersion: '1.0',
      baseRevision: 'v1:abc',
      summary: { newCount: 1, conflictCount: 0, exactDuplicateCount: 0, invalidCount: 0 },
      items: [],
      errors: [],
    });

    const res = await request(app)
      .post('/api/deck-import/preview')
      .send({ text: 'Cell\tBasic unit of life', deckId: 'deck-1' });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.planId).toBe('plan-1');
  });

  it('returns 409 on stale deck revision during finalize and 200 on idempotent replay', async () => {
    const app = buildTestApp();
    const commitSpy = vi.spyOn(deckImporterService, 'commitDeckImport');

    commitSpy.mockRejectedValueOnce(
      new deckImporterService.ImportPlanError(
        'Deck has changed since preview.',
        409,
        'STALE_DECK_REVISION',
        { expectedRevision: 'v1:abc', currentRevision: 'v2:def' }
      )
    );

    const staleRes = await request(app)
      .post('/api/deck-import/finalize')
      .send({ planId: 'plan-1', expectedRevision: 'v1:abc' });

    expect(staleRes.status).toBe(409);
    expect(staleRes.body.code).toBe('STALE_DECK_REVISION');

    commitSpy.mockResolvedValueOnce({
      success: true,
      planId: 'plan-1',
      deckId: 'deck-1',
      deckRevision: 'v2:def',
      idempotentReplay: true,
    });

    const replayRes = await request(app)
      .post('/api/deck-import/finalize')
      .send({ planId: 'plan-1', idempotencyKey: 'idem-1' });

    expect(replayRes.status).toBe(200);
    expect(replayRes.body.data.idempotentReplay).toBe(true);
  });
});
