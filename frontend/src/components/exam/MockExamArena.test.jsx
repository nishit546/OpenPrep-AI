import React from 'react';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import axios from 'axios';
import MockExamArena from './MockExamArena';

vi.mock('axios');
vi.mock('../../utils/examIndexedDBSync', () => ({
  getExamState: vi.fn().mockResolvedValue(null),
  saveExamState: vi.fn().mockResolvedValue(undefined),
  clearExamState: vi.fn().mockResolvedValue(undefined),
}));

describe('MockExamArena timing accommodations', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(window, 'localStorage', {
      value: {
        getItem: vi.fn().mockReturnValue('test-token'),
        setItem: vi.fn(),
        removeItem: vi.fn(),
      },
      writable: true,
    });
  });

  it('renders accommodated policy badge, supports break toggle, and distinguishes scorecard category', async () => {
    axios.post.mockImplementation((url) => {
      if (url.endsWith('/start')) {
        return Promise.resolve({
          data: {
            success: true,
            data: {
              id: 'sess-123',
              timing: {
                elapsedTimeLeft: 5400,
                activeSectionIndex: 0,
                timingCategory: 'accommodated',
                isAccommodated: true,
                accommodation: { extraTimePercent: 50, breakSeconds: 600 },
                breakRemainingSeconds: 600,
                isPaused: false,
              },
            },
          },
        });
      }
      if (url.endsWith('/break')) {
        return Promise.resolve({
          data: {
            success: true,
            data: {
              elapsedTimeLeft: 5400,
              activeSectionIndex: 0,
              timingCategory: 'accommodated',
              isAccommodated: true,
              accommodation: { extraTimePercent: 50, breakSeconds: 600 },
              breakRemainingSeconds: 600,
              isPaused: true,
            },
          },
        });
      }
      if (url.endsWith('/submit')) {
        return Promise.resolve({
          data: {
            success: true,
            data: {
              sessionId: 'sess-123',
              score: 85,
              percentile: 92.5,
              violationsCount: 0,
              sectionPercentiles: { physics: 90, chemistry: 85, mathematics: 80 },
              timingCategory: 'accommodated',
              timingPolicy: { extraTimePercent: 50, breakSeconds: 600 },
            },
          },
        });
      }
      return Promise.resolve({ data: { success: true } });
    });

    render(<MockExamArena examId="exam-1" />);

    await waitFor(() => {
      expect(screen.getByTestId('exam-timing-policy-badge')).toHaveTextContent(
        'Accommodated (+50% time, 10m break)'
      );
    });

    const breakBtn = screen.getByRole('button', { name: /Take Break/i });
    fireEvent.click(breakBtn);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Resume Exam/i })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Submit Exam/i }));

    await waitFor(() => {
      expect(screen.getByTestId('scorecard-timing-badge')).toHaveTextContent(
        'Accommodated Practice (+50% time)'
      );
    });
  });
});
