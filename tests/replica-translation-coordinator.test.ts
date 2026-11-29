import { describe, expect, it, vi } from 'vitest';

import { ReplicaSurfaceRouter } from '../lib/replica/replica-surface-router';
import type {
  ReplicaSourceDocumentIdentity,
  ReplicaSourceTextRecord,
} from '../lib/replica/source-text-record';
import {
  ReplicaTranslationCoordinator,
  isCompleteReplicaTranslationResult,
  type ReplicaProjectionContext,
  type ReplicaTextProjection,
  type ReplicaTranslationSnapshot,
  type ReplicaTranslationSurface,
} from '../lib/translation/replica-translation-coordinator';
import type {
  TranslationPair,
  TranslationProvider,
  TranslationSession,
} from '../lib/translation-provider';

const documentIdentity: ReplicaSourceDocumentIdentity = {
  sessionId: 'session-translation',
  pageEpoch: 2,
  generation: 2,
  documentId: 'document-translation',
  frameId: 0,
};
const pair: TranslationPair = { sourceLanguage: 'es', targetLanguage: 'en' };

describe('ReplicaTranslationCoordinator', () => {
  it.each(['failed', 'stale', 'skipped', 'overflow'] as const)(
    'does not classify a run with %s work as complete',
    (field) => {
      const result = {
        translationEpoch: 1,
        total: 2,
        completed: 1,
        failed: 0,
        stale: 0,
        skipped: 0,
        overflow: 0,
        [field]: 1,
      };

      expect(isCompleteReplicaTranslationResult(result)).toBe(false);
    },
  );

  it('translates sequentially, deduplicates exact text, and retains one session', async () => {
    const surface = new FakeSurface([
      record(4, 1, 'Hola'),
      record(5, 1, 'Hola'),
      record(6, 1, 'Mundo'),
    ]);
    let concurrent = 0;
    let maximumConcurrent = 0;
    const translate = vi.fn(async (source: string) => {
      concurrent += 1;
      maximumConcurrent = Math.max(maximumConcurrent, concurrent);
      await Promise.resolve();
      concurrent -= 1;
      return `en:${source}`;
    });
    const { provider, destroy } = fakeProvider(translate);
    const coordinator = new ReplicaTranslationCoordinator(provider, surface);

    const first = await coordinator.translateCurrent(pair);
    surface.projections.length = 0;
    const second = await coordinator.translateCurrent(pair);

    expect(first).toMatchObject({ completed: 3, failed: 0 });
    expect(second).toMatchObject({ completed: 3, failed: 0 });
    expect(translate.mock.calls.map(([source]) => source)).toEqual(['Hola', 'Mundo']);
    expect(maximumConcurrent).toBe(1);
    expect(provider.createSession).toHaveBeenCalledOnce();
    expect(surface.projections).toHaveLength(3);
    expect(destroy).not.toHaveBeenCalled();
  });

  it('indexes current records once instead of rescanning the snapshot per node', async () => {
    const surface = new FakeSurface(
      Array.from({ length: 200 }, (_, index) =>
        record(index + 1, 1, `Text ${index}`)),
    );
    const { provider } = fakeProvider(async (source) => `en:${source}`);
    const coordinator = new ReplicaTranslationCoordinator(provider, surface);

    await expect(coordinator.translateCurrent(pair)).resolves.toMatchObject({
      completed: 200,
      failed: 0,
    });

    expect(surface.snapshotCalls).toBeLessThanOrEqual(1);
  });

  it('does not rebuild a full snapshot to admit an incremental source batch', async () => {
    const surface = new FakeSurface(
      Array.from({ length: 200 }, (_, index) =>
        record(index + 1, 1, `Text ${index}`)),
    );
    const { provider } = fakeProvider(async (source) => `en:${source}`);
    const onBackgroundResult = vi.fn();
    const coordinator = new ReplicaTranslationCoordinator(provider, surface, {
      onBackgroundResult,
    });
    await coordinator.translateCurrent(pair);
    surface.snapshotCalls = 0;
    const changed = record(1, 2, 'Changed');
    surface.records = [changed, ...surface.records.slice(1)];

    coordinator.handleSourceCommit(commitFor(surface, [changed]));
    await vi.waitFor(() => expect(onBackgroundResult).toHaveBeenCalledOnce());

    expect(surface.snapshotCalls).toBe(0);
  });

  it('rejects a late result after source revision changes', async () => {
    let resolve!: (value: string) => void;
    const { provider } = fakeProvider(
      () => new Promise<string>((done) => {
        resolve = done;
      }),
    );
    const surface = new FakeSurface([record(4, 1, 'Hola')]);
    const coordinator = new ReplicaTranslationCoordinator(provider, surface);

    const translating = coordinator.translateCurrent(pair);
    await vi.waitFor(() => expect(resolve).toBeTypeOf('function'));
    surface.records = [record(4, 2, 'Adiós')];
    resolve('Hello');

    await expect(translating).resolves.toMatchObject({ completed: 0, stale: 1 });
    expect(surface.projections).toEqual([]);
  });

  it('rejects run results with stale document, pair, epoch, or lease identity', async () => {
    const surface = new FakeSurface([record(4, 1, 'Hola')]);
    const { provider } = fakeProvider(async () => 'Hello');
    const coordinator = new ReplicaTranslationCoordinator(provider, surface);
    const result = await coordinator.translateCurrent(pair);
    expect(coordinator.isResultCurrent(result)).toBe(true);

    expect(coordinator.isResultCurrent({
      ...result,
      pairKey: 'es>ja',
    })).toBe(false);
    expect(coordinator.isResultCurrent({
      ...result,
      translationEpoch: result.translationEpoch + 1,
    })).toBe(false);
    expect(coordinator.isResultCurrent({
      ...result,
      replayLease: (result.replayLease ?? 0) + 1,
    })).toBe(false);
    expect(coordinator.isResultCurrent({
      ...result,
      document: { ...documentIdentity, documentId: 'other-document' },
    })).toBe(false);
  });

  it('restores source and destroys the retained session when projection is disabled', async () => {
    const surface = new FakeSurface([record(4, 1, 'Hola')]);
    const { provider, destroy } = fakeProvider(async (source) => `en:${source}`);
    const coordinator = new ReplicaTranslationCoordinator(provider, surface);
    await coordinator.translateCurrent(pair);

    coordinator.selectPair(undefined);

    expect(destroy).toHaveBeenCalledOnce();
    expect(surface.contexts.at(-1)).toMatchObject({ pairKey: undefined });
    expect(surface.projections).toHaveLength(1);
  });

  it('tells the surface the language a pair translates to, and nothing without a pair (D124)', () => {
    const surface = new FakeSurface([record(4, 1, 'Hola')]);
    const { provider } = fakeProvider(async (source) => `en:${source}`);
    const coordinator = new ReplicaTranslationCoordinator(provider, surface);

    coordinator.selectPair(pair);
    expect(surface.contexts.at(-1)).toEqual({
      translationEpoch: 1,
      pairKey: `${pair.sourceLanguage}>${pair.targetLanguage}`,
      targetLanguage: pair.targetLanguage,
    });

    // The same language both ways is not a translation.
    coordinator.selectPair({ sourceLanguage: 'en', targetLanguage: 'en' });
    expect(surface.contexts.at(-1)).toEqual({
      translationEpoch: 2,
      pairKey: undefined,
    });
    coordinator.selectPair(undefined);
    expect(surface.contexts.at(-1)).toEqual({
      translationEpoch: 3,
      pairKey: undefined,
    });
  });

  it('translates only committed changed revisions and reuses cache on recovery', async () => {
    const surface = new FakeSurface([record(4, 1, 'Hola')]);
    const translate = vi.fn(async (source: string) => `en:${source}`);
    const { provider } = fakeProvider(translate);
    const coordinator = new ReplicaTranslationCoordinator(provider, surface);
    await coordinator.translateCurrent(pair);
    surface.projections.length = 0;

    surface.lease = 2;
    coordinator.handleSourceCommit({
      document: documentIdentity,
      documentLanguageChanged: false,
      replayLease: 2,
      records: surface.records,
      changes: [{ kind: 'upsert', record: surface.records[0] as ReplicaSourceTextRecord }],
      reason: 'recovery',
    });
    await vi.waitFor(() => expect(surface.projections).toHaveLength(1));

    expect(translate).toHaveBeenCalledOnce();
    expect(surface.projections[0]).toMatchObject({ replayLease: 2, translated: 'en:Hola' });
  });

  it('translates a node whose line breaks show line by line and keeps its breaks (D131)', async () => {
    const message = '  ▲Documentos\n・Tarjeta de residencia\n\n■ ';
    const flowing = 'Una frase\n    que sigue';
    const surface = new FakeSurface([
      record(4, 1, message),
      record(5, 1, flowing),
      record(6, 1, flowing),
    ]);
    surface.lineBreaks = new Set([4, 6]);
    // Chrome's translator turns a newline into a space.
    const translate = vi.fn(async (source: string) =>
      `en:${source.replace(/\s+/gu, ' ')}`);
    const { provider } = fakeProvider(translate);
    const coordinator = new ReplicaTranslationCoordinator(provider, surface);

    await coordinator.translateCurrent(pair);

    const translated = new Map(surface.projections.map((projection) =>
      [projection.nodeId, projection.translated]));
    expect(translated.get(4)).toBe(
      '  en:▲Documentos\nen:・Tarjeta de residencia\n\nen:■ ',
    );
    // Breaks the page does not show: one passage, as before.
    expect(translated.get(5)).toBe('en:Una frase que sigue');
    // The same text with its breaks shown is not served the passage above.
    expect(translated.get(6)).toBe('en:Una frase\n    en:que sigue');
    expect(translate.mock.calls.map(([source]) => source)).toEqual([
      '▲Documentos',
      '・Tarjeta de residencia',
      '■',
      flowing,
      'Una frase',
      'que sigue',
    ]);
  });

  it('asks the selected surface whether a node shows its line breaks (D131)', () => {
    const router = new ReplicaSurfaceRouter();
    expect(router.showsLineBreaks(4)).toBe(false);
    const surface = Object.assign(new FakeSurface([record(4, 1, 'a\nb')]), {
      resolveImageAnchor: () => undefined,
    });
    surface.lineBreaks = new Set([4]);

    router.select(surface);

    expect(router.showsLineBreaks(4)).toBe(true);
    expect(router.showsLineBreaks(5)).toBe(false);
  });

  it('reuses exact content after navigation without weakening projection identity', async () => {
    const surface = new FakeSurface([record(4, 1, 'Inicio')]);
    const translate = vi.fn(async (source: string) =>
      `${surface.document.documentId}:${source}`);
    const { provider } = fakeProvider(translate);
    const coordinator = new ReplicaTranslationCoordinator(provider, surface);

    await coordinator.translateCurrent(pair);

    const nextDocument = {
      ...documentIdentity,
      pageEpoch: documentIdentity.pageEpoch + 1,
      generation: documentIdentity.generation + 1,
      documentId: 'next-document',
    };
    surface.document = nextDocument;
    surface.lease = 2;
    surface.records = [record(4, 1, 'Inicio', nextDocument)];
    surface.projections.length = 0;

    await coordinator.translateCurrent(pair);

    expect(translate).toHaveBeenCalledOnce();
    expect(surface.projections).toEqual([
      expect.objectContaining({
        document: nextDocument,
        translated: 'document-translation:Inicio',
      }),
    ]);
  });

  it('reuses translation memory across a rebuild of the same source document', async () => {
    const surface = new FakeSurface([record(4, 1, 'Inicio')]);
    const translate = vi.fn(async (source: string) => `en:${source}`);
    const { provider } = fakeProvider(translate);
    const coordinator = new ReplicaTranslationCoordinator(provider, surface);

    await coordinator.translateCurrent(pair);

    const rebuiltIdentity = {
      ...documentIdentity,
      pageEpoch: documentIdentity.pageEpoch + 1,
      generation: documentIdentity.generation + 1,
    };
    surface.document = rebuiltIdentity;
    surface.lease = 2;
    surface.records = [record(4, 1, 'Inicio', rebuiltIdentity)];
    surface.projections.length = 0;

    await coordinator.translateCurrent(pair);

    expect(translate).toHaveBeenCalledOnce();
    expect(surface.projections).toEqual([
      expect.objectContaining({
        document: rebuiltIdentity,
        translated: 'en:Inicio',
      }),
    ]);
  });

  it('never sends whitespace-only or removed values to the provider', async () => {
    const surface = new FakeSurface([
      record(4, 1, '   '),
      record(5, 1, 'Visible'),
    ]);
    const translate = vi.fn(async (source: string) => `en:${source}`);
    const { provider } = fakeProvider(translate);
    const coordinator = new ReplicaTranslationCoordinator(provider, surface);

    await coordinator.translateCurrent(pair);
    coordinator.handleSourceCommit({
      document: documentIdentity,
      documentLanguageChanged: false,
      replayLease: 1,
      records: surface.records,
      changes: [
        { kind: 'remove', document: documentIdentity, nodeId: 5, revision: 2 },
      ],
      reason: 'batch',
    });

    expect(translate).toHaveBeenCalledOnce();
    expect(translate).toHaveBeenCalledWith('Visible', expect.anything());
  });

  it('leaves a text with no letter of the source language as the page wrote it (D234)', async () => {
    const surface = new FakeSurface([
      record(4, 1, 'アカウントを選択'),
      record(5, 1, 'Choose an account'),
      record(6, 1, 'iPhone 13 Proを購入'),
      record(7, 1, '会員登録'),
      record(8, 1, '¥15,800'),
    ]);
    const translate = vi.fn(async (source: string) => `en:${source}`);
    const { provider } = fakeProvider(translate);
    const coordinator = new ReplicaTranslationCoordinator(provider, surface);
    const japanese: TranslationPair = { sourceLanguage: 'ja', targetLanguage: 'en' };

    const result = await coordinator.translateCurrent(japanese);
    coordinator.handleSourceCommit({
      document: documentIdentity,
      documentLanguageChanged: false,
      replayLease: 1,
      records: surface.records,
      changes: [
        { kind: 'upsert', record: record(9, 2, 'Sign in') },
        { kind: 'upsert', record: record(10, 2, 'ログイン') },
      ],
      reason: 'batch',
    });

    await vi.waitFor(() => expect(translate).toHaveBeenCalledTimes(4));
    expect(result).toMatchObject({ total: 3, completed: 3 });
    expect(translate.mock.calls.map(([source]) => source)).toEqual([
      'アカウントを選択', 'iPhone 13 Proを購入', '会員登録', 'ログイン',
    ]);
    expect(surface.projections.map(({ nodeId }) => nodeId)).not.toContain(5);

    // From English, the same English label is translated.
    translate.mockClear();
    await coordinator.translateCurrent({ sourceLanguage: 'en', targetLanguage: 'ja' });
    expect(translate.mock.calls.map(([source]) => source)).toEqual(['Choose an account', 'iPhone 13 Proを購入']);
  });

  it('preserves exact boundary whitespace while translating only the text core', async () => {
    const source = '\n\u00a0Hola \u00a0';
    const surface = new FakeSurface([record(4, 1, source)]);
    const translate = vi.fn(async () => '  Hello  ');
    const { provider } = fakeProvider(translate);
    const coordinator = new ReplicaTranslationCoordinator(provider, surface);

    await coordinator.translateCurrent(pair);

    expect(translate).toHaveBeenCalledWith('Hola', expect.anything());
    expect(surface.projections[0]?.translated).toBe('\n\u00a0Hello \u00a0');
  });

  it('reuses one core translation across records with different boundary whitespace', async () => {
    const surface = new FakeSurface([
      record(4, 1, '  Hola\n'),
      record(5, 1, '\tHola\u00a0'),
    ]);
    const translate = vi.fn(async () => 'Hello');
    const { provider } = fakeProvider(translate);
    const coordinator = new ReplicaTranslationCoordinator(provider, surface);

    await coordinator.translateCurrent(pair);

    expect(translate).toHaveBeenCalledOnce();
    expect(surface.projections.map(({ translated }) => translated)).toEqual([
      '  Hello\n',
      '\tHello\u00a0',
    ]);
  });

  it('combines pair and caller cancellation while creating the retained session', async () => {
    let creationSignal: AbortSignal | undefined;
    const provider: TranslationProvider = {
      availability: async () => 'available',
      createSession: vi.fn((_pair, options) => {
        creationSignal = options?.signal;
        return new Promise<TranslationSession>((_resolve, reject) => {
          options?.signal?.addEventListener(
            'abort',
            () => reject(options.signal?.reason),
            { once: true },
          );
        });
      }),
    };
    const controller = new AbortController();
    const coordinator = new ReplicaTranslationCoordinator(
      provider,
      new FakeSurface([record(4, 1, 'Hola')]),
    );

    const translating = coordinator.translateCurrent(pair, {
      signal: controller.signal,
    });
    await vi.waitFor(() => expect(creationSignal).toBeDefined());
    controller.abort();

    await expect(translating).rejects.toMatchObject({ name: 'AbortError' });
    expect(creationSignal?.aborted).toBe(true);
  });

  it('aborts retained-session creation when source-only clears the pair', async () => {
    let creationSignal: AbortSignal | undefined;
    const provider: TranslationProvider = {
      availability: async () => 'available',
      createSession: vi.fn((_pair, options) => {
        creationSignal = options?.signal;
        return new Promise<TranslationSession>((_resolve, reject) => {
          options?.signal?.addEventListener(
            'abort',
            () => reject(options.signal?.reason),
            { once: true },
          );
        });
      }),
    };
    const coordinator = new ReplicaTranslationCoordinator(
      provider,
      new FakeSurface([record(4, 1, 'Hola')]),
    );
    const translating = coordinator.translateCurrent(pair);
    await vi.waitFor(() => expect(creationSignal).toBeDefined());

    coordinator.selectPair(undefined);

    await expect(translating).rejects.toMatchObject({ name: 'AbortError' });
    expect(creationSignal?.aborted).toBe(true);
  });

  it('propagates caller cancellation during node translation', async () => {
    const translate = vi.fn(
      (_source: string, signal?: AbortSignal) =>
        new Promise<string>((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(signal.reason), {
            once: true,
          });
        }),
    );
    const { provider } = fakeProvider(translate);
    const surface = new FakeSurface([record(4, 1, 'Hola')]);
    const coordinator = new ReplicaTranslationCoordinator(provider, surface);
    const controller = new AbortController();

    const translating = coordinator.translateCurrent(pair, {
      signal: controller.signal,
    });
    await vi.waitFor(() => expect(translate).toHaveBeenCalledOnce());
    controller.abort();

    await expect(translating).rejects.toMatchObject({ name: 'AbortError' });
    expect(surface.projections).toEqual([]);
  });

  it('reports initial job and character limit omissions as overflow', async () => {
    const surface = new FakeSurface([
      record(4, 1, 'abcd'),
      record(5, 1, 'ef'),
      record(6, 1, 'a'),
    ]);
    const { provider } = fakeProvider(async (source) => `en:${source}`);
    const coordinator = new ReplicaTranslationCoordinator(provider, surface, {
      maxPendingJobs: 2,
      maxPendingCharacters: 5,
    });

    const result = await coordinator.translateCurrent(pair);

    expect(result).toMatchObject({
      total: 3,
      completed: 2,
      failed: 0,
      stale: 0,
      skipped: 0,
      overflow: 1,
    });
    expect(isCompleteReplicaTranslationResult(result)).toBe(false);
    expect(surface.projections.map(({ nodeId }) => nodeId)).toEqual([4, 6]);
  });

  it('reports initial candidates omitted by the pending-job limit', async () => {
    const surface = new FakeSurface([
      record(4, 1, 'Uno'),
      record(5, 1, 'Dos'),
      record(6, 1, 'Tres'),
    ]);
    const { provider } = fakeProvider(async (source) => `en:${source}`);
    const coordinator = new ReplicaTranslationCoordinator(provider, surface, {
      maxPendingJobs: 2,
      maxPendingCharacters: 100,
    });

    await expect(coordinator.translateCurrent(pair)).resolves.toMatchObject({
      total: 3,
      completed: 2,
      overflow: 1,
    });
  });

  it('reports live jobs evicted by the bounded lane exactly once per drain', async () => {
    const surface = new FakeSurface([record(4, 1, 'Seed')]);
    const translate = vi.fn(async (source: string) => `en:${source}`);
    const { provider } = fakeProvider(translate);
    const onBackgroundResult = vi.fn();
    const coordinator = new ReplicaTranslationCoordinator(provider, surface, {
      maxPendingJobs: 2,
      maxPendingCharacters: 100,
      onBackgroundResult,
    });
    await coordinator.translateCurrent(pair);
    surface.projections.length = 0;
    surface.records = [
      record(10, 1, 'Uno'),
      record(11, 1, 'Dos'),
      record(12, 1, 'Tres'),
    ];

    coordinator.handleSourceCommit(commitFor(surface));

    await vi.waitFor(() => expect(onBackgroundResult).toHaveBeenCalledOnce());
    expect(onBackgroundResult).toHaveBeenCalledWith(expect.objectContaining({
      total: 3,
      completed: 2,
      overflow: 1,
    }));
    expect(surface.projections.map(({ nodeId }) => nodeId)).toEqual([11, 12]);
  });

  it('reports live jobs evicted by the pending-character limit', async () => {
    const surface = new FakeSurface([record(4, 1, 'Seed')]);
    const { provider } = fakeProvider(async (source) => `en:${source}`);
    const onBackgroundResult = vi.fn();
    const coordinator = new ReplicaTranslationCoordinator(provider, surface, {
      maxPendingJobs: 10,
      maxPendingCharacters: 5,
      onBackgroundResult,
    });
    await coordinator.translateCurrent(pair);
    surface.projections.length = 0;
    surface.records = [
      record(10, 1, 'abcd'),
      record(11, 1, 'ef'),
      record(12, 1, 'a'),
    ];

    coordinator.handleSourceCommit(commitFor(surface));

    await vi.waitFor(() => expect(onBackgroundResult).toHaveBeenCalledOnce());
    expect(onBackgroundResult).toHaveBeenCalledWith(expect.objectContaining({
      total: 3,
      completed: 2,
      overflow: 1,
    }));
    expect(surface.projections.map(({ nodeId }) => nodeId)).toEqual([11, 12]);
  });

  it('deduplicates background completion and rejects an obsolete drain callback', async () => {
    let resolveLive!: (value: string) => void;
    const translate = vi.fn((source: string) =>
      source === 'Seed'
        ? Promise.resolve('en:Seed')
        : new Promise<string>((resolve) => {
          resolveLive = resolve;
        }));
    const { provider } = fakeProvider(translate);
    const surface = new FakeSurface([record(4, 1, 'Seed')]);
    const onBackgroundResult = vi.fn();
    const coordinator = new ReplicaTranslationCoordinator(provider, surface, {
      onBackgroundResult,
    });
    await coordinator.translateCurrent(pair);
    surface.records = [record(10, 1, 'Uno')];
    coordinator.handleSourceCommit(commitFor(surface));
    await vi.waitFor(() => expect(resolveLive).toBeTypeOf('function'));

    surface.records = [record(10, 1, 'Uno'), record(11, 1, 'Dos')];
    coordinator.handleSourceCommit(commitFor(surface, [surface.records[1] as ReplicaSourceTextRecord]));
    surface.lease = 2;
    resolveLive('en:Uno');

    await vi.waitFor(() => expect(translate).toHaveBeenCalledTimes(2));
    await Promise.resolve();
    expect(onBackgroundResult).not.toHaveBeenCalled();
  });

  it.each([
    ['a waiting text that changed', 2, 'Adiós', 3, true],
    ['a waiting text that went', 2, undefined, 2, true],
    ['a waiting text that needs no translation now', 2, '42', 2, false],
    ['the text in translation, changed', 1, 'Adiós', 3, true],
  ] as const)('is complete with %s (D250)', async (_, nodeId, changedTo, completed, shown) => {
    const waiting: (() => void)[] = [];
    const { provider } = fakeProvider((source) => new Promise((resolve) => {
      waiting.push(() => resolve(`en:${source}`));
    }));
    const surface = new FakeSurface([
      record(1, 1, 'Hola'),
      record(2, 1, 'Mundo'),
      record(3, 1, 'Gato'),
    ]);
    const coordinator = new ReplicaTranslationCoordinator(provider, surface);
    const running = coordinator.translateCurrent(pair);
    await vi.waitFor(() => expect(waiting).toHaveLength(1));

    if (changedTo === undefined) {
      surface.records = surface.records.filter((current) => current.nodeId !== nodeId);
      coordinator.handleSourceCommit({
        ...commitFor(surface, []),
        changes: [{ kind: 'remove', document: documentIdentity, nodeId, revision: 2 }],
      });
    } else {
      const changed = record(nodeId, 2, changedTo);
      surface.records = surface.records.map((current) =>
        current.nodeId === nodeId ? changed : current);
      coordinator.handleSourceCommit(commitFor(surface, [changed]));
    }
    const settled = vi.fn();
    void running.then(settled);
    while (settled.mock.calls.length === 0) {
      waiting.splice(0).forEach((resolve) => resolve());
      await new Promise((resolve) => setTimeout(resolve, 0));
    }

    const result = await running;
    expect(result).toMatchObject({ total: completed, completed });
    expect(isCompleteReplicaTranslationResult(result)).toBe(true);
    expect(surface.records.every((current) =>
      surface.projections.some((projection) =>
        projection.nodeId === current.nodeId && projection.source === current.source)))
      .toBe(shown);
  });

  it('translates live text that came during a run the reader cancelled (D250)', async () => {
    const { provider } = fakeProvider((source, signal) => new Promise((resolve, reject) => {
      if (source === 'En vivo') resolve('en:En vivo');
      else signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    const surface = new FakeSurface([record(1, 1, 'Hola'), record(2, 1, 'Mundo')]);
    const coordinator = new ReplicaTranslationCoordinator(provider, surface);
    const cancel = new AbortController();
    const running = coordinator.translateCurrent(pair, { signal: cancel.signal });
    await vi.waitFor(() => expect(provider.createSession).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    const live = record(3, 2, 'En vivo');
    surface.records = [...surface.records, live];
    coordinator.handleSourceCommit(commitFor(surface, [live]));
    cancel.abort();

    await expect(running).rejects.toMatchObject({ name: 'AbortError' });
    await vi.waitFor(() => expect(surface.projections).toHaveLength(1));
    expect(surface.projections[0]).toMatchObject({ nodeId: 3, translated: 'en:En vivo' });
  });

  it('starts a clean current-lease drain after recovery interrupts live work', async () => {
    let resolveObsolete!: (value: string) => void;
    const translate = vi.fn((source: string) => {
      if (source === 'Seed' || source === 'Current') {
        return Promise.resolve(`en:${source}`);
      }
      return new Promise<string>((resolve) => {
        resolveObsolete = resolve;
      });
    });
    const { provider } = fakeProvider(translate);
    const surface = new FakeSurface([record(4, 1, 'Seed')]);
    const onBackgroundResult = vi.fn();
    const coordinator = new ReplicaTranslationCoordinator(provider, surface, {
      onBackgroundResult,
    });
    await coordinator.translateCurrent(pair);
    surface.projections.length = 0;
    surface.records = [
      record(10, 1, 'Obsolete'),
      record(12, 1, 'Obsolete queued'),
    ];
    coordinator.handleSourceCommit(commitFor(surface));
    await vi.waitFor(() => expect(resolveObsolete).toBeTypeOf('function'));

    surface.lease = 2;
    const current = record(11, 1, 'Current');
    surface.records = [current];
    coordinator.handleSourceCommit({
      ...commitFor(surface, [current]),
      reason: 'recovery',
    });
    resolveObsolete('en:Obsolete');

    await vi.waitFor(() => expect(onBackgroundResult).toHaveBeenCalledOnce());
    expect(onBackgroundResult).toHaveBeenCalledWith(expect.objectContaining({
      replayLease: 2,
      total: 1,
      completed: 1,
      stale: 0,
    }));
    expect(surface.projections).toEqual([
      expect.objectContaining({
        replayLease: 2,
        nodeId: 11,
        translated: 'en:Current',
      }),
    ]);
    expect(translate).not.toHaveBeenCalledWith('Obsolete queued');
  });

  it('notifies once when multiple commits join one background drain', async () => {
    let resolveFirst!: (value: string) => void;
    const translate = vi.fn((source: string) => {
      if (source === 'Seed' || source === 'Dos') {
        return Promise.resolve(`en:${source}`);
      }
      return new Promise<string>((resolve) => {
        resolveFirst = resolve;
      });
    });
    const { provider } = fakeProvider(translate);
    const surface = new FakeSurface([record(4, 1, 'Seed')]);
    const onBackgroundResult = vi.fn();
    const coordinator = new ReplicaTranslationCoordinator(provider, surface, {
      onBackgroundResult,
    });
    await coordinator.translateCurrent(pair);
    surface.records = [record(10, 1, 'Uno')];
    coordinator.handleSourceCommit(commitFor(surface));
    await vi.waitFor(() => expect(resolveFirst).toBeTypeOf('function'));
    surface.records = [record(10, 1, 'Uno'), record(11, 1, 'Dos')];
    coordinator.handleSourceCommit(
      commitFor(surface, [surface.records[1] as ReplicaSourceTextRecord]),
    );

    resolveFirst('en:Uno');

    await vi.waitFor(() => expect(onBackgroundResult).toHaveBeenCalledOnce());
    expect(onBackgroundResult).toHaveBeenCalledWith(expect.objectContaining({
      total: 2,
      completed: 2,
    }));
  });

  it('replaces queued control work when its projection target changes', async () => {
    let resolveFirst!: (value: string) => void;
    const translate = vi.fn((source: string) => {
      if (source === 'Seed' || source === 'Prompt') {
        return Promise.resolve(`en:${source}`);
      }
      return new Promise<string>((resolve) => {
        resolveFirst = resolve;
      });
    });
    const { provider } = fakeProvider(translate);
    const surface = new FakeSurface([record(4, 1, 'Seed')]);
    const onBackgroundResult = vi.fn();
    const coordinator = new ReplicaTranslationCoordinator(provider, surface, {
      onBackgroundResult,
    });
    await coordinator.translateCurrent(pair);
    surface.projections.length = 0;
    surface.records = [
      record(10, 1, 'Uno'),
      controlRecord(11, 1, 'Prompt', 'placeholder'),
    ];
    coordinator.handleSourceCommit(commitFor(surface));
    await vi.waitFor(() => expect(resolveFirst).toBeTypeOf('function'));

    const currentControl = controlRecord(11, 1, 'Prompt', 'label');
    surface.records = [surface.records[0] as ReplicaSourceTextRecord, currentControl];
    coordinator.handleSourceCommit(commitFor(surface, [currentControl]));
    resolveFirst('en:Uno');

    await vi.waitFor(() => expect(onBackgroundResult).toHaveBeenCalledOnce());
    expect(surface.projections).toEqual([
      expect.objectContaining({ nodeId: 10, translated: 'en:Uno' }),
      expect.objectContaining({
        nodeId: 11,
        nodeType: 1,
        controlTarget: 'label',
        translated: 'en:Prompt',
      }),
    ]);
  });

  it('waits for a background drain before giving a user run its own progress', async () => {
    let resolveLive!: (value: string) => void;
    const translate = vi.fn((source: string) =>
      source === 'Seed'
        ? Promise.resolve('en:Seed')
        : new Promise<string>((resolve) => {
          resolveLive = resolve;
        }));
    const { provider } = fakeProvider(translate);
    const surface = new FakeSurface([record(4, 1, 'Seed')]);
    const coordinator = new ReplicaTranslationCoordinator(provider, surface);
    await coordinator.translateCurrent(pair);
    surface.records = [record(10, 1, 'Uno')];
    coordinator.handleSourceCommit(commitFor(surface));
    await vi.waitFor(() => expect(resolveLive).toBeTypeOf('function'));
    const onProgress = vi.fn();

    const requested = coordinator.translateCurrent(pair, { onProgress });
    expect(onProgress).not.toHaveBeenCalled();
    resolveLive('en:Uno');

    await expect(requested).resolves.toMatchObject({
      total: 1,
      completed: 1,
      failed: 0,
    });
    expect(onProgress).toHaveBeenLastCalledWith(1, 1);
  });

  it('lets a new caller retry after a previous caller-owned abort', async () => {
    let attempt = 0;
    const translate = vi.fn((_source: string, signal?: AbortSignal) => {
      attempt += 1;
      if (attempt > 1) return Promise.resolve('Hello');
      return new Promise<string>((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(signal.reason), {
          once: true,
        });
      });
    });
    const { provider } = fakeProvider(translate);
    const surface = new FakeSurface([record(4, 1, 'Hola')]);
    const coordinator = new ReplicaTranslationCoordinator(provider, surface);
    const oldController = new AbortController();
    const old = coordinator.translateCurrent(pair, {
      signal: oldController.signal,
    });
    await vi.waitFor(() => expect(translate).toHaveBeenCalledOnce());
    const current = coordinator.translateCurrent(pair);

    oldController.abort();

    await expect(old).rejects.toMatchObject({ name: 'AbortError' });
    await expect(current).resolves.toMatchObject({ completed: 1, failed: 0 });
    expect(translate).toHaveBeenCalledTimes(2);
  });
});

class FakeSurface implements ReplicaTranslationSurface {
  lease = 1;
  document = documentIdentity;
  records: ReplicaSourceTextRecord[];
  snapshotCalls = 0;
  readonly contexts: ReplicaProjectionContext[] = [];
  readonly projections: ReplicaTextProjection[] = [];
  lineBreaks = new Set<number>();
  #context: ReplicaProjectionContext = { translationEpoch: 0, pairKey: undefined };

  constructor(records: ReplicaSourceTextRecord[]) {
    this.records = records;
  }

  showsLineBreaks(nodeId: number): boolean {
    return this.lineBreaks.has(nodeId);
  }

  beginProjection(context: ReplicaProjectionContext): void {
    this.#context = context;
    this.contexts.push(context);
  }

  snapshot(): ReplicaTranslationSnapshot {
    this.snapshotCalls += 1;
    return {
      document: this.document,
      replayLease: this.lease,
      records: this.records,
    };
  }

  project(projection: ReplicaTextProjection): boolean {
    const current = this.records.find(({ nodeId }) => nodeId === projection.nodeId);
    if (
      projection.replayLease !== this.lease ||
      projection.translationEpoch !== this.#context.translationEpoch ||
      projection.pairKey !== this.#context.pairKey ||
      current?.revision !== projection.sourceRevision ||
      current.source !== projection.source
    ) return false;
    this.projections.push(projection);
    return true;
  }
}


describe('ReplicaTranslationCoordinator translation order', () => {
  it('queues work in the surface order and reorders pending work on request', async () => {
    const surface = new OrderedSurface(
      Array.from({ length: 6 }, (_, index) => record(index + 1, 1, `Text ${index + 1}`)),
    );
    surface.order = [3, 4, 5, 6];
    const translated: string[] = [];
    let release!: () => void;
    const first = new Promise<void>((done) => {
      release = done;
    });
    const { provider } = fakeProvider(async (source) => {
      translated.push(source);
      if (translated.length === 1) await first;
      return `en:${source}`;
    });
    const coordinator = new ReplicaTranslationCoordinator(provider, surface);

    const run = coordinator.translateCurrent(pair);
    await vi.waitFor(() => expect(translated).toEqual(['Text 3']));
    // The reader moved: node 6 first, then 1; the rest keep their order.
    surface.order = [6, 1];
    coordinator.reprioritize();
    release();

    await expect(run).resolves.toMatchObject({ completed: 6, failed: 0 });
    // Nodes the order left out (1, 2) came after the ordered ones.
    expect(translated).toEqual(['Text 3', 'Text 6', 'Text 1', 'Text 4', 'Text 5', 'Text 2']);
  });

  it('lets the queue caps drop the least urgent work', async () => {
    const surface = new OrderedSurface(
      Array.from({ length: 5 }, (_, index) => record(index + 1, 1, `Text ${index + 1}`)),
    );
    surface.order = [5, 4, 3, 2, 1];
    const translated: string[] = [];
    const { provider } = fakeProvider(async (source) => {
      translated.push(source);
      return source;
    });
    const coordinator = new ReplicaTranslationCoordinator(provider, surface, { maxPendingJobs: 3 });

    const result = await coordinator.translateCurrent(pair);

    expect(translated).toEqual(['Text 5', 'Text 4', 'Text 3']);
    expect(result).toMatchObject({ completed: 3, overflow: 2 });
  });

  it('keeps record order for a surface without an order', async () => {
    const surface = new FakeSurface([record(2, 1, 'B'), record(1, 1, 'A')]);
    const translated: string[] = [];
    const { provider } = fakeProvider(async (source) => {
      translated.push(source);
      return source;
    });
    const coordinator = new ReplicaTranslationCoordinator(provider, surface);
    coordinator.reprioritize();

    await coordinator.translateCurrent(pair);

    expect(translated).toEqual(['B', 'A']);
  });

  it('leaves live commits in commit order', async () => {
    const surface = new OrderedSurface([record(1, 1, 'One')]);
    const translated: string[] = [];
    let release!: () => void;
    const first = new Promise<void>((done) => {
      release = done;
    });
    const { provider } = fakeProvider(async (source) => {
      translated.push(source);
      if (source === 'One') await first;
      return source;
    });
    const coordinator = new ReplicaTranslationCoordinator(provider, surface);
    const run = coordinator.translateCurrent(pair);
    await vi.waitFor(() => expect(translated).toEqual(['One']));

    const added = [record(2, 1, 'Two'), record(3, 1, 'Three')];
    surface.records = [...surface.records, ...added];
    surface.order = [3, 2];
    coordinator.handleSourceCommit(commitFor(surface, added));
    release();

    await expect(run).resolves.toMatchObject({ completed: 3 });
    expect(translated).toEqual(['One', 'Two', 'Three']);
  });
});

describe('ReplicaTranslationCoordinator with a surface still reading', () => {
  it('translates what comes while it waits, in one run with cumulative progress', async () => {
    const surface = new ReadingSurface([record(1, 1, 'Uno')]);
    surface.reading = true;
    const translated: string[] = [];
    const { provider } = fakeProvider(async (source) => {
      translated.push(source);
      return `en:${source}`;
    });
    const coordinator = new ReplicaTranslationCoordinator(provider, surface);
    const progress: Array<[number, number]> = [];
    const events: string[] = [];

    const run = coordinator.translateCurrent(pair, {
      onProgress: (completed, total) => {
        progress.push([completed, total]);
        events.push('progress');
      },
      onWaitForText: () => events.push('wait'),
    });
    await vi.waitFor(() => expect(translated).toEqual(['Uno']));
    await vi.waitFor(() => expect(surface.waiting).toBe(1));
    // Once all it has is translated, the run says it waits for more.
    expect(events.at(-1)).toBe('wait');
    surface.add(record(2, 1, 'Dos'), record(3, 1, 'Tres'));
    await vi.waitFor(() => expect(translated).toEqual(['Uno', 'Dos', 'Tres']));
    await vi.waitFor(() => expect(surface.waiting).toBe(1));
    surface.finish(record(4, 1, 'Cuatro'));

    await expect(run).resolves.toMatchObject({ total: 4, completed: 4, failed: 0, stale: 0 });
    expect(translated).toEqual(['Uno', 'Dos', 'Tres', 'Cuatro']);
    // Each block is queued once, and progress never goes back.
    const done = progress.map(([completed]) => completed);
    expect(done).toEqual([...done].sort((left, right) => left - right));
    expect(progress.at(-1)).toEqual([4, 4]);
    expect(surface.projections.map((each) => each.translated)).toEqual([
      'en:Uno', 'en:Dos', 'en:Tres', 'en:Cuatro',
    ]);
  });

  it('translates text read during a batch at once, without waiting for another page', async () => {
    const surface = new ReadingSurface([record(1, 1, 'Uno')]);
    surface.reading = true;
    const translated: string[] = [];
    const { provider } = fakeProvider(async (source) => {
      translated.push(source);
      // A page is read while this block translates; nobody is waiting yet.
      if (source === 'Uno') surface.records = [...surface.records, record(2, 1, 'Dos')];
      return source;
    });
    const coordinator = new ReplicaTranslationCoordinator(provider, surface);

    const run = coordinator.translateCurrent(pair);
    await vi.waitFor(() => expect(surface.waiting).toBe(1));
    expect(translated).toEqual(['Uno', 'Dos']);
    surface.finish();
    await expect(run).resolves.toMatchObject({ total: 2, completed: 2 });
  });

  it('ends when the pair changes during a batch', async () => {
    const surface = new ReadingSurface([record(1, 1, 'Uno')]);
    surface.reading = true;
    let coordinator!: ReplicaTranslationCoordinator;
    const { provider } = fakeProvider(async (source) => {
      coordinator.selectPair({ sourceLanguage: 'fr', targetLanguage: 'en' });
      return source;
    });
    coordinator = new ReplicaTranslationCoordinator(provider, surface);

    const run = coordinator.translateCurrent(pair);
    await expect(run).rejects.toMatchObject({ name: 'AbortError' });
    expect(surface.waiting).toBe(0);
  });

  it('stops at Cancel while it waits, and translates nothing after', async () => {
    const surface = new ReadingSurface([record(1, 1, 'Uno')]);
    surface.reading = true;
    const translated: string[] = [];
    const { provider } = fakeProvider(async (source) => {
      translated.push(source);
      return source;
    });
    const coordinator = new ReplicaTranslationCoordinator(provider, surface);
    const controller = new AbortController();

    const run = coordinator.translateCurrent(pair, { signal: controller.signal });
    await vi.waitFor(() => expect(surface.waiting).toBe(1));
    controller.abort();
    await expect(run).rejects.toMatchObject({ name: 'AbortError' });
    surface.finish(record(2, 1, 'Dos'));
    await Promise.resolve();
    expect(translated).toEqual(['Uno']);
  });

  it('ends when the surface is replaced while it waits', async () => {
    const surface = new ReadingSurface([record(1, 1, 'Uno')]);
    surface.reading = true;
    const { provider } = fakeProvider(async (source) => source);
    const coordinator = new ReplicaTranslationCoordinator(provider, surface);

    const run = coordinator.translateCurrent(pair);
    await vi.waitFor(() => expect(surface.waiting).toBe(1));
    surface.lease += 1;
    surface.finish(record(2, 1, 'Dos'));

    await expect(run).resolves.toMatchObject({ total: 1, completed: 1 });
  });

  it('goes on over the full copy of a preview, and sends no text twice (D163)', async () => {
    const surface = new PreviewSurface([record(1, 1, 'Uno')]);
    surface.reading = true;
    const translated: string[] = [];
    const { provider } = fakeProvider(async (source) => {
      translated.push(source);
      return `en:${source}`;
    });
    const coordinator = new ReplicaTranslationCoordinator(provider, surface);

    const run = coordinator.translateCurrent(pair);
    await vi.waitFor(() => expect(surface.waiting).toBe(1));
    expect(translated).toEqual(['Uno']);
    // The copy keeps the preview's text and brings the rest, at a new lease.
    coordinator.handleSourceCommit(surface.swap([
      record(1, 1, 'Uno'), record(2, 1, 'Dos'), record(3, 1, 'Tres'),
    ]));

    await expect(run).resolves.toMatchObject({
      total: 3, completed: 3, failed: 0, stale: 0, skipped: 0, overflow: 0,
      replayLease: surface.lease,
    });
    expect(translated).toEqual(['Uno', 'Dos', 'Tres']);
    expect(surface.projections.filter((each) => each.replayLease === surface.lease)
      .map((each) => each.translated)).toEqual(['en:Dos', 'en:Tres']);
    expect(coordinator.isResultCurrent(await run)).toBe(true);
  });

  it('translates again on the copy a text the copy changed', async () => {
    const surface = new PreviewSurface([record(1, 1, 'Uno')]);
    surface.reading = true;
    const translated: string[] = [];
    const { provider } = fakeProvider(async (source) => {
      translated.push(source);
      return source;
    });
    const coordinator = new ReplicaTranslationCoordinator(provider, surface);

    const run = coordinator.translateCurrent(pair);
    await vi.waitFor(() => expect(surface.waiting).toBe(1));
    coordinator.handleSourceCommit(surface.swap([record(1, 2, 'Uno más')]));

    await expect(run).resolves.toMatchObject({ total: 1, completed: 1 });
    expect(translated).toEqual(['Uno', 'Uno más']);
  });

  it('translates in the background a copy its cancelled run never took', async () => {
    const surface = new PreviewSurface([record(1, 1, 'Uno')]);
    surface.reading = true;
    const translated: string[] = [];
    let gate: (() => void) | undefined;
    const { provider } = fakeProvider(async (source) => {
      translated.push(source);
      if (source === 'Uno') await new Promise<void>((resolve) => { gate = resolve; });
      return source;
    });
    const coordinator = new ReplicaTranslationCoordinator(provider, surface);
    const controller = new AbortController();

    const run = coordinator.translateCurrent(pair, { signal: controller.signal });
    await vi.waitFor(() => expect(gate).toBeDefined());
    coordinator.handleSourceCommit(surface.swap([record(1, 1, 'Uno'), record(2, 1, 'Dos')]));
    controller.abort();
    gate!();
    await expect(run).rejects.toMatchObject({ name: 'AbortError' });
    await vi.waitFor(() => expect(translated).toEqual(['Uno', 'Dos']));
  });

  it('ends at once when the surface is not reading', async () => {
    const surface = new ReadingSurface([record(1, 1, 'Uno'), record(2, 1, 'Dos')]);
    const { provider } = fakeProvider(async (source) => source);
    const coordinator = new ReplicaTranslationCoordinator(provider, surface);

    await expect(coordinator.translateCurrent(pair)).resolves.toMatchObject({
      total: 2,
      completed: 2,
    });
    expect(surface.waiting).toBe(0);
  });
});

/** A surface that goes on reading text during a run, like a scanned PDF. */
class ReadingSurface extends FakeSurface {
  reading = false;
  waiting = 0;
  #wakes: Array<() => void> = [];

  isReading(): boolean {
    return this.reading;
  }

  waitForText(signal: AbortSignal): Promise<void> {
    this.waiting += 1;
    return new Promise((resolve, reject) => {
      const abort = () => {
        this.waiting -= 1;
        reject(new DOMException('Stopped.', 'AbortError'));
      };
      signal.addEventListener('abort', abort, { once: true });
      this.#wakes.push(() => {
        signal.removeEventListener('abort', abort);
        this.waiting -= 1;
        resolve();
      });
    });
  }

  add(...added: ReplicaSourceTextRecord[]): void {
    this.records = [...this.records, ...added];
    this.#wake();
  }

  finish(...added: ReplicaSourceTextRecord[]): void {
    this.records = [...this.records, ...added];
    this.reading = false;
    this.#wake();
  }

  #wake(): void {
    const wakes = this.#wakes;
    this.#wakes = [];
    for (const wake of wakes) wake();
  }
}

/** A mirror shown first as a preview, whose full copy comes at a new lease (D163). */
class PreviewSurface extends ReadingSurface {
  readonly #extended = new Set<number>();

  extendsLease(replayLease: number): boolean {
    return this.#extended.has(replayLease);
  }

  /** Commits the full copy: the commit the engine reports, and the wake. */
  swap(records: ReplicaSourceTextRecord[]) {
    this.#extended.add(this.lease);
    this.lease += 1;
    const commit = {
      ...commitFor(this, []),
      records,
      changes: records.map((changed) => ({ kind: 'upsert' as const, record: changed })),
      reason: 'recovery' as const,
    };
    this.records = records;
    queueMicrotask(() => this.finish());
    return commit;
  }
}

class OrderedSurface extends FakeSurface {
  order: number[] = [];

  translationOrder(): Iterable<number> {
    return this.order;
  }
}

function commitFor(
  surface: FakeSurface,
  changedRecords: readonly ReplicaSourceTextRecord[] = surface.records,
) {
  return {
    document: surface.document,
    documentLanguageChanged: false,
    replayLease: surface.lease,
    records: surface.records,
    changes: changedRecords.map((changed) => ({
      kind: 'upsert' as const,
      record: changed,
    })),
    reason: 'batch' as const,
  };
}

function record(
  nodeId: number,
  revision: number,
  source: string,
  document: ReplicaSourceDocumentIdentity = documentIdentity,
): ReplicaSourceTextRecord {
  return {
    document,
    nodeId,
    nodeType: 3,
    revision,
    source,
  };
}

function controlRecord(
  nodeId: number,
  revision: number,
  source: string,
  controlTarget: 'value' | 'placeholder' | 'label',
): ReplicaSourceTextRecord {
  return {
    document: documentIdentity,
    nodeId,
    nodeType: 1,
    controlTarget,
    revision,
    source,
  };
}

function fakeProvider(
  translate: (source: string, signal?: AbortSignal) => Promise<string>,
): {
  provider: TranslationProvider & { createSession: ReturnType<typeof vi.fn> };
  destroy: ReturnType<typeof vi.fn>;
} {
  const destroy = vi.fn();
  const session: TranslationSession = { translate, destroy };
  const createSession = vi.fn(async () => session);
  return {
    provider: {
      availability: async () => 'available',
      createSession,
    },
    destroy,
  };
}
