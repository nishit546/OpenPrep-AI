import { describe, it, expect, vi } from 'vitest';

const {
  PLAN_VERSION,
  ImportPlanError,
  parseCSV,
  parseJSON,
  parseCSVWithLocations,
  parseJSONWithLocations,
  removeDuplicates,
  buildImportPlan,
  computeDeckRevision,
  previewDeckImport,
  commitDeckImport,
} = require('../../services/deckImporterService');

const { parseQuizletWithLocations } = require('../../services/quizletImportService');

describe('deckImporterService - normalization, validation & conflict planning', () => {
  it('handles null, scalar, and array JSON entries without crashing and reports row locations', () => {
    const json = JSON.stringify([
      null,
      42,
      'plain string',
      ['nested'],
      { front: '', back: 'Missing front' },
      { question: 'Valid Q', answer: 'Valid A', tags: ['bio'], hint: 'h1' },
    ]);

    const result = parseJSONWithLocations(json);
    expect(result.cards).toHaveLength(1);
    expect(result.cards[0]).toMatchObject({
      rowNumber: 6,
      location: { row: 6, index: 5 },
      front: 'Valid Q',
      back: 'Valid A',
      tags: ['bio'],
      hint: 'h1',
    });

    expect(result.errors).toHaveLength(5);
    expect(result.errors.map((e) => e.code)).toEqual([
      'INVALID_ROW_TYPE',
      'INVALID_ROW_TYPE',
      'INVALID_ROW_TYPE',
      'INVALID_ROW_TYPE',
      'MISSING_FRONT',
    ]);
    expect(result.errors[0].location).toEqual({ row: 1, index: 0 });
  });

  it('normalizes mixed schemas across JSON and Quizlet formats', () => {
    const mixed = [
      { front: 'F1', back: 'B1', difficulty: 'easy' },
      { question: 'Q2', answer: 'A2', hints: 'H2', tags: 'tag1, tag2' },
      { term: 'T3', definition: 'D3', starred: true },
      { word: 'W4', meaning: 'M4', difficulty: 'HARD' },
    ];

    const plan = buildImportPlan({ format: 'json', input: mixed });
    expect(plan.planVersion).toBe(PLAN_VERSION);
    expect(plan.items).toHaveLength(4);
    expect(plan.items[0].card).toMatchObject({ front: 'F1', back: 'B1', difficulty: 'Easy' });
    expect(plan.items[1].card).toMatchObject({
      front: 'Q2',
      back: 'A2',
      hint: 'H2',
      tags: ['tag1', 'tag2'],
    });
    expect(plan.items[2].card).toMatchObject({
      front: 'T3',
      back: 'D3',
      tags: ['quizlet-starred'],
    });
    expect(plan.items[3].card).toMatchObject({ front: 'W4', back: 'M4', difficulty: 'Hard' });
  });

  it('preserves quoted multiline CSV, escaped quotes, Unicode, cloze text, and tags with line locations', () => {
    const csvInput =
      '\uFEFF#separator:comma\n' +
      'front,back,tags,hint\n' +
      '"Line 1\nLine 2 with ""quotes""","Answer with {{c1::cloze::hint}} and αβγ 🧠","neuro, anki","memory"\n' +
      '"Missing back",,"tag1",\n' +
      '"Valid Unicode 日本語","Devanagari हिन्दी $E=mc^2$","math",""';

    const parsed = parseCSVWithLocations(csvInput);
    expect(parsed.cards).toHaveLength(2);
    expect(parsed.cards[0]).toMatchObject({
      rowNumber: 1,
      location: { row: 1, lineStart: 3, lineEnd: 4 },
      front: 'Line 1\nLine 2 with "quotes"',
      back: 'Answer with {{c1::cloze::hint}} and αβγ 🧠',
      tags: ['neuro', 'anki'],
      hint: 'memory',
    });
    expect(parsed.cards[1]).toMatchObject({
      rowNumber: 3,
      location: { row: 3, lineStart: 6, lineEnd: 6 },
      front: 'Valid Unicode 日本語',
      back: 'Devanagari हिन्दी $E=mc^2$',
      tags: ['math'],
    });

    expect(parsed.errors).toHaveLength(1);
    expect(parsed.errors[0]).toMatchObject({
      row: 2,
      code: 'MISSING_BACK',
      location: { row: 2, lineStart: 5, lineEnd: 5 },
    });
  });

  it('reports unclosed quoted CSV with line location', () => {
    const brokenCsv = 'front,back\n"Unclosed quote,still going';
    const parsed = parseCSVWithLocations(brokenCsv);
    expect(parsed.cards).toHaveLength(0);
    expect(parsed.errors).toHaveLength(1);
    expect(parsed.errors[0].code).toBe('MALFORMED_CSV');
  });

  it('enforces bounded row limits across CSV, JSON, and Quizlet', () => {
    const rows = Array.from({ length: 5 }, (_, i) => ({
      front: `Q${i + 1}`,
      back: `A${i + 1}`,
    }));

    const plan = buildImportPlan({ format: 'json', input: rows, maxRows: 3 });
    expect(plan.bounded).toEqual({ maxRows: 3, truncated: true, totalInputRows: 5 });
    expect(plan.items).toHaveLength(3);
    expect(plan.errors.some((e) => e.code === 'TOO_MANY_ROWS')).toBe(true);

    const quizletRows = Array.from({ length: 4 }, (_, i) => `Term${i}\tDef${i}`).join('\n');
    const qParsed = parseQuizletWithLocations(quizletRows, { maxRows: 2 });
    expect(qParsed.truncated).toBe(true);
    expect(qParsed.cards).toHaveLength(2);
    expect(qParsed.errors.some((e) => e.code === 'TOO_MANY_ROWS')).toBe(true);
  });

  it('distinguishes exact duplicates from conflicting answers and does not mutate caller data', () => {
    const existingFronts = new Set(['Capital of France']);
    const inputCards = [
      { front: 'Capital of France', back: 'Paris' },
      { front: 'Capital of Japan', back: 'Tokyo' },
    ];
    const { uniqueCards, duplicateCount } = removeDuplicates(inputCards, existingFronts);
    expect(duplicateCount).toBe(1);
    expect(uniqueCards).toHaveLength(1);
    // Caller Set must NOT be mutated
    expect(existingFronts.size).toBe(1);
    expect(existingFronts.has('Capital of Japan')).toBe(false);

    const existingCards = [
      { id: 'c1', front: 'ATP', back: 'Energy currency', tags: ['bio'] },
      { id: 'c2', front: 'Osmosis', back: 'Water diffusion', tags: ['bio'] },
    ];
    const existingSnapshot = JSON.stringify(existingCards);

    const plan = buildImportPlan({
      format: 'json',
      input: [
        { front: 'ATP', back: 'Energy currency' }, // exact_duplicate
        { front: 'Osmosis', back: 'Solvent movement across membrane' }, // conflict
        { front: 'Mitosis', back: 'Somatic cell division' }, // new
      ],
      existingCards,
      deckId: 'deck-1',
      deckRevision: 'v1:abc',
      resolutions: { row_2: 'replace' },
    });

    expect(JSON.stringify(existingCards)).toBe(existingSnapshot);
    expect(plan.summary).toMatchObject({
      newCount: 1,
      exactDuplicateCount: 1,
      conflictCount: 1,
      willCreateCount: 1,
      willReplaceCount: 1,
      willSkipCount: 1,
    });

    expect(plan.items[0]).toMatchObject({
      status: 'exact_duplicate',
      action: 'skip',
      allowedActions: ['skip', 'keep_both'],
    });
    expect(plan.items[1]).toMatchObject({
      status: 'conflict',
      action: 'replace',
      allowedActions: ['skip', 'replace', 'keep_both'],
      existingCard: { id: 'c2', front: 'Osmosis', back: 'Water diffusion' },
    });
    expect(plan.items[2]).toMatchObject({
      status: 'new',
      action: 'create',
    });

    const keepBothPlan = buildImportPlan({
      format: 'json',
      input: [{ front: 'Osmosis', back: 'New answer' }],
      existingCards,
      resolutions: { row_1: 'keep_both' },
    });
    expect(keepBothPlan.items[0].action).toBe('keep_both');
    expect(keepBothPlan.summary.willCreateCount).toBe(1);
  });

  it('keeps legacy parseCSV and parseJSON helpers working', async () => {
    const csvCards = await parseCSV(Buffer.from('front,back\nQ1,A1\n'));
    expect(csvCards).toHaveLength(1);
    expect(csvCards[0].front).toBe('Q1');

    const jsonCards = await parseJSON(Buffer.from(JSON.stringify([{ front: 'Q2', back: 'A2' }])));
    expect(jsonCards).toHaveLength(1);
    expect(jsonCards[0].back).toBe('A2');

    await expect(parseJSON(Buffer.from('{bad'))).rejects.toThrow('Invalid JSON format.');
  });
});

describe('deckImporterService - preview & atomic owner-scoped commit', () => {
  function createMockDeps(overrides = {}) {
    const deckState = overrides.deck || {
      id: 'deck-1',
      user: 'user-1',
      subject: 'subj-1',
      revision: 1,
      save: vi.fn(async function save() {
        return this;
      }),
    };
    const cardsState = overrides.cards || [
      { id: 'card-1', user: 'user-1', deckId: 'deck-1', front: 'Osmosis', back: 'Old answer', tags: [] },
    ];
    const plansStore = new Map();

    const FlashcardDeck = {
      findByPk: vi.fn(async (id) => (id === deckState.id ? deckState : null)),
      findOne: vi.fn(async ({ where }) => (where.id === deckState.id ? deckState : null)),
      create: vi.fn(async (data) => ({ ...data, id: 'new-deck-1', save: vi.fn() })),
    };

    const Flashcard = {
      findAll: vi.fn(async () => cardsState.map((c) => ({ ...c }))),
      bulkCreate: vi.fn(async (rows) => rows.map((r, idx) => ({ ...r, id: `created-${idx}` }))),
      update: vi.fn(async () => [1]),
    };

    const Subject = {
      findOne: vi.fn(async ({ where }) =>
        where.user === 'user-1' ? { id: where.id, user: 'user-1' } : null
      ),
    };

    const FlashcardImportPlan = {
      create: vi.fn(async (data) => {
        const record = {
          id: `plan-${plansStore.size + 1}`,
          ...data,
          save: vi.fn(async function save() {
            plansStore.set(this.id, this);
            return this;
          }),
        };
        plansStore.set(record.id, record);
        return record;
      }),
      findByPk: vi.fn(async (id) => plansStore.get(id) || null),
      findOne: vi.fn(async ({ where }) => {
        for (const p of plansStore.values()) {
          if (
            p.user === where.user &&
            p.idempotencyKey === where.idempotencyKey &&
            p.status === where.status
          ) {
            return p;
          }
        }
        return null;
      }),
    };

    const sequelize = {
      transaction: vi.fn(async (cb) => {
        const tx = { LOCK: { UPDATE: 'UPDATE' } };
        return cb(tx);
      }),
    };

    return {
      deps: { sequelize, FlashcardDeck, Flashcard, Subject, FlashcardImportPlan },
      deckState,
      cardsState,
      plansStore,
    };
  }

  it('previews without writing cards or decks and rejects another user deck with 403', async () => {
    const { deps } = createMockDeps();

    const preview = await previewDeckImport(
      {
        userId: 'user-1',
        deckId: 'deck-1',
        format: 'json',
        input: [{ front: 'Osmosis', back: 'New answer' }],
      },
      deps
    );

    expect(preview.planId).toBe('plan-1');
    expect(preview.summary.conflictCount).toBe(1);
    expect(deps.Flashcard.bulkCreate).not.toHaveBeenCalled();
    expect(deps.Flashcard.update).not.toHaveBeenCalled();
    expect(deps.FlashcardDeck.create).not.toHaveBeenCalled();

    await expect(
      previewDeckImport(
        {
          userId: 'other-user',
          deckId: 'deck-1',
          format: 'json',
          input: [{ front: 'Q', back: 'A' }],
        },
        deps
      )
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
  });

  it('commits atomically, replays idempotently, and rejects stale deck revision', async () => {
    const { deps, deckState } = createMockDeps();

    const preview = await previewDeckImport(
      {
        userId: 'user-1',
        deckId: 'deck-1',
        format: 'json',
        input: [
          { front: 'Osmosis', back: 'Updated answer' },
          { front: 'New Card', back: 'New Back' },
        ],
      },
      deps
    );

    const firstCommit = await commitDeckImport(
      {
        userId: 'user-1',
        planId: preview.planId,
        expectedRevision: preview.baseRevision,
        resolutions: { row_1: 'replace' },
        idempotencyKey: 'idem-123',
      },
      deps
    );

    expect(firstCommit.success).toBe(true);
    expect(firstCommit.createdCount).toBe(1);
    expect(firstCommit.replacedCount).toBe(1);
    expect(firstCommit.idempotentReplay).toBe(false);
    expect(deckState.revision).toBe(2);

    // Repeated commit with same idempotencyKey replays without duplicate writes
    const replayCommit = await commitDeckImport(
      {
        userId: 'user-1',
        planId: preview.planId,
        idempotencyKey: 'idem-123',
      },
      deps
    );
    expect(replayCommit.idempotentReplay).toBe(true);
    expect(deps.Flashcard.bulkCreate).toHaveBeenCalledTimes(1);

    // Different planId with same idempotencyKey is rejected
    await expect(
      commitDeckImport(
        {
          userId: 'user-1',
          planId: 'plan-other',
          idempotencyKey: 'idem-123',
        },
        deps
      )
    ).rejects.toMatchObject({ statusCode: 409, code: 'IDEMPOTENCY_KEY_MISMATCH' });

    // Stale deck revision check
    const preview2 = await previewDeckImport(
      {
        userId: 'user-1',
        deckId: 'deck-1',
        format: 'json',
        input: [{ front: 'Another', back: 'Card' }],
      },
      deps
    );
    // Simulate concurrent modification bumping deck.revision
    deckState.revision = 99;

    await expect(
      commitDeckImport(
        {
          userId: 'user-1',
          planId: preview2.planId,
          expectedRevision: preview2.baseRevision,
        },
        deps
      )
    ).rejects.toMatchObject({ statusCode: 409, code: 'STALE_DECK_REVISION' });
  });

  it('rolls back deck revision and plan state on transaction failure', async () => {
    const { deps, deckState, plansStore } = createMockDeps();
    deps.Flashcard.bulkCreate.mockRejectedValueOnce(new Error('DB write failed'));

    const preview = await previewDeckImport(
      {
        userId: 'user-1',
        deckId: 'deck-1',
        format: 'json',
        input: [{ front: 'Fail Card', back: 'Fail Back' }],
      },
      deps
    );

    await expect(
      commitDeckImport(
        {
          userId: 'user-1',
          planId: preview.planId,
          expectedRevision: preview.baseRevision,
        },
        deps
      )
    ).rejects.toThrow('DB write failed');

    expect(deckState.revision).toBe(1);
    expect(plansStore.get(preview.planId).status).toBe('previewed');
  });

  it('rejects commit for another user deck or plan', async () => {
    const { deps } = createMockDeps();
    const preview = await previewDeckImport(
      {
        userId: 'user-1',
        deckId: 'deck-1',
        format: 'json',
        input: [{ front: 'Q', back: 'A' }],
      },
      deps
    );

    await expect(
      commitDeckImport(
        {
          userId: 'other-user',
          planId: preview.planId,
        },
        deps
      )
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
  });
});
