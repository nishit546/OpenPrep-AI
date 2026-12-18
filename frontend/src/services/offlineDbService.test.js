import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('./offlineStorageService', () => ({
  openDB: vi.fn(),
  queueOutboxMutation: vi.fn(),
  getPendingMutations: vi.fn(),
  removeOutboxMutation: vi.fn(),
}));

import OfflineDbService from './offlineDbService';
import {
  openDB,
  queueOutboxMutation,
  getPendingMutations,
  removeOutboxMutation,
} from './offlineStorageService';

describe('OfflineDbService compatibility shim', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('opens the canonical database instead of a legacy v1 database', async () => {
    const canonicalDb = { name: 'OpenPrepOfflineDB', version: 3 };
    openDB.mockResolvedValue(canonicalDb);

    await expect(OfflineDbService.openDatabase()).resolves.toBe(canonicalDb);
    expect(openDB).toHaveBeenCalledTimes(1);
    expect(OfflineDbService.DB_VERSION).toBe(3);
  });

  it('queues offline reviews in the canonical outbox_mutations queue', async () => {
    queueOutboxMutation.mockImplementation(async (mutation) => ({ ...mutation, id: 11 }));

    const queued = await OfflineDbService.queueOfflineReview('card-1', 3, {
      interval: 4,
      repetition: 2,
      efactor: 2.5,
    });

    expect(queued.id).toBe(11);
    expect(queueOutboxMutation).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'FLASHCARD_REVIEW',
        entityType: 'Flashcard',
        entityId: 'card-1',
        payload: expect.objectContaining({
          cardId: 'card-1',
          rating: 3,
          score: 3,
          interval: 4,
          repetition: 2,
          efactor: 2.5,
        }),
      })
    );
  });

  it('exposes pending outbox reviews in the legacy review-log shape', async () => {
    getPendingMutations.mockResolvedValue([
      {
        id: 5,
        type: 'FLASHCARD_REVIEW',
        entityId: 'card-5',
        clientTimestamp: '2026-08-01T00:00:00.000Z',
        payload: { cardId: 'card-5', rating: 3, quality: 4, score: 4, clientTimestamp: '2026-08-01T00:00:00.000Z' },
      },
      {
        id: 6,
        type: 'NOTE_UPDATE',
        entityId: 'note-1',
        payload: { noteId: 'note-1' },
      },
    ]);

    const reviews = await OfflineDbService.getQueuedReviews();

    expect(reviews).toHaveLength(1);
    expect(reviews[0]).toMatchObject({
      logId: 5,
      id: 5,
      cardId: 'card-5',
      score: 4,
      reviewedAt: '2026-08-01T00:00:00.000Z',
    });
  });

  it('clears logged batches from the canonical outbox', async () => {
    removeOutboxMutation.mockResolvedValue(undefined);

    await OfflineDbService.clearLoggedBatch([1, 2, null, undefined]);

    expect(removeOutboxMutation).toHaveBeenCalledTimes(2);
    expect(removeOutboxMutation).toHaveBeenCalledWith(1);
    expect(removeOutboxMutation).toHaveBeenCalledWith(2);
  });
});
