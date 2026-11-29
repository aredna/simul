/**
 * Chrome sets `runtime.lastError` while it tells a Port's `onDisconnect`
 * listeners why the Port closed: the page went into the back/forward cache,
 * or went before the connection reached it ("Receiving end does not exist").
 * Both are the ordinary end of a page. An error nobody reads is listed in
 * chrome://extensions as "Unchecked runtime.lastError", so every
 * `onDisconnect` listener calls this first (D250).
 */
export function acknowledgePortDisconnect(): void {
  try {
    void (globalThis as {
      readonly chrome?: { readonly runtime?: { readonly lastError?: unknown } };
    }).chrome?.runtime?.lastError;
  } catch {
    // A page script that outlived its extension has no runtime to ask.
  }
}
