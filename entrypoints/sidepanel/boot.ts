import { ChromeTranslatorProvider } from '../../lib/chrome-translator';
import { createBrowserDataUseConsentStorage } from '../../lib/data-use-consent';
import {
  STORAGE_KEY,
  configureDefaultTargetLanguage,
  parseCompanionPreferences,
} from '../../lib/preferences';
import { requireDataUseConsent } from './data-use-consent-gate';

/**
 * Starts the panel once the reader has agreed to what Simul reads (D251).
 * The panel itself (main.ts) is not loaded before that: it listens to no
 * tab, connects to nothing and adds no script to a page.
 */
void (async () => {
  await requireDataUseConsent({
    document,
    storage: createBrowserDataUseConsentStorage(),
    provider: new ChromeTranslatorProvider(),
    targetLanguage: async () => {
      configureDefaultTargetLanguage(browser.i18n.getUILanguage());
      const stored = await browser.storage.local.get(STORAGE_KEY);
      return parseCompanionPreferences(stored[STORAGE_KEY]).targetLanguage;
    },
  });
  await import('./main');
})();
