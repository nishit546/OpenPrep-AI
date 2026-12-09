import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import axios from 'axios';
import GradeRevisionHistory from './GradeRevisionHistory';

vi.mock('axios');

describe('GradeRevisionHistory', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(window, 'localStorage', {
      value: { getItem: vi.fn().mockReturnValue('tok') },
      writable: true,
    });
  });

  it('renders original score, current score, and revision reasons without answer keys', async () => {
    axios.get.mockResolvedValue({
      data: {
        success: true,
        data: {
          attemptId: 'att-1',
          originalScore: 50,
          currentScore: 100,
          currentRevisionNumber: 2,
          revisions: [
            {
              revisionNumber: 1,
              status: 'superseded',
              newScore: 50,
              scoreDelta: 0,
              answerKeyVersion: 'v1',
              rubricVersion: 'v1',
              gradingReason: 'Initial submission grade',
            },
            {
              revisionNumber: 2,
              status: 'accepted',
              newScore: 100,
              scoreDelta: 50,
              answerKeyVersion: 'v2',
              rubricVersion: 'v1',
              gradingReason: 'Corrected Q2 answer key from B to C',
            },
          ],
        },
      },
    });

    render(<GradeRevisionHistory attemptId="att-1" />);

    await waitFor(() => {
      expect(screen.getByText(/Corrected Q2 answer key from B to C/i)).toBeInTheDocument();
    });
    expect(screen.getByText(/^50%$/i)).toBeInTheDocument();
    expect(screen.getByText(/^100%$/i)).toBeInTheDocument();
    expect(screen.getByText(/Revision #2 \(accepted\)/i)).toBeInTheDocument();
  });
});
