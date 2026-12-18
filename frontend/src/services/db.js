/**
 * Compatibility facade for legacy Dexie-based consumers.
 *
 * Cached flashcards are now stored in the canonical IndexedDB engine managed
 * by offlineStorageService, so the app no longer opens a second Dexie database.
 */
import { clear, saveFlashcards, getFlashcards } from './offlineStorageService';

export const db = {
  cachedFlashcards: {
    clear: () => clear('flashcards'),
    bulkPut: (cards) => saveFlashcards(cards),
    toArray: () => getFlashcards(),
  },
};
