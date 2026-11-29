/**
 * The reader's agreement to what Simul reads (D251). The Chrome Web Store
 * asks an extension that handles user data, also on the device only, to say
 * so in its own interface and to wait for a clear agreement first.
 */
export const DATA_USE_CONSENT_STORAGE_KEY = 'simul:data-use-consent';

/**
 * The version of the disclosure in the panel's markup (`#data-use-consent`).
 * Raise it when Simul reads, uses or sends something the disclosure does not
 * say: every reader is then asked again.
 */
export const DATA_USE_CONSENT_VERSION = 1;

export interface DataUseConsentRecord {
  readonly version: number;
}

export interface DataUseConsentStorage {
  read(): Promise<unknown>;
  save(record: DataUseConsentRecord): Promise<void>;
  /** Reports each stored change, whichever window made it; returns its end. */
  onChange(listener: (value: unknown) => void): () => void;
}

export function createDataUseConsentRecord(): DataUseConsentRecord {
  return { version: DATA_USE_CONSENT_VERSION };
}

/** Whether a stored value is an agreement to the current disclosure. */
export function isCurrentDataUseConsent(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const { version } = value as { readonly version?: unknown };
  return typeof version === 'number' &&
    Number.isSafeInteger(version) &&
    version >= DATA_USE_CONSENT_VERSION;
}

/** The agreement beside the settings; a reset of the settings keeps it. */
export function createBrowserDataUseConsentStorage(): DataUseConsentStorage {
  return {
    read: async () => (
      await browser.storage.local.get(DATA_USE_CONSENT_STORAGE_KEY)
    )[DATA_USE_CONSENT_STORAGE_KEY],
    save: (record) => browser.storage.local.set({
      [DATA_USE_CONSENT_STORAGE_KEY]: record,
    }),
    onChange: (listener) => {
      const changed = (
        changes: Record<string, { readonly newValue?: unknown }>,
        areaName: string,
      ): void => {
        if (areaName !== 'local' || !(DATA_USE_CONSENT_STORAGE_KEY in changes)) return;
        listener(changes[DATA_USE_CONSENT_STORAGE_KEY]?.newValue);
      };
      browser.storage.onChanged.addListener(changed);
      return () => browser.storage.onChanged.removeListener(changed);
    },
  };
}
