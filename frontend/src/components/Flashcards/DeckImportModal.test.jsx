import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';
import DeckImportModal from './DeckImportModal';
import API from '../../services/api';

vi.mock('../../services/api.js', () => ({
  default: {
    post: vi.fn(),
  },
}));

describe('DeckImportModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders modal when open with Anki and Quizlet tabs', () => {
    render(<DeckImportModal isOpen={true} onClose={vi.fn()} />);
    expect(screen.getByText('Bi-Directional Deck Importer')).toBeInTheDocument();
    expect(screen.getByText('Anki Package (.apkg)')).toBeInTheDocument();
    expect(screen.getByText(/Quizlet/i)).toBeInTheDocument();
  });

  it('switches to Quizlet tab and parses pasted text preview with cloze detection', async () => {
    render(<DeckImportModal isOpen={true} onClose={vi.fn()} />);

    // Switch to quizlet tab
    fireEvent.click(screen.getByText(/Quizlet/i));

    // Find textarea and type TSV input with cloze
    const textarea = screen.getByPlaceholderText(/Term 1/i);
    fireEvent.change(textarea, {
      target: {
        value: 'Cardiac output\tVolume of blood pumped by the {{c1::left ventricle::chamber}} per minute\nStroke volume\tVolume pumped per beat',
      },
    });

    expect(await screen.findByText(/1 Cloze Deletion/i)).toBeInTheDocument();
    const matchingElements = screen.getAllByText(/Cardiac output/i);
    expect(matchingElements.length).toBeGreaterThan(0);
  });

  it('calls /api/decks/import/quizlet when Quizlet text is submitted', async () => {
    API.post.mockResolvedValueOnce({
      data: { success: true, message: 'Imported 2 cards', count: 2 },
    });

    const onImportSuccess = vi.fn();
    render(<DeckImportModal isOpen={true} onClose={vi.fn()} onImportSuccess={onImportSuccess} />);

    // Switch to quizlet tab
    fireEvent.click(screen.getByText(/Quizlet/i));

    const textarea = screen.getByPlaceholderText(/Term 1/i);
    fireEvent.change(textarea, {
      target: { value: 'Cell\tBasic unit of life' },
    });

    const importBtn = screen.getByRole('button', { name: /Start Import/i });
    fireEvent.click(importBtn);

    await waitFor(() => {
      expect(API.post).toHaveBeenCalledWith(
        '/decks/import/quizlet',
        expect.objectContaining({
          text: 'Cell\tBasic unit of life',
        }),
        expect.any(Object)
      );
    });
  });

  it('supports validated preview, conflict resolution, and stale-deck preview recovery', async () => {
    // 1st preview returns a conflict and a validation error
    API.post
      .mockResolvedValueOnce({
        data: {
          success: true,
          data: {
            planId: 'plan-1',
            planVersion: '1.0',
            deckId: 'deck-1',
            baseRevision: 'v1:old',
            summary: { newCount: 0, exactDuplicateCount: 0, conflictCount: 1, invalidCount: 1 },
            errors: [{ row: 2, message: 'Row 2 is missing a back/answer.' }],
            items: [
              {
                rowNumber: 1,
                conflictId: 'row_1',
                status: 'conflict',
                action: 'skip',
                allowedActions: ['skip', 'replace', 'keep_both'],
                card: { front: 'Osmosis', back: 'New answer' },
                existingCard: { id: 'c1', front: 'Osmosis', back: 'Old answer' },
              },
            ],
          },
        },
      })
      // 1st commit fails with 409 STALE_DECK_REVISION
      .mockRejectedValueOnce({
        response: {
          status: 409,
          data: {
            success: false,
            code: 'STALE_DECK_REVISION',
            message: 'Deck changed since preview. Refresh preview.',
          },
        },
      })
      // Refresh preview returns updated revision v2:fresh
      .mockResolvedValueOnce({
        data: {
          success: true,
          data: {
            planId: 'plan-2',
            planVersion: '1.0',
            deckId: 'deck-1',
            baseRevision: 'v2:fresh',
            summary: { newCount: 0, exactDuplicateCount: 0, conflictCount: 1, invalidCount: 0 },
            errors: [],
            items: [
              {
                rowNumber: 1,
                conflictId: 'row_1',
                status: 'conflict',
                action: 'skip',
                allowedActions: ['skip', 'replace', 'keep_both'],
                card: { front: 'Osmosis', back: 'New answer' },
                existingCard: { id: 'c1', front: 'Osmosis', back: 'Updated old answer' },
              },
            ],
          },
        },
      })
      // 2nd commit succeeds
      .mockResolvedValueOnce({
        data: { success: true, data: { planId: 'plan-2', deckId: 'deck-1', createdCount: 0, replacedCount: 1 } },
      });

    const onImportSuccess = vi.fn();
    render(
      <DeckImportModal
        isOpen={true}
        onClose={vi.fn()}
        onImportSuccess={onImportSuccess}
        defaultDeckId="deck-1"
      />
    );

    fireEvent.click(screen.getByText(/Quizlet/i));
    fireEvent.change(screen.getByPlaceholderText(/Term 1/i), {
      target: { value: 'Osmosis\tNew answer\nBadLine' },
    });

    fireEvent.click(screen.getByRole('button', { name: /Preview & Validate/i }));

    expect(await screen.findByText(/Row 2: Row 2 is missing a back\/answer\./i)).toBeInTheDocument();
    expect(screen.getByText(/Conflicting Answers/i)).toBeInTheDocument();

    // Select 'replace' for the conflict
    const select = screen.getByLabelText(/Resolution for Osmosis/i);
    fireEvent.change(select, { target: { value: 'replace' } });

    // Commit fails with stale deck revision
    fireEvent.click(screen.getByRole('button', { name: /Commit Import/i }));
    expect(await screen.findByText(/Deck changed since preview/i)).toBeInTheDocument();

    // Recover by clicking Refresh Preview
    fireEvent.click(screen.getByRole('button', { name: /Refresh Preview/i }));
    expect(await screen.findByText(/Plan v1\.0 \(v2:fresh\)/i)).toBeInTheDocument();

    // Preserved conflict resolution 'replace' is sent on retry commit
    fireEvent.click(screen.getByRole('button', { name: /Commit Import/i }));

    await waitFor(() => {
      expect(API.post).toHaveBeenLastCalledWith(
        '/deck-import/finalize',
        expect.objectContaining({
          planId: 'plan-2',
          expectedRevision: 'v2:fresh',
          resolutions: { row_1: 'replace' },
        })
      );
      expect(onImportSuccess).toHaveBeenCalled();
    });
  });
});
