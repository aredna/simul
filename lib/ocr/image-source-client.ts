import type { ReplicaCaptureRequest } from '../replica/contracts';
import {
  sameSourceDocument,
  sourceDocumentIdentity,
} from '../replica/source-identity';
import { createReplicaIdentity } from '../replica/replica-identity';
import { acknowledgePortDisconnect } from '../port-disconnect';
import type { SourceImageChange, SourceImageDescriptor } from './contracts';
import {
  createImageSourcePortName,
  readImageSourceRecorderMessage,
  type ImageSourceBridgeId,
  type ImageSourceReadySummary,
  type SourceImageAccessibilityTextEvidence,
  type SourceImageCaptureMetrics,
  type SourceImageFileEvidence,
} from './image-source-protocol';

export const IMAGE_SOURCE_MEASURE_TIMEOUT_MS = 1_500;
/** Encoding a large same-site image as PNG in the tab can take a while. */
export const IMAGE_SOURCE_PIXELS_TIMEOUT_MS = 10_000;
const MAX_PENDING_MEASUREMENTS = 16;

export class ImageSourceUnavailableError extends Error {
  override readonly name = 'ImageSourceUnavailableError';
}

export function isImageSourceUnavailableError(
  error: unknown,
): error is ImageSourceUnavailableError {
  return error instanceof Error && error.name === 'ImageSourceUnavailableError';
}

/**
 * What a read of an image's label gives (D168): its text; `'none'` when the
 * tab admitted the image and it has no label, which nothing but another
 * content revision can change; `'refused'` when the tab did not admit the
 * read (a protected element over the image, a control around it); or
 * nothing, when the image had changed or the tab did not answer in time.
 */
export const NO_ACCESSIBILITY_TEXT = 'none' as const;
export const ACCESSIBILITY_TEXT_REFUSED = 'refused' as const;
export type SourceImageAccessibilityTextRead =
  | SourceImageAccessibilityTextEvidence
  | typeof NO_ACCESSIBILITY_TEXT
  | typeof ACCESSIBILITY_TEXT_REFUSED
  | undefined;

export interface ImageSourceLease {
  /** Resolves after the source document's initial synchronous `<img>` scan. */
  readonly ready?: Promise<ImageSourceReadySummary | undefined>;
  /** Resolves only when the exact-document messaging channel fails unexpectedly. */
  readonly unavailable?: Promise<ImageSourceUnavailableError>;
  measure(
    descriptor: SourceImageDescriptor,
    signal?: AbortSignal,
  ): Promise<SourceImageCaptureMetrics | undefined>;
  readonly readAccessibilityText?: (
    descriptor: SourceImageDescriptor,
    policyFingerprint: string,
    controlImages: boolean,
    signal?: AbortSignal,
  ) => Promise<SourceImageAccessibilityTextRead>;
  /**
   * File facts for one eligible image (see `SourceImageFileEvidence`), or
   * undefined when the tab refuses, the image changed, or it timed out.
   */
  readonly readFile?: (
    descriptor: SourceImageDescriptor,
    includePixels: boolean,
    signal?: AbortSignal,
  ) => Promise<SourceImageFileEvidence | undefined>;
  dispose(): void;
}

export interface ImageSourceReadPolicy {
  readonly policyFingerprint: string;
  readonly controlImages: boolean;
  readonly accessibilityTextEnabled: boolean;
}

export async function openChromeImageSource(
  request: ReplicaCaptureRequest,
  onChange: (change: SourceImageChange) => void,
  signal?: AbortSignal,
  bridge: ImageSourceBridgeId = 'isolated-html',
  policy?: ImageSourceReadPolicy,
): Promise<ImageSourceLease> {
  signal?.throwIfAborted();
  if (!request.isCurrent()) throw new DOMException('Stale image source.', 'AbortError');
  const identity = createReplicaIdentity({
    sessionId: request.sessionId,
    pageEpoch: request.pageEpoch,
    generation: request.generation,
    documentId: request.documentId,
    frameId: request.frameId,
    sequence: 0,
  });
  const document = sourceDocumentIdentity(identity);
  let port: Browser.runtime.Port;
  try {
    port = browser.tabs.connect(request.tabId, {
      documentId: request.documentId,
      frameId: request.frameId,
      name: createImageSourcePortName(request.sessionId, bridge),
    });
  } catch (error) {
    throw new ImageSourceUnavailableError(readableError(error));
  }
  return new ChromeImageSourceLease(
    port,
    document,
    request,
    onChange,
    signal,
    policy,
  );
}

class ChromeImageSourceLease implements ImageSourceLease {
  readonly ready: Promise<ImageSourceReadySummary | undefined>;
  readonly unavailable: Promise<ImageSourceUnavailableError>;
  readonly #pending = new Map<
    string,
    {
      readonly resolve: (value: SourceImageCaptureMetrics | undefined) => void;
      readonly reject: (reason: unknown) => void;
      readonly timer: ReturnType<typeof setTimeout>;
      readonly signal?: AbortSignal;
      readonly onAbort: () => void;
      readonly descriptor: SourceImageDescriptor;
    }
  >();
  readonly #pendingAccessibility = new Map<
    string,
    {
      readonly resolve: (value: SourceImageAccessibilityTextRead) => void;
      readonly reject: (reason: unknown) => void;
      readonly timer: ReturnType<typeof setTimeout>;
      readonly signal?: AbortSignal;
      readonly onAbort: () => void;
      readonly descriptor: SourceImageDescriptor;
    }
  >();
  readonly #pendingFiles = new Map<
    string,
    {
      readonly resolve: (value: SourceImageFileEvidence | undefined) => void;
      readonly reject: (reason: unknown) => void;
      readonly timer: ReturnType<typeof setTimeout>;
      readonly signal?: AbortSignal;
      readonly onAbort: () => void;
      readonly descriptor: SourceImageDescriptor;
    }
  >();
  readonly #resolveUnavailable: (error: ImageSourceUnavailableError) => void;
  readonly #resolveReady: (
    summary: ImageSourceReadySummary | undefined,
  ) => void;
  #disposed = false;
  #unavailableSignalled = false;
  #readySignalled = false;

  constructor(
    private readonly port: Browser.runtime.Port,
    private readonly document: ReturnType<typeof sourceDocumentIdentity>,
    private readonly request: ReplicaCaptureRequest,
    private readonly onChange: (change: SourceImageChange) => void,
    private readonly signal?: AbortSignal,
    private readonly policy?: ImageSourceReadPolicy,
  ) {
    const ready = Promise.withResolvers<ImageSourceReadySummary | undefined>();
    this.ready = ready.promise;
    this.#resolveReady = ready.resolve;
    const unavailable = Promise.withResolvers<ImageSourceUnavailableError>();
    this.unavailable = unavailable.promise;
    this.#resolveUnavailable = unavailable.resolve;
    port.onMessage.addListener(this.#onMessage);
    port.onDisconnect.addListener(this.#onDisconnect);
    signal?.addEventListener('abort', this.#onAbort, { once: true });
    try {
      port.postMessage({
        kind: 'simul:image-source-v2:start',
        document,
        ...(policy
          ? {
              policyFingerprint: policy.policyFingerprint,
              controlImages: policy.controlImages,
              accessibilityTextEnabled: policy.accessibilityTextEnabled,
            }
          : {}),
      });
    } catch (error) {
      this.disposeWithError(
        new ImageSourceUnavailableError(readableError(error)),
      );
    }
  }

  measure(
    descriptor: SourceImageDescriptor,
    signal?: AbortSignal,
  ): Promise<SourceImageCaptureMetrics | undefined> {
    if (
      this.#disposed ||
      this.#pendingCount() >= MAX_PENDING_MEASUREMENTS ||
      !this.request.isCurrent()
    ) return Promise.reject(new ImageSourceUnavailableError('Image source is unavailable.'));
    signal?.throwIfAborted();
    const requestId = crypto.randomUUID();
    return new Promise<SourceImageCaptureMetrics | undefined>((resolve, reject) => {
      const onAbort = (): void => {
        const pending = this.#pending.get(requestId);
        if (!pending) return;
        this.#pending.delete(requestId);
        clearTimeout(pending.timer);
        reject(new DOMException('Image measurement cancelled.', 'AbortError'));
      };
      const timer = setTimeout(() => {
        this.#pending.delete(requestId);
        signal?.removeEventListener('abort', onAbort);
        resolve(undefined);
      }, IMAGE_SOURCE_MEASURE_TIMEOUT_MS);
      this.#pending.set(requestId, {
        resolve,
        reject,
        timer,
        signal,
        onAbort,
        descriptor,
      });
      signal?.addEventListener('abort', onAbort, { once: true });
      try {
        this.port.postMessage({
          kind: 'simul:image-source-v2:measure',
          requestId,
          descriptor,
        });
      } catch (error) {
        this.disposeWithError(
          new ImageSourceUnavailableError(readableError(error)),
        );
      }
    });
  }

  readAccessibilityText(
    descriptor: SourceImageDescriptor,
    policyFingerprint: string,
    controlImages: boolean,
    signal?: AbortSignal,
  ): Promise<SourceImageAccessibilityTextRead> {
    if (
      this.#disposed ||
      this.#pendingCount() >= MAX_PENDING_MEASUREMENTS ||
      !this.request.isCurrent()
    ) return Promise.reject(new ImageSourceUnavailableError('Image source is unavailable.'));
    if (
      !this.policy?.accessibilityTextEnabled ||
      policyFingerprint !== this.policy.policyFingerprint ||
      controlImages !== this.policy.controlImages
    ) {
      return Promise.reject(new ImageSourceUnavailableError(
        'Accessibility text is outside the image source policy.',
      ));
    }
    signal?.throwIfAborted();
    const requestId = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const onAbort = (): void => {
        const pending = this.#pendingAccessibility.get(requestId);
        if (!pending) return;
        this.#pendingAccessibility.delete(requestId);
        clearTimeout(pending.timer);
        reject(new DOMException('Accessibility text read cancelled.', 'AbortError'));
      };
      const timer = setTimeout(() => {
        this.#pendingAccessibility.delete(requestId);
        signal?.removeEventListener('abort', onAbort);
        resolve(undefined);
      }, IMAGE_SOURCE_MEASURE_TIMEOUT_MS);
      this.#pendingAccessibility.set(requestId, {
        resolve,
        reject,
        timer,
        signal,
        onAbort,
        descriptor,
      });
      signal?.addEventListener('abort', onAbort, { once: true });
      try {
        this.port.postMessage({
          kind: 'simul:image-source-v2:accessibility-text',
          requestId,
          descriptor,
          policyFingerprint,
          controlImages,
        });
      } catch (error) {
        this.disposeWithError(
          new ImageSourceUnavailableError(readableError(error)),
        );
      }
    });
  }

  readFile(
    descriptor: SourceImageDescriptor,
    includePixels: boolean,
    signal?: AbortSignal,
  ): Promise<SourceImageFileEvidence | undefined> {
    if (
      this.#disposed ||
      this.#pendingCount() >= MAX_PENDING_MEASUREMENTS ||
      !this.request.isCurrent()
    ) return Promise.reject(new ImageSourceUnavailableError('Image source is unavailable.'));
    signal?.throwIfAborted();
    const requestId = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const onAbort = (): void => {
        const pending = this.#pendingFiles.get(requestId);
        if (!pending) return;
        this.#pendingFiles.delete(requestId);
        clearTimeout(pending.timer);
        reject(new DOMException('Image file read cancelled.', 'AbortError'));
      };
      const timer = setTimeout(() => {
        this.#pendingFiles.delete(requestId);
        signal?.removeEventListener('abort', onAbort);
        resolve(undefined);
      }, IMAGE_SOURCE_PIXELS_TIMEOUT_MS);
      this.#pendingFiles.set(requestId, {
        resolve,
        reject,
        timer,
        signal,
        onAbort,
        descriptor,
      });
      signal?.addEventListener('abort', onAbort, { once: true });
      try {
        this.port.postMessage({
          kind: 'simul:image-source-v2:pixels',
          requestId,
          descriptor,
          includePixels,
        });
      } catch (error) {
        this.disposeWithError(
          new ImageSourceUnavailableError(readableError(error)),
        );
      }
    });
  }

  dispose(): void {
    this.disposeWithError(new DOMException('Image source closed.', 'AbortError'));
  }

  #pendingCount(): number {
    return this.#pending.size + this.#pendingAccessibility.size +
      this.#pendingFiles.size;
  }

  readonly #onMessage = (input: unknown): void => {
    if (this.#disposed || !this.request.isCurrent()) {
      this.dispose();
      return;
    }
    const message = readImageSourceRecorderMessage(input, this.document);
    if (!message) {
      this.disposeWithError(
        new ImageSourceUnavailableError('Invalid image source message.'),
      );
      return;
    }
    if (message.kind === 'simul:image-source-v2:change') {
      try {
        this.onChange(message.change);
      } catch {
        // Derived image work cannot unwind source observation.
      }
      return;
    }
    if (message.kind === 'simul:image-source-v2:ready') {
      if (this.#readySignalled) {
        this.disposeWithError(
          new ImageSourceUnavailableError('Duplicate image source readiness.'),
        );
        return;
      }
      this.#readySignalled = true;
      this.#resolveReady(message.summary);
      return;
    }
    if (message.kind === 'simul:image-source-v2:pixels') {
      const pending = this.#pendingFiles.get(message.requestId);
      if (
        pending &&
        !sameAccessibilityDescriptorIdentity(message.descriptor, pending.descriptor)
      ) {
        this.disposeWithError(new ImageSourceUnavailableError(
          'Mismatched image file response.',
        ));
        return;
      }
      this.#settlePendingFile(
        message.requestId,
        message.status === 'ready' ? message.file : undefined,
      );
      return;
    }
    if (message.kind === 'simul:image-source-v2:accessibility-text') {
      const pending = this.#pendingAccessibility.get(message.requestId);
      if (
        pending &&
        !sameAccessibilityDescriptorIdentity(
          message.descriptor,
          pending.descriptor,
        )
      ) {
        this.disposeWithError(new ImageSourceUnavailableError(
          'Mismatched accessibility text response.',
        ));
        return;
      }
      this.#settlePendingAccessibility(
        message.requestId,
        message.status === 'ready'
          ? message.evidence
          : message.status === 'none'
            ? NO_ACCESSIBILITY_TEXT
            : message.status === 'blocked'
              ? ACCESSIBILITY_TEXT_REFUSED
              : undefined,
      );
      return;
    }
    const pending = this.#pending.get(message.requestId);
    if (
      pending &&
      message.status === 'ready' &&
      !sameCaptureMetricsDescriptorIdentity(message.metrics, pending.descriptor)
    ) {
      this.disposeWithError(new ImageSourceUnavailableError(
        'Mismatched image measurement response.',
      ));
      return;
    }
    this.#settlePending(
      message.requestId,
      message.status === 'ready' ? message.metrics : undefined,
    );
  };

  readonly #onDisconnect = (): void => {
    acknowledgePortDisconnect();
    this.disposeWithError(
      new ImageSourceUnavailableError('Image source disconnected.'),
      false,
    );
  };

  readonly #onAbort = (): void => this.dispose();

  #settlePending(
    requestId: string,
    value: SourceImageCaptureMetrics | undefined,
    error?: unknown,
  ): void {
    const pending = this.#pending.get(requestId);
    if (!pending) return;
    this.#pending.delete(requestId);
    clearTimeout(pending.timer);
    pending.signal?.removeEventListener('abort', pending.onAbort);
    if (error) pending.reject(error);
    else pending.resolve(value);
  }

  #settlePendingAccessibility(
    requestId: string,
    value: SourceImageAccessibilityTextRead,
    error?: unknown,
  ): void {
    const pending = this.#pendingAccessibility.get(requestId);
    if (!pending) return;
    this.#pendingAccessibility.delete(requestId);
    clearTimeout(pending.timer);
    pending.signal?.removeEventListener('abort', pending.onAbort);
    if (error) pending.reject(error);
    else pending.resolve(value);
  }

  #settlePendingFile(
    requestId: string,
    value: SourceImageFileEvidence | undefined,
    error?: unknown,
  ): void {
    const pending = this.#pendingFiles.get(requestId);
    if (!pending) return;
    this.#pendingFiles.delete(requestId);
    clearTimeout(pending.timer);
    pending.signal?.removeEventListener('abort', pending.onAbort);
    if (error) pending.reject(error);
    else pending.resolve(value);
  }

  private disposeWithError(error: unknown, disconnect = true): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.port.onMessage.removeListener(this.#onMessage);
    this.port.onDisconnect.removeListener(this.#onDisconnect);
    this.signal?.removeEventListener('abort', this.#onAbort);
    if (!this.#readySignalled) {
      this.#readySignalled = true;
      this.#resolveReady(undefined);
    }
    for (const requestId of [...this.#pending.keys()]) {
      this.#settlePending(requestId, undefined, error);
    }
    for (const requestId of [...this.#pendingAccessibility.keys()]) {
      this.#settlePendingAccessibility(requestId, undefined, error);
    }
    for (const requestId of [...this.#pendingFiles.keys()]) {
      this.#settlePendingFile(requestId, undefined, error);
    }
    if (
      isImageSourceUnavailableError(error) &&
      !this.#unavailableSignalled
    ) {
      this.#unavailableSignalled = true;
      this.#resolveUnavailable(error);
    }
    if (disconnect) {
      try {
        this.port.disconnect();
      } catch {
        // Disconnect is idempotent across navigation teardown.
      }
    }
  }
}

function readableError(error: unknown): string {
  return error instanceof Error && error.message
    ? error.message
    : 'Image source messaging failed.';
}

function sameAccessibilityDescriptorIdentity(
  response: SourceImageDescriptor,
  pending: SourceImageDescriptor,
): boolean {
  return sameSourceDocument(response.document, pending.document) &&
    response.nodeId === pending.nodeId &&
    response.contentRevision === pending.contentRevision &&
    response.observationRevision === pending.observationRevision;
}

function sameCaptureMetricsDescriptorIdentity(
  response: SourceImageCaptureMetrics,
  pending: SourceImageDescriptor,
): boolean {
  return sameSourceDocument(response.document, pending.document) &&
    response.nodeId === pending.nodeId &&
    response.contentRevision === pending.contentRevision &&
    response.observationRevision === pending.observationRevision;
}
