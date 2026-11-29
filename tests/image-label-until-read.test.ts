import { parseHTML } from 'linkedom';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import type { SourceImageChange, SourceImageDescriptor } from '../lib/ocr/contracts';
import type { ImageRecognitionCoordinator } from '../lib/ocr/image-analysis-coordinator';
import { encodeImageRegionAsPngDataUrl } from '../lib/ocr/image-source-session';
import {
  ImageTranslationController,
  type ImageTranslationConfiguration,
} from '../lib/ocr/image-translation-controller';
import type { PixelAcquisitionCoordinator } from '../lib/ocr/pixel-acquisition';

const sourceDocument = {
  sessionId: 'label-until-read',
  pageEpoch: 5,
  generation: 5,
  documentId: 'document',
  frameId: 0,
} as const;
const request = { ...sourceDocument, tabId: 4, isCurrent: () => true };
const base: SourceImageDescriptor = {
  document: sourceDocument,
  nodeId: 12,
  sourceKind: 'img',
  contentRevision: 1,
  observationRevision: 1,
  visibility: 'visible',
  connected: true,
  renderedWidth: 200,
  renderedHeight: 100,
  captureRevision: 1,
  pictureRevision: 1,
  admissionRevision: 1,
};
const LABEL = 'A long and descriptive label of the summer sale banner picture';

type Read = 'words' | 'empty' | 'host-unavailable';
type Capture = 'ready' | 'inactive' | 'hidden' | 'too-small-visible' | 'unstable' | 'clipped';

function setup() {
  const { document } = parseHTML('<html><body><img></body></html>');
  const image = document.querySelector('img') as unknown as HTMLImageElement;
  Object.defineProperties(image, {
    currentSrc: { configurable: true, value: 'https://a.test/card.png' },
    complete: { configurable: true, value: true },
    naturalWidth: { configurable: true, value: 600 },
    naturalHeight: { configurable: true, value: 300 },
  });
  let emit!: (change: SourceImageChange) => void;
  const now = {
    capture: 'ready' as Capture,
    read: 'words' as Read,
    fromFile: false,
    label: LABEL,
    hash: (): string => 'd1'.repeat(32),
    /** Runs while a capture or an OCR read is under way. */
    whileWorking: async (): Promise<void> => undefined,
  };
  /** What lay over the image each time something happened. */
  const seen: string[] = [];
  const shown = (): string =>
    (document.querySelector('[data-simul-image-overlay="12"]') as HTMLElement | null)
      ?.dataset.simulImageMethod ?? 'none';
  const acquire = vi.fn(async (descriptor: SourceImageDescriptor, signal: AbortSignal) => {
    seen.push(shown());
    await now.whileWorking();
    signal.throwIfAborted();
    if (now.capture !== 'ready') {
      return { status: 'deferred' as const, reason: now.capture, retryAfterMs: 5_000 };
    }
    return {
      status: 'ready' as const,
      pixels: {
        descriptor,
        pixelHash: now.hash(),
        encoded: new Blob([new Uint8Array([1])], { type: 'image/png' }),
        bitmapWidth: 200,
        bitmapHeight: 100,
        cropOffsetXCss: 0,
        cropOffsetYCss: 0,
        cropWidthCss: 200,
        cropHeightCss: 100,
        renderedWidthCss: 200,
        renderedHeightCss: 100,
        nearestElementLanguage: 'en' as const,
        ...(now.fromFile ? { pixelSource: 'mirror' as const } : {}),
      },
    };
  });
  const recognize = vi.fn(async () => {
    seen.push(shown());
    await now.whileWorking();
    if (now.read === 'host-unavailable') {
      return { status: 'failed' as const, code: 'host-unavailable' as const };
    }
    const words = now.read === 'words';
    return {
      status: 'complete' as const,
      cacheHit: false,
      selectedQuality: {
        candidateRegions: words ? 1 : 0,
        acceptedRegions: words ? 1 : 0,
        corroboratedRegions: 0,
        uncertainRegions: 0,
        rejectedBlankRegions: 0,
        rejectedPunctuationRegions: 0,
        rejectedLowConfidenceRegions: 0,
        rejectedUncorroboratedRegions: 0,
      },
      result: {
        providerId: 'tesseract' as const,
        bitmapWidth: 200,
        bitmapHeight: 100,
        transcript: words ? 'Summer sale' : '',
        ...(words ? { transcriptConfidence: 0.98 } : {}),
        regions: words
          ? [{
              text: 'Summer sale',
              confidence: 0.98,
              boundingBox: { x: 20, y: 25, width: 100, height: 30 },
            }]
          : [],
      },
    };
  });
  const controller = new ImageTranslationController({
    openSource: async (_request, onChange) => {
      emit = onChange;
      queueMicrotask(() => onChange({ kind: 'upsert', descriptor: base }));
      return {
        measure: async () => undefined,
        readAccessibilityText: async (current: SourceImageDescriptor) => ({
          document: sourceDocument,
          nodeId: current.nodeId,
          contentRevision: current.contentRevision,
          observationRevision: current.observationRevision,
          text: now.label,
          source: 'alt' as const,
          nearestElementLanguage: 'en' as const,
        }),
        dispose: () => undefined,
      };
    },
    createPixelCoordinator: () => ({ acquire }) as unknown as PixelAcquisitionCoordinator,
    createRecognitionCoordinator: () => ({
      recognize,
      clear: () => undefined,
      advanceResetEpoch: () => true,
    }) as unknown as ImageRecognitionCoordinator,
    resolveAnchor: () => ({
      document: sourceDocument,
      replayLease: 1,
      image,
      iframe: { contentDocument: document } as unknown as HTMLIFrameElement,
    }),
    translationProvider: {
      availability: async () => 'available',
      createSession: async () => ({
        translate: async (text: string) => `[${text}]`,
        destroy: () => undefined,
      }),
    },
    onDiagnostic: () => seen.push(shown()),
    projector: {
      scheduleFrame: () => 1,
      cancelFrame: () => undefined,
      createResizeObserver: () => undefined,
    },
  });
  onTestFinished(() => controller.dispose());
  const configuration: ImageTranslationConfiguration = {
    enabled: true,
    scanPolicy: 'visible-only',
    skipSmallImages: false,
    providerOrder: ['tesseract'],
    methodOrder: ['accessibility-text', 'tesseract'],
    disabledMethodIds: [],
    sourceLanguage: 'en',
    targetLanguage: 'ja',
    translationIdle: true,
    resetEpoch: 0,
  };
  /** Nothing has happened for a while, however long the machine takes over it. */
  const settled = async (): Promise<void> => {
    let last = '';
    for (let quiet = 0, rounds = 0; quiet < 4 && rounds < 150; rounds += 1) {
      await new Promise((resolve) => setTimeout(resolve, 16));
      const state = JSON.stringify([
        shown(), acquire.mock.calls.length, recognize.mock.calls.length,
      ]);
      quiet = state === last ? quiet + 1 : 0;
      last = state;
    }
  };
  /** It comes to lie over the image, and stays. */
  const shows = async (method: string): Promise<void> => {
    await vi.waitFor(() => expect(shown()).toBe(method), { timeout: 3_000 });
    await settled();
    expect(shown()).toBe(method);
  };
  return {
    controller,
    now,
    seen,
    shows,
    acquire,
    recognize,
    configuration,
    settled,
    start: async (): Promise<void> => {
      controller.configure(configuration);
      controller.activateReplica(request, 3, 1);
      await settled();
    },
    change: async (descriptor: Partial<SourceImageDescriptor>): Promise<void> => {
      emit({ kind: 'upsert', descriptor: { ...base, ...descriptor } });
      await settled();
    },
  };
}

describe('an image with alt text that could not be read yet (D250)', () => {
  it.each([
    ['host-unavailable', { read: 'host-unavailable' }],
    ['inactive', { capture: 'inactive' }],
    ['hidden', { capture: 'hidden' }],
    ['too-small-visible', { capture: 'too-small-visible' }],
  ] as const)('is read once %s has passed', async (_, failure) => {
    const harness = setup();
    Object.assign(harness.now, failure);
    await harness.start();
    await harness.shows('accessibility-text');

    Object.assign(harness.now, { capture: 'ready', read: 'words' });
    harness.controller.resume();
    await harness.settled();
    await harness.shows('tesseract');
  });

  it('is read when it moves after captures that could not be used', async () => {
    const harness = setup();
    harness.now.capture = 'unstable';
    await harness.start();
    await vi.waitFor(() => expect(harness.acquire).toHaveBeenCalledTimes(2));
    await harness.shows('accessibility-text');
    expect(harness.acquire).toHaveBeenCalledTimes(2);

    harness.now.capture = 'ready';
    harness.seen.length = 0;
    await harness.change({ captureRevision: 2, observationRevision: 2 });
    await harness.shows('tesseract');
    // Its alt text stayed over it until then.
    expect(harness.seen).not.toContain('none');
  });

  it('keeps its alt text when its pictures keep changing and hold no text', async () => {
    const harness = setup();
    let captures = 0;
    harness.now.read = 'empty';
    harness.now.hash = () => String(captures += 1).padStart(64, '0');
    await harness.start();
    await vi.waitFor(() => expect(harness.acquire).toHaveBeenCalledTimes(3));
    await harness.shows('accessibility-text');
    expect(harness.acquire).toHaveBeenCalledTimes(3);
  });
});

describe('an image whose words are shown (D250)', () => {
  it.each(['ready', 'hidden', 'unstable', 'clipped'] as const)(
    'keeps them while it is looked at again: %s',
    async (capture) => {
      const harness = setup();
      await harness.start();
      await harness.shows('tesseract');

      harness.now.capture = capture;
      harness.seen.length = 0;
      await harness.change({
        captureRevision: 2,
        observationRevision: 2,
        admissionRevision: 2,
      });
      await vi.waitFor(() => expect(harness.acquire.mock.calls.length).toBeGreaterThan(1));
      await harness.shows('tesseract');
      expect(new Set(harness.seen)).toEqual(new Set(['tesseract']));
      await harness.shows('tesseract');
    },
  );

  it('keeps words of its file as its file\'s when its alt text changes', async () => {
    const harness = setup();
    harness.now.fromFile = true;
    await harness.start();
    await harness.shows('tesseract');
    harness.now.label = 'Another long and descriptive label for the picture of the sale';
    await harness.change({ contentRevision: 2, observationRevision: 2 });
    await harness.shows('tesseract');

    // What passes over the image says nothing of its file (D182).
    harness.acquire.mockClear();
    await harness.change({
      contentRevision: 2,
      captureRevision: 2,
      observationRevision: 3,
      admissionRevision: 2,
    });
    expect(harness.acquire).not.toHaveBeenCalled();
    expect(harness.recognize).toHaveBeenCalledOnce();
    await harness.shows('tesseract');
  });
});

it('a run that a new one replaced does not end the new one (D250)', async () => {
  const harness = setup();
  const releases: (() => void)[] = [];
  harness.now.whileWorking = () => new Promise((resolve) => releases.push(resolve));
  harness.controller.configure({
    ...harness.configuration,
    disabledMethodIds: ['accessibility-text'],
  });
  harness.controller.activateReplica(request, 3, 1);
  await vi.waitFor(() => expect(harness.acquire).toHaveBeenCalledTimes(1));

  // Alt text is switched on while the first screenshot is made, which nothing
  // can call off.
  harness.controller.configure(harness.configuration);
  await vi.waitFor(() => expect(harness.acquire).toHaveBeenCalledTimes(2));
  releases[1]!();
  await vi.waitFor(() => expect(harness.recognize).toHaveBeenCalledOnce());
  expect(harness.controller.busy).toBe(true);
  releases[0]!();
  await harness.settled();

  expect(harness.controller.busy).toBe(true);
  expect(harness.controller.cancelCurrent()).toBe(true);
  releases[2]!();
});

describe('encodeImageRegionAsPngDataUrl', () => {
  it('draws an SVG that says no size of its own, which Chrome makes no bitmap of (D250)', async () => {
    const drawn: unknown[][] = [];
    vi.stubGlobal('createImageBitmap', async () => {
      throw new DOMException('An SVG image without natural dimensions.', 'InvalidStateError');
    });
    vi.stubGlobal('OffscreenCanvas', class {
      getContext() {
        return { drawImage: (...drawing: unknown[]) => drawn.push(drawing) };
      }
      async convertToBlob() {
        return new Blob(['png'], { type: 'image/png' });
      }
    });
    vi.stubGlobal('FileReader', class {
      result: string | undefined;
      onload: (() => void) | undefined;
      readAsDataURL() {
        this.result = 'data:image/png;base64,cG5n';
        this.onload?.();
      }
    });
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    const image = { naturalWidth: 300, naturalHeight: 75 } as HTMLImageElement;
    await expect(encodeImageRegionAsPngDataUrl(image, {
      sourceX: 0,
      sourceY: 0,
      sourceWidth: 300,
      sourceHeight: 75,
      width: 300,
      height: 75,
    })).resolves.toBe('data:image/png;base64,cG5n');
    expect(drawn).toEqual([[image, 0, 0, 300, 75, 0, 0, 300, 75]]);
  });
});
