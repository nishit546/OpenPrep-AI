/**
 * Compatibility shim for legacy consumers of OfflineDbService.
 *
 * All storage now goes through the canonical offlineStorageService engine and
 * its `outbox_mutations` queue. This avoids opening the same IndexedDB database
 * at an older version or creating a second review queue.
 */
import {
  openDB,
  queueOutboxMutation,
  getPendingMutations,
  removeOutboxMutation,
} from './offlineStorageService';

const isReviewMutation = (mutation) =>
  mutation &&
  (mutation.type === 'FLASHCARD_REVIEW' ||
    mutation.type === 'REVIEW' ||
    mutation.action === 'FLASHCARD_REVIEW');

class OfflineDbService {
  static DB_NAME = 'OpenPrepOfflineDB';
  static DB_VERSION = 3;

  static openDatabase() {
    return openDB();
  }

  /**
   * Pushes an offline review session log event into the canonical outbox queue.
   */
  static async queueOfflineReview(cardId, rating, sm2Data = {}) {
    const now = new Date().toISOString();
    return queueOutboxMutation({
      type: 'FLASHCARD_REVIEW',
      action: 'FLASHCARD_REVIEW',
      entityType: 'Flashcard',
      entityId: cardId,
      url: `/api/flashcards/${cardId}/review`,
      method: 'PUT',
      payload: {
        cardId,
        rating,
        quality: sm2Data.quality ?? rating,
        score: sm2Data.quality ?? sm2Data.score ?? rating,
        interval: sm2Data.interval,
        repetition: sm2Data.repetition ?? sm2Data.repetitions,
        efactor: sm2Data.efactor,
        clientTimestamp: now,
      },
      clientTimestamp: now,
    });
  }

  /**
   * Fetches pending review mutations in the legacy review-log shape expected
   * by the service worker and status badge.
   */
  static async getQueuedReviews() {
    const pending = await getPendingMutations();
    return pending.filter(isReviewMutation).map((mutation) => {
      const payload = mutation.payload || {};
      return {
        ...mutation,
        logId: mutation.id,
        cardId: payload.cardId || payload.flashcardId || mutation.entityId,
        rating: payload.rating,
        score: payload.score ?? payload.quality ?? payload.rating,
        quality: payload.quality ?? payload.score ?? payload.rating,
        interval: payload.interval,
        repetition: payload.repetition ?? payload.repetitions,
        efactor: payload.efactor,
        reviewedAt: payload.clientTimestamp || mutation.clientTimestamp,
      };
    });
  }

  /**
   * Clears successfully replayed entries from the canonical outbox queue.
   */
  static async clearLoggedBatch(logIds = []) {
    const ids = (Array.isArray(logIds) ? logIds : [logIds]).filter(
      (id) => id !== undefined && id !== null
    );
    await Promise.all(ids.map((id) => removeOutboxMutation(id)));
  }
}

export default OfflineDbService;
