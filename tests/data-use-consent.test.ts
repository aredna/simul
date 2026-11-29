import { readFileSync } from 'node:fs';

import { parseHTML } from 'linkedom';
import { describe, expect, it, vi } from 'vitest';

import { requireDataUseConsent } from '../entrypoints/sidepanel/data-use-consent-gate';
import {
  DATA_USE_CONSENT_VERSION,
  createDataUseConsentRecord,
  isCurrentDataUseConsent,
} from '../lib/data-use-consent';
import { applyEditionToDocument } from '../lib/edition-markup';
import type { SupportedLanguage } from '../lib/translation-provider';

const read = (path: string) =>
  readFileSync(new URL(path, import.meta.url), 'utf8');
const markup = read('../entrypoints/sidepanel/index.html');
const boot = read('../entrypoints/sidepanel/boot.ts');

function editionDocument(edition: 'public' | 'dev'): Document {
  const { document } = parseHTML(markup);
  applyEditionToDocument(document as unknown as Document, edition);
  return document as unknown as Document;
}

function setup(options: {
  stored?: unknown;
  readFails?: boolean;
  saveFails?: boolean;
  target?: SupportedLanguage;
  availability?: 'available' | 'downloadable';
  failOn?: string;
} = {}) {
  const document = editionDocument('public');
  const dialog = document.querySelector<HTMLDialogElement>('#data-use-consent')!;
  const agreeButton = document.querySelector<HTMLButtonElement>('#agree-data-use')!;
  const showModal = vi.fn();
  const close = vi.fn();
  // linkedom does not take listeners away when their signal aborts.
  const guards = new Map<string, { listener: (event: Event) => void; signal: AbortSignal }>();
  vi.spyOn(document, 'addEventListener').mockImplementation(((
    type: string,
    listener: (event: Event) => void,
    { signal }: { signal: AbortSignal },
  ) => { guards.set(type, { listener, signal }); }) as never);
  Object.assign(dialog, { showModal, close });
  const listeners = new Set<(value: unknown) => void>();
  const save = vi.fn(async (_record: unknown) => {
    if (options.saveFails) throw new Error('quota');
  });
  const destroy = vi.fn();
  const createSession = vi.fn(async () => ({
    translate: async (text: string) => {
      if (text === options.failOn) throw new Error('boom');
      return `ja:${text}`;
    },
    destroy,
  }));
  let passed = false;
  const done = requireDataUseConsent({
    document,
    storage: {
      read: async () => {
        if (options.readFails) throw new Error('storage');
        return options.stored;
      },
      save,
      onChange: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    provider: {
      availability: async () => options.availability ?? 'available',
      createSession,
    } as never,
    targetLanguage: async () => options.target ?? 'en',
  }).then(() => { passed = true; });
  return {
    dialog,
    guards,
    showModal,
    close,
    save,
    listeners,
    createSession,
    destroy,
    done,
    passed: () => passed,
    settled: () => new Promise<void>((resolve) => setTimeout(resolve)),
    agree: () => agreeButton.dispatchEvent(
      new (document.defaultView as unknown as typeof globalThis).Event('click'),
    ),
  };
}

describe('the stored agreement', () => {
  it('counts only for the current disclosure or a later one', () => {
    expect(isCurrentDataUseConsent(createDataUseConsentRecord())).toBe(true);
    expect(isCurrentDataUseConsent({ version: DATA_USE_CONSENT_VERSION + 1 })).toBe(true);
    for (const value of [
      undefined, null, true, 1, 'yes', {}, [],
      { version: DATA_USE_CONSENT_VERSION - 1 },
      { version: String(DATA_USE_CONSENT_VERSION) },
      { version: Number.NaN }, { version: Infinity }, { version: 1.5 },
    ]) expect(isCurrentDataUseConsent(value), JSON.stringify(value)).toBe(false);
  });
});

describe('the consent gate', () => {
  it('lets the panel start at once, and shows nothing, when the agreement is stored', async () => {
    const gate = setup({ stored: createDataUseConsentRecord() });
    await gate.done;

    expect(gate.showModal).not.toHaveBeenCalled();
    expect(gate.dialog.isConnected).toBe(false);
    expect(gate.listeners.size).toBe(0);
    expect(gate.save).not.toHaveBeenCalled();
  });

  it.each([
    ['a first opening', {}],
    ['an agreement to an older disclosure', { stored: { version: DATA_USE_CONSENT_VERSION - 1 } }],
    ['a value that is not an agreement', { stored: 'yes' }],
    ['storage that cannot be read', { readFails: true }],
  ])('waits for the button after %s', async (_name, options) => {
    const gate = setup(options);
    await gate.settled();
    expect(gate.showModal).toHaveBeenCalledTimes(1);
    expect(gate.passed()).toBe(false);

    gate.agree();
    await gate.done;
    expect(gate.save).toHaveBeenCalledExactlyOnceWith(createDataUseConsentRecord());
    expect(gate.close).toHaveBeenCalledTimes(1);
    expect(gate.dialog.isConnected).toBe(false);
    expect(gate.listeners.size).toBe(0);
  });

  it('starts for this window when the agreement cannot be saved', async () => {
    const gate = setup({ saveFails: true });
    await gate.settled();
    gate.agree();
    await gate.done;
    expect(gate.passed()).toBe(true);
  });

  it('starts when the reader agrees in another window, and only then', async () => {
    const gate = setup();
    await gate.settled();
    for (const value of [undefined, 'yes', { version: DATA_USE_CONSENT_VERSION - 1 }]) {
      for (const listener of gate.listeners) listener(value);
    }
    await gate.settled();
    expect(gate.passed()).toBe(false);

    for (const listener of gate.listeners) listener(createDataUseConsentRecord());
    await gate.done;
    expect(gate.save).not.toHaveBeenCalled();
    expect(gate.dialog.isConnected).toBe(false);
  });

  it('keeps a dropped file from replacing the panel while it waits, not after', async () => {
    const gate = setup();
    await gate.settled();
    for (const type of ['dragover', 'drop']) {
      const preventDefault = vi.fn();
      gate.guards.get(type)!.listener({ preventDefault } as unknown as Event);
      expect(preventDefault, type).toHaveBeenCalledTimes(1);
      expect(gate.guards.get(type)!.signal.aborted).toBe(false);
    }
    gate.agree();
    await gate.done;
    expect([...gate.guards.values()].every(({ signal }) => signal.aborted)).toBe(true);
  });
});

describe('the disclosure in the language of the interface', () => {
  const texts = (dialog: HTMLElement) =>
    [...dialog.querySelectorAll('[data-ui-label]')].map((label) => label.textContent);

  it('is translated as one when the pair is installed', async () => {
    const gate = setup({ target: 'ja' });
    await gate.settled();
    expect(texts(gate.dialog).every((text) => text?.startsWith('ja:'))).toBe(true);
    expect(gate.dialog.getAttribute('lang')).toBe('ja');
    expect(gate.destroy).toHaveBeenCalledTimes(1);
    expect(gate.passed()).toBe(false);
  });

  it.each([
    ['English is wanted', { target: 'en' as const }],
    ['one label fails', { target: 'ja' as const, failOn: 'Agree and start' }],
    ['the pair would have to be downloaded', { target: 'ja' as const, availability: 'downloadable' as const }],
  ])('stays English when %s', async (_name, options) => {
    const gate = setup(options);
    const english = texts(gate.dialog);
    await gate.settled();
    expect(texts(gate.dialog)).toEqual(english);
    expect(gate.dialog.hasAttribute('lang')).toBe(false);
    if ('availability' in options) expect(gate.createSession).not.toHaveBeenCalled();
  });
});

describe('the panel', () => {
  it('is loaded only after the agreement', () => {
    // The page runs the start file, and nothing else.
    expect([...editionDocument('public').querySelectorAll('script')]
      .map((script) => script.getAttribute('src'))).toEqual(['./boot.ts']);
    const gate = boot.indexOf('await requireDataUseConsent({');
    const load = boot.indexOf("await import('./main');");
    expect(gate).toBeGreaterThan(0);
    expect(load).toBeGreaterThan(gate);
    expect(boot.match(/main/gu)).toHaveLength(2);
    expect(boot).not.toMatch(/addListener|addEventListener|runtime\.|scripting|tabs\./u);
  });

  it.each(['public', 'dev'] as const)(
    'says in the %s edition what Simul reads, and links the privacy policy',
    (edition) => {
      const document = editionDocument(edition);
      const dialog = document.querySelector('#data-use-consent')!;
      // Esc and a click outside do not answer the question.
      expect(dialog.getAttribute('closedby')).toBe('none');
      expect(document.getElementById(dialog.getAttribute('aria-labelledby')!)?.localName)
        .toBe('h1');
      expect(dialog.hasAttribute('open')).toBe(false);
      const text = dialog.textContent!.replace(/\s+/gu, ' ');
      for (const part of [
        'text, images and layout', 'frames', 'form fields', 'messages',
        'address of the tab', 'clicks, keys, focus and scroll',
        'Pictures of the visible part of the tab', 'page number of a PDF',
        'passwords, payment-card numbers or one-time codes',
        'only to show and translate', 'on your computer',
        'Simul reads nothing until you agree',
      ]) expect(text).toContain(part);
      expect(dialog.querySelectorAll('button')).toHaveLength(1);
      // Each visible sentence is one label the localizer can translate.
      for (const label of dialog.querySelectorAll<HTMLElement>('p, li, h1, button, a')) {
        const own = label.closest('[data-ui-label]') ?? label.querySelector('[data-ui-label]');
        expect(own?.getAttribute('data-ui-label')).toBe(own?.textContent);
      }
      const links = [...document.querySelectorAll<HTMLAnchorElement>('a.privacy-link')];
      expect(links).toHaveLength(2);
      expect(new Set(links.map((link) => link.getAttribute('href'))).size).toBe(1);
      for (const link of links) {
        expect(link.getAttribute('target')).toBe('_blank');
        expect(link.getAttribute('rel')).toContain('noopener');
      }
      expect(links.some((link) => link.closest('#control-overlay'))).toBe(true);
    },
  );
});
