import React, { useEffect, useState } from 'react';
import axios from 'axios';

const GradeRevisionHistory = ({ attemptId }) => {
  const [history, setHistory] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!attemptId) return;
    let active = true;

    const loadHistory = async () => {
      try {
        setLoading(true);
        const token =
          typeof window !== 'undefined' && window.localStorage?.getItem
            ? window.localStorage.getItem('token')
            : null;
        const headers = token ? { Authorization: `Bearer ${token}` } : {};
        const res = await axios.get(`/api/quizzes/attempts/${attemptId}/revisions`, { headers });
        if (active && res.data?.success) {
          setHistory(res.data.data);
        }
      } catch (err) {
        if (active) {
          setError(err.response?.data?.error || 'Unable to load grade history');
        }
      } finally {
        if (active) setLoading(false);
      }
    };

    loadHistory();
    return () => {
      active = false;
    };
  }, [attemptId]);

  if (loading) {
    return <div className="text-sm text-slate-500">Loading grade revision history...</div>;
  }

  if (error) {
    return <div className="text-sm text-rose-600" role="alert">{error}</div>;
  }

  if (!history) return null;

  return (
    <section
      aria-label="Grade Revision History"
      className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-bold text-slate-900 dark:text-white">Grade Revision History</h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Original score: <span className="font-semibold">{history.originalScore}%</span> · Current score:{' '}
            <span className="font-semibold text-indigo-600 dark:text-indigo-400">{history.currentScore}%</span>
          </p>
        </div>
        <span className="px-2.5 py-1 rounded-full text-xs font-semibold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
          Revision #{history.currentRevisionNumber}
        </span>
      </div>

      <ul className="space-y-2.5">
        {(history.revisions || []).map((rev) => (
          <li
            key={rev.revisionNumber}
            className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 text-sm"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-slate-800 dark:text-slate-200">
                Revision #{rev.revisionNumber} ({rev.status})
              </span>
              <span className="font-mono text-xs font-bold text-indigo-600 dark:text-indigo-400">
                {rev.newScore}% ({rev.scoreDelta >= 0 ? `+${rev.scoreDelta}` : rev.scoreDelta}%)
              </span>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-300 mt-1">{rev.gradingReason}</p>
            <p className="text-[11px] text-slate-400 mt-1">
              Key {rev.answerKeyVersion} · Rubric {rev.rubricVersion}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
};

export default GradeRevisionHistory;
