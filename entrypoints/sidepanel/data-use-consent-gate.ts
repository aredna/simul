import { resolveUiLabelTranslations } from '../../lib/companion-ui-localization';
import {
  createDataUseConsentRecord,
  isCurrentDataUseConsent,
  type DataUseConsentStorage,
} from '../../lib/data-use-consent';
import { settle } from '../../lib/settle';
import { translateWithSession } from '../../lib/translation-pipeline';
import type {
  SupportedLanguage,
  TranslationPair,
  TranslationProvider,
  TranslationSession,
} from '../../lib/translation-provider';

export interface DataUseConsentGateEnvironment {
  /** The panel's page, with `#data-use-consent` and `#agree-data-use` in it. */
  readonly document: Document;
  readonly storage: DataUseConsentStorage;
  readonly provider: Pick<TranslationProvider, 'availability' | 'createSession'>;
  /** The language the interface is shown in. */
  readonly targetLanguage: () => Promise<SupportedLanguage>;
}

/**
 * Resolves once the reader has agreed to what Simul reads: at once when the
 * agreement is stored, else when they select the button, here or in another
 * open window. The panel is loaded only after it (boot.ts). What cannot be
 * read counts as not agreed; an agreement that cannot be saved still holds
 * for this window, which asks again when next opened.
 */
export async function requireDataUseConsent(
  environment: DataUseConsentGateEnvironment,
): Promise<void> {
  const { document, storage } = environment;
  const dialog = document.querySelector<HTMLDialogElement>('#data-use-consent');
  const agreeButton = document.querySelector<HTMLButtonElement>('#agree-data-use');
  if (!dialog || !agreeButton) throw new Error('The data use disclosure is missing.');
  const waiting = new AbortController();
  const agreed = Promise.withResolvers<void>();
  // Heard from before the first read, so an agreement given in another
  // window between the two is not missed.
  const stopListening = storage.onChange((value) => {
    if (isCurrentDataUseConsent(value)) agreed.resolve();
  });
  try {
    const stored = await settle(storage.read());
    if (stored.ok && isCurrentDataUseConsent(stored.value)) return;

    const { signal } = waiting;
    agreeButton.addEventListener('click', () => {
      agreeButton.disabled = true;
      void settle(storage.save(createDataUseConsentRecord()));
      agreed.resolve();
    }, { signal });
    // The panel's own drop handling has not started: without this, a file
    // dropped on the panel would replace it.
    for (const type of ['dragover', 'drop']) {
      document.addEventListener(type, (event) => event.preventDefault(), { signal });
    }
    dialog.showModal();
    void localizeDisclosure(dialog, environment, signal);
    await agreed.promise;
    dialog.close();
  } finally {
    waiting.abort();
    stopListening();
    // Out of the document: the interface's label set is the panel's alone.
    dialog.remove();
  }
}

/**
 * Shows the disclosure in the interface's language when that pair is
 * installed, all of it or none. It never starts a download: no one has
 * agreed to anything yet.
 */
async function localizeDisclosure(
  dialog: HTMLDialogElement,
  { provider, targetLanguage }: DataUseConsentGateEnvironment,
  signal: AbortSignal,
): Promise<void> {
  const target = await settle(targetLanguage());
  if (!target.ok || target.value === 'en') return;
  const pair: TranslationPair = { sourceLanguage: 'en', targetLanguage: target.value };
  const labels = [...dialog.querySelectorAll<HTMLElement>('[data-ui-label]')];
  let session: TranslationSession | undefined;
  try {
    const result = await resolveUiLabelTranslations(
      labels.map((label) => label.dataset.uiLabel ?? ''),
      target.value,
      async (source) => {
        signal.throwIfAborted();
        if (!session) {
          if (await provider.availability(pair) !== 'available') {
            throw new Error('The UI language pair is not installed yet.');
          }
          session = await provider.createSession(pair, { signal });
        }
        return translateWithSession(session, source, signal);
      },
    );
    if (!result.localized || signal.aborted) return;
    for (const label of labels) {
      label.textContent = result.labels.get(label.dataset.uiLabel ?? '') ?? label.textContent;
    }
    dialog.lang = target.value;
    dialog.dir = 'auto';
  } finally {
    session?.destroy();
  }
}
