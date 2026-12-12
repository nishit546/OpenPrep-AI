import React, { useState, useRef } from 'react';
import { Upload, CheckCircle, AlertCircle, Loader, X, Layers, RefreshCw, AlertTriangle } from 'lucide-react';
import API from '../../services/api';
import MathRenderer from '../common/MathRenderer';

const DeckImportModal = ({
  isOpen,
  onClose,
  onImportSuccess,
  defaultSubjectId = null,
  defaultDeckId = null,
}) => {
  const [activeTab, setActiveTab] = useState('anki'); // 'anki' | 'quizlet'
  const [file, setFile] = useState(null);
  const [rawText, setRawText] = useState('');
  const [deckName, setDeckName] = useState('');
  const [termSeparator, setTermSeparator] = useState('\t');
  const [isPreviewLoading, setIsPreviewLoading] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [previewCards, setPreviewCards] = useState([]);
  const [clozeCount, setClozeCount] = useState(0);
  const [validatedPlan, setValidatedPlan] = useState(null);
  const [resolutions, setResolutions] = useState({});
  const [idempotencyKey, setIdempotencyKey] = useState(null);
  const [staleError, setStaleError] = useState(null);
  const [error, setError] = useState(null);
  const [isSuccess, setIsSuccess] = useState(false);
  const fileInputRef = useRef(null);

  if (!isOpen) return null;

  const countClozeInCards = (cards) => {
    const clozeRegex = /\{\{c\d+::/g;
    return cards.reduce((acc, card) => {
      const matchFront = (card.front || '').match(clozeRegex);
      const matchBack = (card.back || '').match(clozeRegex);
      return acc + (matchFront ? matchFront.length : 0) + (matchBack ? matchBack.length : 0);
    }, 0);
  };

  const resetPlanState = () => {
    setValidatedPlan(null);
    setStaleError(null);
    setIdempotencyKey(null);
  };

  const detectClientFormat = (selectedFile, text) => {
    if (selectedFile) {
      const lower = selectedFile.name.toLowerCase();
      if (lower.endsWith('.json')) return 'json';
      if (lower.endsWith('.csv')) return 'csv';
      return 'quizlet';
    }
    const trimmed = (text || '').trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) return 'json';
    return 'quizlet';
  };

  const handleFileSelect = (e) => {
    const selected = e.target.files?.[0];
    if (!selected) return;
    setFile(selected);
    setError(null);
    resetPlanState();
    if (!deckName) {
      setDeckName(selected.name.replace(/\.[^/.]+$/, ''));
    }

    if (
      activeTab === 'quizlet' &&
      (selected.name.endsWith('.txt') ||
        selected.name.endsWith('.csv') ||
        selected.name.endsWith('.tsv') ||
        selected.name.endsWith('.json'))
    ) {
      const reader = new FileReader();
      reader.onload = (event) => {
        const text = event.target?.result || '';
        setRawText(text);
        parseQuizletPreview(text);
      };
      reader.readAsText(selected);
    }
  };

  const parseQuizletPreview = (text) => {
    try {
      const lines = text.split('\n').filter((l) => l.trim().length > 0);
      const cards = [];
      const sep = termSeparator;
      for (const line of lines.slice(0, 10)) {
        const parts = line.split(sep);
        if (parts.length >= 2) {
          cards.push({
            front: parts[0].trim(),
            back: parts.slice(1).join(sep).trim(),
          });
        }
      }
      setPreviewCards(cards);
      setClozeCount(countClozeInCards(cards));
    } catch {
      // preview parsing error ignored
    }
  };

  const handleTextChange = (e) => {
    const val = e.target.value;
    setRawText(val);
    resetPlanState();
    parseQuizletPreview(val);
  };

  const handlePreviewPlan = async () => {
    setError(null);
    setStaleError(null);
    setIsPreviewLoading(true);

    try {
      const format = detectClientFormat(file, rawText);
      let payload;
      let isMultipart = false;

      if (file) {
        payload = new FormData();
        payload.append('file', file);
        payload.append('format', format);
        if (defaultDeckId) payload.append('deckId', defaultDeckId);
        if (defaultSubjectId) payload.append('subjectId', defaultSubjectId);
        if (termSeparator) payload.append('termSeparator', termSeparator);
        if (Object.keys(resolutions).length > 0) {
          payload.append('resolutions', JSON.stringify(resolutions));
        }
        isMultipart = true;
      } else if (rawText.trim()) {
        payload = {
          text: rawText,
          format,
          deckId: defaultDeckId,
          subjectId: defaultSubjectId,
          termSeparator,
          resolutions,
        };
      } else {
        throw new Error('Please enter text or select a file to preview.');
      }

      const res = await API.post('/deck-import/preview', payload, {
        headers: isMultipart ? { 'Content-Type': 'multipart/form-data' } : {},
      });

      const plan = res.data?.data;
      if (!res.data?.success || !plan) {
        throw new Error(res.data?.message || 'Failed to generate import preview.');
      }

      setValidatedPlan(plan);
      setIdempotencyKey(`imp_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`);

      // Preserve any existing user choices where still valid, fill defaults for new conflicts
      const nextResolutions = {};
      (plan.items || []).forEach((item) => {
        if (item.status === 'conflict' || item.status === 'exact_duplicate') {
          const prev = resolutions[item.conflictId];
          nextResolutions[item.conflictId] =
            prev && item.allowedActions?.includes(prev) ? prev : item.action;
        }
      });
      setResolutions(nextResolutions);
    } catch (err) {
      setError(err?.response?.data?.message || err.message || 'Preview failed.');
    } finally {
      setIsPreviewLoading(false);
    }
  };

  const handleResolutionChange = (conflictId, action) => {
    setResolutions((prev) => ({
      ...prev,
      [conflictId]: action,
    }));
  };

  const handleImport = async () => {
    setError(null);
    setStaleError(null);
    setIsUploading(true);
    setUploadProgress(20);

    try {
      if (activeTab === 'anki') {
        if (!file) {
          throw new Error('Please select an Anki (.apkg) file.');
        }

        const formData = new FormData();
        formData.append('file', file);
        if (deckName) formData.append('deckName', deckName);
        if (defaultSubjectId) formData.append('subjectId', defaultSubjectId);

        setUploadProgress(50);
        const res = await API.post('/decks/import/anki', formData, {
          headers: { 'Content-Type': 'multipart/form-data' },
          onUploadProgress: (progressEvent) => {
            const percent = Math.round((progressEvent.loaded * 100) / (progressEvent.total || 100));
            setUploadProgress(Math.min(90, percent));
          },
        });

        if (res.data?.success) {
          setUploadProgress(100);
          setIsSuccess(true);
          onImportSuccess?.(res.data);
          setTimeout(() => {
            onClose();
          }, 1200);
        } else {
          throw new Error(res.data?.message || 'Import failed.');
        }
      } else if (validatedPlan?.planId) {
        setUploadProgress(60);
        const res = await API.post('/deck-import/finalize', {
          planId: validatedPlan.planId,
          deckId: validatedPlan.deckId || defaultDeckId,
          subjectId: defaultSubjectId,
          deckName: deckName || 'Imported Deck',
          expectedRevision: validatedPlan.baseRevision,
          resolutions,
          idempotencyKey,
        });

        if (res.data?.success) {
          setUploadProgress(100);
          setIsSuccess(true);
          onImportSuccess?.(res.data);
          setTimeout(() => {
            onClose();
          }, 1200);
        } else {
          throw new Error(res.data?.message || 'Import commit failed.');
        }
      } else {
        // Direct Quizlet import fallback
        let payload;
        let isMultipart = false;
        if (file) {
          payload = new FormData();
          payload.append('file', file);
          if (deckName) payload.append('deckName', deckName);
          if (termSeparator) payload.append('termSeparator', termSeparator);
          if (defaultSubjectId) payload.append('subjectId', defaultSubjectId);
          if (defaultDeckId) payload.append('deckId', defaultDeckId);
          isMultipart = true;
        } else if (rawText.trim()) {
          payload = {
            text: rawText,
            deckName: deckName || 'Imported Quizlet Deck',
            termSeparator,
            subjectId: defaultSubjectId,
            deckId: defaultDeckId,
          };
        } else {
          throw new Error('Please enter Quizlet text or select a delimited file.');
        }

        setUploadProgress(60);
        const res = await API.post('/decks/import/quizlet', payload, {
          headers: isMultipart ? { 'Content-Type': 'multipart/form-data' } : {},
        });

        if (res.data?.success) {
          setUploadProgress(100);
          setIsSuccess(true);
          onImportSuccess?.(res.data);
          setTimeout(() => {
            onClose();
          }, 1200);
        } else {
          throw new Error(res.data?.message || 'Import failed.');
        }
      }
    } catch (err) {
      const code = err?.response?.data?.code;
      if (err?.response?.status === 409 && code === 'STALE_DECK_REVISION') {
        setStaleError(
          err?.response?.data?.message ||
            'Deck changed since preview. Refresh the preview to review updated conflicts.'
        );
      } else {
        console.error('Import failed:', err);
        setError(err?.response?.data?.message || err.message || 'Import failed. Check format.');
      }
    } finally {
      setIsUploading(false);
    }
  };

  const conflictItems = (validatedPlan?.items || []).filter((i) => i.status === 'conflict');

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
      <div className="bg-white dark:bg-slate-800 rounded-2xl shadow-2xl w-full max-w-2xl border border-gray-200 dark:border-slate-700 overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="p-5 border-b border-gray-200 dark:border-slate-700 flex justify-between items-center bg-gray-50/50 dark:bg-slate-800/50">
          <div className="flex items-center gap-2">
            <Layers className="w-5 h-5 text-primary-500" />
            <h2 className="text-lg font-bold text-gray-900 dark:text-neutral-100">
              Bi-Directional Deck Importer
            </h2>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded-lg text-gray-400 hover:text-gray-600 dark:hover:text-neutral-200 hover:bg-gray-100 dark:hover:bg-slate-700 transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tab switch */}
        <div className="flex border-b border-gray-200 dark:border-slate-700 px-6 pt-3 gap-6 bg-white dark:bg-slate-800">
          <button
            onClick={() => {
              setActiveTab('anki');
              setFile(null);
              setPreviewCards([]);
              resetPlanState();
              setError(null);
            }}
            className={`pb-3 font-semibold text-sm transition-all border-b-2 flex items-center gap-2 ${
              activeTab === 'anki'
                ? 'border-primary-500 text-primary-600 dark:text-primary-400'
                : 'border-transparent text-gray-500 hover:text-gray-700 dark:text-gray-400'
            }`}
          >
            Anki Package (.apkg)
          </button>
          <button
            onClick={() => {
              setActiveTab('quizlet');
              setFile(null);
              setPreviewCards([]);
              resetPlanState();
              setError(null);
            }}
            className={`pb-3 font-semibold text-sm transition-all border-b-2 flex items-center gap-2 ${
              activeTab === 'quizlet'
                ? 'border-primary-500 text-primary-600 dark:text-primary-400'
                : 'border-transparent text-gray-500 hover:text-gray-700 dark:text-gray-400'
            }`}
          >
            Quizlet (Delimited / TSV / CSV / JSON)
          </button>
        </div>

        {/* Body content */}
        <div className="p-6 overflow-y-auto space-y-4">
          <div>
            <label className="block text-xs font-semibold text-gray-600 dark:text-gray-300 uppercase tracking-wider mb-1">
              Deck Name
            </label>
            <input
              type="text"
              value={deckName}
              onChange={(e) => setDeckName(e.target.value)}
              placeholder="e.g. MCAT Biology & Organic Chemistry"
              className="w-full px-3.5 py-2 rounded-lg border border-gray-300 dark:border-slate-600 bg-white dark:bg-slate-700 text-gray-900 dark:text-neutral-100 text-sm focus:ring-2 focus:ring-primary-500 outline-none"
            />
          </div>

          {activeTab === 'anki' ? (
            <div className="space-y-4">
              <div
                onClick={() => fileInputRef.current?.click()}
                className="border-2 border-dashed border-gray-300 dark:border-slate-600 hover:border-primary-500 dark:hover:border-primary-400 rounded-xl p-8 text-center cursor-pointer transition-colors bg-gray-50/50 dark:bg-slate-800/40"
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".apkg"
                  onChange={handleFileSelect}
                  className="hidden"
                />
                <Upload className="w-10 h-10 text-primary-500 mx-auto mb-3" />
                <p className="text-sm font-semibold text-gray-700 dark:text-neutral-200">
                  {file ? file.name : 'Click or drag & drop Anki .apkg package here'}
                </p>
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                  Preserves SQLite cards, cloze tags, LaTeX formulas ($...$), and audio assets
                </p>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex gap-4 items-end">
                <div className="flex-1">
                  <label className="block text-xs font-semibold text-gray-600 dark:text-gray-300 uppercase tracking-wider mb-1">
                    Term / Definition Separator
                  </label>
                  <select
                    value={termSeparator}
                    onChange={(e) => {
                      setTermSeparator(e.target.value);
                      resetPlanState();
                      parseQuizletPreview(rawText);
                    }}
                    className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-slate-600 bg-white dark:bg-slate-700 text-gray-900 dark:text-neutral-100 text-sm outline-none"
                  >
                    <option value="	">Tab (\t) - Standard Quizlet Export</option>
                    <option value=",">Comma (,)</option>
                    <option value=" - ">Dash (" - ")</option>
                    <option value=";">Semicolon (;)</option>
                  </select>
                </div>
                <button
                  type="button"
                  onClick={handlePreviewPlan}
                  disabled={isPreviewLoading || (!file && !rawText.trim())}
                  className="px-4 py-2 rounded-lg border border-primary-500 text-primary-600 dark:text-primary-400 text-sm font-semibold hover:bg-primary-50 dark:hover:bg-slate-700 disabled:opacity-50 transition"
                >
                  {isPreviewLoading ? 'Validating...' : 'Preview & Validate'}
                </button>
              </div>

              <div>
                <div className="flex justify-between items-center mb-1">
                  <label className="text-xs font-semibold text-gray-600 dark:text-gray-300 uppercase tracking-wider">
                    Paste Exported Text or Upload File
                  </label>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="text-xs font-medium text-primary-600 hover:text-primary-700 dark:text-primary-400"
                  >
                    {file ? `File: ${file.name}` : 'Upload TSV/CSV/JSON file'}
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".txt,.csv,.tsv,.json"
                    onChange={handleFileSelect}
                    className="hidden"
                  />
                </div>
                <textarea
                  rows={4}
                  value={rawText}
                  onChange={handleTextChange}
                  placeholder={`Term 1\tDefinition 1\nTerm 2\tDefinition 2 with {{c1::cloze}}\nTerm 3\tFormula $E=mc^2$`}
                  className="w-full p-3 rounded-lg border border-gray-300 dark:border-slate-600 bg-white dark:bg-slate-700 text-gray-900 dark:text-neutral-100 text-sm font-mono focus:ring-2 focus:ring-primary-500 outline-none"
                />
              </div>

              {/* Validated Plan Summary, Errors, and Conflicts */}
              {validatedPlan && (
                <div className="bg-gray-50 dark:bg-slate-900/50 rounded-lg p-3.5 border border-gray-200 dark:border-slate-700 space-y-3">
                  <div className="flex flex-wrap gap-2 justify-between items-center text-xs font-semibold">
                    <span className="text-gray-700 dark:text-gray-200">
                      Plan v{validatedPlan.planVersion} ({validatedPlan.baseRevision})
                    </span>
                    <div className="flex flex-wrap gap-2">
                      <span className="px-2 py-0.5 rounded bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-300">
                        New: {validatedPlan.summary?.newCount ?? 0}
                      </span>
                      <span className="px-2 py-0.5 rounded bg-gray-200 text-gray-700 dark:bg-slate-700 dark:text-gray-300">
                        Exact Duplicates: {validatedPlan.summary?.exactDuplicateCount ?? 0}
                      </span>
                      <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300">
                        Conflicts: {validatedPlan.summary?.conflictCount ?? 0}
                      </span>
                      <span className="px-2 py-0.5 rounded bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300">
                        Invalid: {validatedPlan.summary?.invalidCount ?? 0}
                      </span>
                    </div>
                  </div>

                  {validatedPlan.errors?.length > 0 && (
                    <div className="space-y-1 max-h-28 overflow-y-auto">
                      <p className="text-xs font-semibold text-red-600 dark:text-red-400">
                        Validation Errors
                      </p>
                      {validatedPlan.errors.map((errItem, idx) => (
                        <div
                          key={idx}
                          className="text-xs p-2 rounded bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-300"
                        >
                          Row {errItem.row}: {errItem.message}
                        </div>
                      ))}
                    </div>
                  )}

                  {conflictItems.length > 0 && (
                    <div className="space-y-2 max-h-44 overflow-y-auto">
                      <p className="text-xs font-semibold text-amber-700 dark:text-amber-300">
                        Conflicting Answers (Choose action)
                      </p>
                      {conflictItems.map((item) => (
                        <div
                          key={item.conflictId}
                          className="p-2.5 rounded bg-white dark:bg-slate-800 border border-amber-200 dark:border-amber-800/60 text-xs space-y-1.5"
                        >
                          <div className="flex justify-between items-center gap-2">
                            <span className="font-semibold text-gray-900 dark:text-neutral-100">
                              Row {item.rowNumber}: {item.card.front}
                            </span>
                            <select
                              aria-label={`Resolution for ${item.card.front}`}
                              value={resolutions[item.conflictId] || item.action}
                              onChange={(e) => handleResolutionChange(item.conflictId, e.target.value)}
                              className="px-2 py-1 rounded border border-gray-300 dark:border-slate-600 bg-white dark:bg-slate-700 text-gray-900 dark:text-neutral-100"
                            >
                              {item.allowedActions?.includes('skip') && (
                                <option value="skip">Skip</option>
                              )}
                              {item.allowedActions?.includes('replace') && (
                                <option value="replace">Replace existing</option>
                              )}
                              {item.allowedActions?.includes('keep_both') && (
                                <option value="keep_both">Keep both</option>
                              )}
                            </select>
                          </div>
                          {item.existingCard && (
                            <div className="text-gray-500 dark:text-gray-400">
                              Existing: {item.existingCard.back}
                            </div>
                          )}
                          <div className="text-gray-700 dark:text-gray-200">
                            Incoming: {item.card.back}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {!validatedPlan && previewCards.length > 0 && (
                <div className="bg-gray-50 dark:bg-slate-900/50 rounded-lg p-3 border border-gray-200 dark:border-slate-700 space-y-2">
                  <div className="flex justify-between items-center text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase">
                    <span>Parsed Sample ({previewCards.length} cards)</span>
                    {clozeCount > 0 && (
                      <span className="text-indigo-600 dark:text-indigo-400 font-bold">
                        {clozeCount} Cloze Deletion(s) detected
                      </span>
                    )}
                  </div>
                  <div className="max-h-36 overflow-y-auto space-y-1.5 pr-1">
                    {previewCards.slice(0, 5).map((c, i) => (
                      <div
                        key={i}
                        className="text-xs p-2 bg-white dark:bg-slate-800 rounded border border-gray-200 dark:border-slate-700 flex flex-col gap-0.5"
                      >
                        <span className="font-semibold text-gray-900 dark:text-neutral-100">
                          Q: <MathRenderer text={c.front} />
                        </span>
                        <span className="text-gray-600 dark:text-neutral-300">
                          A: <MathRenderer text={c.back} />
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Progress bar */}
          {isUploading && (
            <div className="space-y-1">
              <div className="flex justify-between text-xs text-gray-500 dark:text-gray-400 font-medium">
                <span>Ingesting cards & packaging media...</span>
                <span>{uploadProgress}%</span>
              </div>
              <div className="w-full bg-gray-200 dark:bg-slate-700 h-2 rounded-full overflow-hidden">
                <div
                  className="bg-primary-500 h-full transition-all duration-300 rounded-full"
                  style={{ width: `${uploadProgress}%` }}
                />
              </div>
            </div>
          )}

          {staleError && (
            <div className="flex items-center justify-between gap-2 p-3 bg-amber-50 dark:bg-amber-900/20 text-amber-700 dark:text-amber-300 rounded-lg text-sm">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{staleError}</span>
              </div>
              <button
                type="button"
                onClick={handlePreviewPlan}
                disabled={isPreviewLoading}
                className="px-3 py-1.5 rounded-md bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold flex items-center gap-1 shrink-0"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Refresh Preview
              </button>
            </div>
          )}

          {error && (
            <div className="flex items-center gap-2 p-3 bg-red-50 dark:bg-red-900/20 text-red-600 dark:text-red-400 rounded-lg text-sm">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {isSuccess && (
            <div className="flex items-center gap-2 p-3 bg-green-50 dark:bg-green-900/20 text-green-600 dark:text-green-400 rounded-lg text-sm">
              <CheckCircle className="w-4 h-4 shrink-0" />
              <span>Deck imported successfully! Refreshing...</span>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="p-4 border-t border-gray-200 dark:border-slate-700 flex justify-end gap-3 bg-gray-50/50 dark:bg-slate-800/50">
          <button
            onClick={onClose}
            disabled={isUploading}
            className="px-4 py-2 border border-gray-300 dark:border-slate-600 text-gray-700 dark:text-neutral-300 text-sm font-semibold rounded-lg hover:bg-gray-100 dark:hover:bg-slate-700 transition"
          >
            Cancel
          </button>
          <button
            onClick={handleImport}
            disabled={isUploading || isSuccess || (!file && !rawText.trim())}
            className="px-5 py-2 bg-primary-600 hover:bg-primary-700 disabled:bg-primary-400 text-white text-sm font-semibold rounded-lg shadow-sm transition flex items-center gap-2"
          >
            {isUploading ? (
              <>
                <Loader className="w-4 h-4 animate-spin" />
                Importing...
              </>
            ) : validatedPlan?.planId ? (
              'Commit Import'
            ) : (
              'Start Import'
            )}
          </button>
        </div>
      </div>
    </div>
  );
};

export default DeckImportModal;
