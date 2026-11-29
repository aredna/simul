import { parseHTML } from 'linkedom';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  CSS_PICTURE_DECODE_WAIT_MS,
  hasProtectedSiblingOverlap,
  hasSafeCaptureGeometry,
  hasSourceAriaControlledRegionAncestor,
  ImageSourceSession,
  nearestValidElementLanguage,
  PICTURE_PAINT_WAIT_LIMIT_MS,
  readDirectImageAccessibilityText,
} from '../lib/ocr/image-source-session';
import { normalizeAccessibilityImageText } from '../lib/ocr/accessibility-image-text';
import type { SourceImageDescriptor } from '../lib/ocr/contracts';
import { createImageSourcePortName } from '../lib/ocr/image-source-protocol';
import { SourceImageObserver } from '../lib/ocr/source-image-observer';
import type { ReplicaSourceDocumentIdentity } from '../lib/replica/source-identity';
import { createSourceControlledContentPolicy } from '../lib/replica/source-privacy-policy';
import { sourceDocumentSecretClassifier } from '../lib/replica/source-secret-classifier';
import {
  installSourceShadowRootReader,
  readSourceShadowRoot,
} from '../lib/replica/source-shadow-root';
import { closedRootReader } from './support/closed-shadow-roots';
import { createPassShareLedger } from '../lib/browser-scheduling';
import { DOCUMENT_NAMES, nameOnDocument } from './support/named-document';

const baseStyle = {
  display: 'block',
  visibility: 'visible',
  opacity: '1',
  contentVisibility: 'visible',
  clipPath: 'none',
  maskImage: 'none',
  perspective: 'none',
  rotate: 'none',
  transform: 'none',
  overflowX: 'visible',
  overflowY: 'visible',
} as unknown as CSSStyleDeclaration;

describe('image source capture safety', () => {
  it('reports content-free initial candidate and observed image counts', () => {
    const { document, window } = parseHTML(
      '<html><body><img id="tracked"><button><img id="private"></button></body></html>',
    );
    const tracked = document.querySelector<HTMLImageElement>('#tracked')!;
    const privateImage = document.querySelector<HTMLImageElement>('#private')!;
    setImageFacts(tracked);
    setImageFacts(privateImage);
    const identity: ReplicaSourceDocumentIdentity = {
      sessionId: 'image-ready-session',
      pageEpoch: 1,
      generation: 1,
      documentId: 'image-ready-document',
      frameId: 0,
    };
    const port = new FakeImageSourcePort(
      createImageSourcePortName(identity.sessionId),
    );
    const session = new ImageSourceSession({
      port,
      document: document as unknown as Document,
      window: window as unknown as Window,
      resolveNode: () => null,
      getNodeId: (image) => image === tracked ? 7 : 9,
      createObserver: (environment) => new SourceImageObserver({
        ...environment,
        createIntersectionObserver: () => new NoopElementObserver(),
        createResizeObserver: () => new NoopElementObserver(),
        createMutationObserver: () => new NoopMutationObserver(),
      }),
    });

    port.emitMessage({
      kind: 'simul:image-source-v2:start',
      document: identity,
    });

    expect(port.messages.at(-1)).toEqual({
      kind: 'simul:image-source-v2:ready',
      document: identity,
      summary: { candidateImages: 2, observedImages: 1 },
    });
    expect(JSON.stringify(port.messages.at(-1))).not.toMatch(
      /(?:src|url|pixels|text|hash|nodeId)/iu,
    );
    session.dispose();
  });

  it('reads a page whose images take the names of its document\'s properties (D213)', () => {
    const run = (name?: string) => {
      const { document, window } = parseHTML(
        '<html><body><img id="tracked"><button><img id="private"></button><img id="named"></body></html>',
      );
      const tracked = document.querySelector<HTMLImageElement>('#tracked')!;
      setImageFacts(tracked);
      setImageFacts(document.querySelector<HTMLImageElement>('#private')!);
      setImageFacts(document.querySelector<HTMLImageElement>('#named')!);
      const undo = name
        ? nameOnDocument(document as unknown as Document, name, document.querySelector('#named')!)
        : () => {};
      const identity: ReplicaSourceDocumentIdentity = {
        sessionId: 'image-named-session',
        pageEpoch: 1,
        generation: 1,
        documentId: 'image-named-document',
        frameId: 0,
      };
      const port = new FakeImageSourcePort(createImageSourcePortName(identity.sessionId));
      try {
        const session = new ImageSourceSession({
          port,
          document: document as unknown as Document,
          window: window as unknown as Window,
          resolveNode: () => null,
          getNodeId: (image) => image === tracked ? 7 : 9,
          createObserver: (environment) => new SourceImageObserver({
            ...environment,
            createIntersectionObserver: () => new NoopElementObserver(),
            createResizeObserver: () => new NoopElementObserver(),
            createMutationObserver: () => new NoopMutationObserver(),
          }),
        });
        port.emitMessage({ kind: 'simul:image-source-v2:start', document: identity });
        session.dispose();
        return JSON.stringify(port.messages);
      } catch (error) {
        return String(error);
      } finally {
        undo();
      }
    };
    const expected = run();
    expect(expected).toContain('candidateImages');
    expect(DOCUMENT_NAMES.filter((name) => run(name) !== expected)).toEqual([]);
  });

  it('gives no rectangle for a screenshot before the pass that reads a change of the page has read the controls (D201)', async () => {
    // What a change asks of the whole document is read in slices after it,
    // in the share of the tab's time of the live passes: until that pass has
    // read the controls, what the change did to them is not known.
    const { document, window } = parseHTML(
      '<html><body><p id="ticker">1</p><img id="image"></body></html>',
    );
    const image = document.querySelector<HTMLImageElement>('#image')!;
    const ticker = document.querySelector('#ticker')!;
    setImageFacts(image);
    const identity: ReplicaSourceDocumentIdentity = {
      sessionId: 'image-pass-session',
      pageEpoch: 1,
      generation: 1,
      documentId: 'image-pass-document',
      frameId: 0,
    };
    const port = new FakeImageSourcePort(
      createImageSourcePortName(identity.sessionId),
    );
    let clock = 1_000;
    const order: string[] = [];
    const shared = createPassShareLedger({ now: () => clock });
    const ledger: typeof shared = {
      get notBefore() {
        return shared.notBefore;
      },
      waitMs: (owner, ignoreShare) => shared.waitMs(owner, ignoreShare),
      typingWaitMs: (owner, typedSince) => shared.typingWaitMs(owner, typedSince),
      clock: () => shared.clock(),
      begin: (owner) => {
        order.push('pass begins');
        shared.begin(owner);
      },
      touch: (owner) => shared.touch(owner),
      note: (busyMs, owner) => {
        order.push('pass ends');
        shared.note(busyMs, owner);
      },
      release: (owner) => shared.release(owner),
    };
    const timers: Array<() => void> = [];
    let mutate: ((records: readonly MutationRecord[]) => void) | undefined;
    const session = new ImageSourceSession({
      port,
      document: document as unknown as Document,
      window: window as unknown as Window,
      resolveNode: (nodeId) => nodeId === 7 ? image : null,
      getNodeId: (candidate) => candidate === image ? 7 : undefined,
      passShare: ledger,
      // Each look at the clock is a millisecond of work.
      now: () => (clock += 1),
      yieldToMain: async () => undefined,
      createObserver: (environment) => new SourceImageObserver({
        ...environment,
        setTimer: (callback) => {
          timers.push(callback);
          return timers.length;
        },
        clearTimer: () => undefined,
        createIntersectionObserver: (callback) =>
          new ImmediateIntersectionObserver(callback),
        createResizeObserver: () => new NoopElementObserver(),
        createMutationObserver: (callback) => {
          mutate = callback;
          return { observe: () => undefined, disconnect: () => undefined };
        },
      }),
    });
    port.emitMessage({ kind: 'simul:image-source-v2:start', document: identity });
    const descriptor = lastUpsertDescriptorForNode(port.messages, 7)!;
    expect(descriptor).toBeDefined();

    ticker.firstChild!.textContent = '2';
    mutate?.([{
      type: 'characterData',
      target: ticker.firstChild,
    } as unknown as MutationRecord]);
    const before = port.messages.length;
    const post = port.postMessage.bind(port);
    port.postMessage = (message: unknown) => {
      if ((message as { requestId?: string }).requestId === 'after-change') {
        order.push('rectangle');
      }
      post(message);
    };
    port.emitMessage({
      kind: 'simul:image-source-v2:measure',
      requestId: 'after-change',
      descriptor,
    });
    // A paint and more go by: no answer while the pass has not run.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(port.messages.slice(before)).toEqual([]);

    // The pass runs when the ledger lets it: then the rectangle is given.
    for (let turn = 0; turn < 20 && timers.length > 0; turn += 1) {
      clock += 10;
      timers.shift()!();
      for (let tick = 0; tick < 10; tick += 1) await Promise.resolve();
    }
    // (The fixture's image has no painted box: the answer is that it is
    // hidden. What counts is when it comes.)
    await vi.waitFor(() => expect(port.messages.slice(before)).toMatchObject([{
      kind: 'simul:image-source-v2:metrics',
      requestId: 'after-change',
    }]));
    expect(order[0]).toBe('pass begins');
    expect(order).toContain('rectangle');
    expect(ledger.notBefore).toBeGreaterThan(Number.NEGATIVE_INFINITY);
    session.dispose();
  });

  it('refreshes only the requested image before validating its descriptor', () => {
    const { document, window } = parseHTML(
      '<html><body>' +
      '<img id="target"><img id="peer">' +
      '</body></html>',
    );
    const target = document.querySelector<HTMLImageElement>('#target')!;
    const peer = document.querySelector<HTMLImageElement>('#peer')!;
    setImageFacts(target);
    setImageFacts(peer);
    const identity: ReplicaSourceDocumentIdentity = {
      sessionId: 'targeted-image-refresh-session',
      pageEpoch: 1,
      generation: 1,
      documentId: 'targeted-image-refresh-document',
      frameId: 0,
    };
    const port = new FakeImageSourcePort(
      createImageSourcePortName(identity.sessionId),
    );
    let globalRefreshes = 0;
    const session = new ImageSourceSession({
      port,
      document: document as unknown as Document,
      window: window as unknown as Window,
      resolveNode: (nodeId) => nodeId === 7 ? target : nodeId === 9 ? peer : null,
      getNodeId: (image) => image === target ? 7 : image === peer ? 9 : undefined,
      createObserver: (environment) => {
        const beforeRefreshAll = environment.beforeRefreshAll;
        return new SourceImageObserver({
          ...environment,
          beforeRefreshAll: () => {
            globalRefreshes += 1;
            beforeRefreshAll?.();
          },
          createIntersectionObserver: (callback) =>
            new ImmediateIntersectionObserver(callback),
          createResizeObserver: () => new NoopElementObserver(),
          createMutationObserver: () => new NoopMutationObserver(),
        });
      },
    });

    port.emitMessage({
      kind: 'simul:image-source-v2:start',
      document: identity,
    });
    const initialTarget = lastUpsertDescriptorForNode(port.messages, 7)!;
    const initialPeer = lastUpsertDescriptorForNode(port.messages, 9)!;
    expect(initialTarget).toBeDefined();
    expect(initialPeer).toBeDefined();
    const refreshesAfterStart = globalRefreshes;
    const messagesBeforeRequest = port.messages.length;

    target.setAttribute('alt', 'Second label');
    port.emitMessage({
      kind: 'simul:image-source-v2:measure',
      requestId: 'targeted-stale-measure',
      descriptor: initialTarget,
    });

    expect(globalRefreshes).toBe(refreshesAfterStart);
    expect(port.messages.at(-1)).toMatchObject({
      kind: 'simul:image-source-v2:metrics',
      requestId: 'targeted-stale-measure',
      status: 'stale',
    });
    expect(lastUpsertDescriptorForNode(
      port.messages.slice(messagesBeforeRequest),
      7,
    )?.contentRevision).toBeGreaterThan(initialTarget.contentRevision);
    expect(lastUpsertDescriptorForNode(
      port.messages.slice(messagesBeforeRequest),
      9,
    )).toBeUndefined();
    expect(lastUpsertDescriptorForNode(port.messages, 9)).toEqual(initialPeer);
    session.dispose();
  });

  it('keeps credential ancestry sticky across image Port reconnects', () => {
    const { document, window } = parseHTML(
      '<html><body><div id="secret" autocomplete="one-time-code">' +
      '<img id="image"></div></body></html>',
    );
    const image = document.querySelector<HTMLImageElement>('#image')!;
    const secret = document.querySelector('#secret')!;
    setImageFacts(image);
    const identity: ReplicaSourceDocumentIdentity = {
      sessionId: 'sticky-image-session',
      pageEpoch: 1,
      generation: 1,
      documentId: 'sticky-image-document',
      frameId: 0,
    };
    const startSession = (): {
      readonly port: FakeImageSourcePort;
      readonly session: ImageSourceSession;
    } => {
      const port = new FakeImageSourcePort(
        createImageSourcePortName(identity.sessionId),
      );
      const session = new ImageSourceSession({
        port,
        document: document as unknown as Document,
        window: window as unknown as Window,
        resolveNode: () => image,
        getNodeId: () => 7,
        createObserver: (environment) => new SourceImageObserver({
          ...environment,
          createIntersectionObserver: () => new NoopElementObserver(),
          createResizeObserver: () => new NoopElementObserver(),
          createMutationObserver: () => new NoopMutationObserver(),
        }),
      });
      port.emitMessage({
        kind: 'simul:image-source-v2:start',
        document: identity,
      });
      return { port, session };
    };

    const first = startSession();
    expect(first.port.messages.at(-1)).toMatchObject({
      summary: { candidateImages: 1, observedImages: 0 },
    });
    first.session.dispose();

    secret.removeAttribute('autocomplete');
    const second = startSession();
    expect(second.port.messages.at(-1)).toMatchObject({
      summary: { candidateImages: 1, observedImages: 0 },
    });
    second.session.dispose();
  });

  it('does not touch image labels or pixels when computed security is unreadable', () => {
    const { document, window } = parseHTML(
      '<html><body><img id="image" alt="must stay unread"></body></html>',
    );
    const image = document.querySelector<HTMLImageElement>('#image')!;
    setImageFacts(image);
    let altReads = 0;
    let pixelReads = 0;
    const getAttribute = image.getAttribute.bind(image);
    Object.defineProperty(image, 'getAttribute', {
      configurable: true,
      value: (name: string) => {
        if (name.toLowerCase() === 'alt' || name.toLowerCase() === 'aria-label') {
          altReads += 1;
        }
        return getAttribute(name);
      },
    });
    Object.defineProperty(image, 'getBoundingClientRect', {
      configurable: true,
      value: () => {
        pixelReads += 1;
        return rect(0, 0, 100, 40);
      },
    });
    Object.defineProperty(window, 'getComputedStyle', {
      configurable: true,
      value: () => {
        throw new Error('computed security unavailable');
      },
    });
    const targetIdentity: ReplicaSourceDocumentIdentity = {
      sessionId: 'unreadable-image-security-session',
      pageEpoch: 1,
      generation: 1,
      documentId: 'unreadable-image-security-document',
      frameId: 0,
    };
    const port = new FakeImageSourcePort(
      createImageSourcePortName(targetIdentity.sessionId),
    );
    const session = new ImageSourceSession({
      port,
      document: document as unknown as Document,
      window: window as unknown as Window,
      resolveNode: () => image,
      getNodeId: () => 7,
      createObserver: (environment) => new SourceImageObserver({
        ...environment,
        createIntersectionObserver: (callback) =>
          new ImmediateIntersectionObserver(callback),
        createResizeObserver: () => new NoopElementObserver(),
        createMutationObserver: () => new NoopMutationObserver(),
      }),
    });

    port.emitMessage({
      kind: 'simul:image-source-v2:start',
      document: targetIdentity,
      policyFingerprint: 'read-v1-111111',
      controlImages: true,
      accessibilityTextEnabled: true,
    });
    Reflect.deleteProperty(window, 'getComputedStyle');

    expect(port.messages.at(-1)).toMatchObject({
      kind: 'simul:image-source-v2:ready',
      summary: { candidateImages: 1, observedImages: 0 },
    });
    expect(altReads).toBe(0);
    expect(pixelReads).toBe(0);
    session.dispose();
  });

  it('skips an invalid closest lang and uses the nearest valid ancestor', () => {
    const { document } = parseHTML(
      '<html lang="ja"><body><section lang="not-a-language"><img></section></body></html>',
    );
    expect(nearestValidElementLanguage(document.querySelector('img')!)).toBe('ja');
  });

  it('rejects decorative and aria-hidden image accessibility evidence', () => {
    const { document } = parseHTML(
      '<html><body>' +
      '<img id="none" role="none" alt="Hidden label">' +
      '<img id="presentation" role="presentation" aria-label="Hidden label">' +
      '<img id="hidden" aria-hidden="true" alt="Hidden label">' +
      '<div aria-hidden="true"><img id="ancestor-hidden" alt="Hidden label"></div>' +
      '</body></html>',
    );
    expect(readDirectImageAccessibilityText(
      document.querySelector<HTMLImageElement>('#none')!,
    )).toBeUndefined();
    expect(readDirectImageAccessibilityText(
      document.querySelector<HTMLImageElement>('#presentation')!,
    )).toBeUndefined();
    expect(readDirectImageAccessibilityText(
      document.querySelector<HTMLImageElement>('#hidden')!,
    )).toBeUndefined();
    expect(readDirectImageAccessibilityText(
      document.querySelector<HTMLImageElement>('#ancestor-hidden')!,
    )).toBeUndefined();
  });

  it('rejects URL/file-only labels at both normalization and DOM read boundaries', () => {
    const rejected = [
      '/assets/logo.svg?rev=1',
      './assets/logo.svg',
      'assets/logo.svg?rev=1',
      'www.example.com/logo.png',
      'file:///tmp/a.png',
      '//host.example/a.jpg',
      'chrome-extension://extension-id/a.webp',
      'logo.gif#current',
    ];
    for (const value of rejected) {
      expect(normalizeAccessibilityImageText(value)).toBeUndefined();
    }
    expect(normalizeAccessibilityImageText('Open / close menu'))
      .toBe('Open / close menu');
    expect(normalizeAccessibilityImageText('Visit www.example.com for news'))
      .toBe('Visit www.example.com for news');

    const { document } = parseHTML(
      '<html><body><img alt="assets/logo.svg?rev=1"></body></html>',
    );
    expect(readDirectImageAccessibilityText(
      document.querySelector<HTMLImageElement>('img')!,
    )).toBeUndefined();
  });

  it('treats images in aria-controls targets as control images', () => {
    const { document } = parseHTML(
      '<html><body><button aria-controls="panel">Open</button>' +
      '<div id="panel" role="dialog"><img id="image" alt="Details"></div>' +
      '</body></html>',
    );
    const image = document.querySelector<HTMLImageElement>('#image')!;
    expect(hasSourceAriaControlledRegionAncestor(image)).toBe(true);
    document.querySelector('button')!.removeAttribute('aria-controls');
    expect(hasSourceAriaControlledRegionAncestor(image)).toBe(false);
  });

  it('uses bounded shared aria-controls rules for duplicate, cyclic, and cross-root targets', () => {
    const { document } = parseHTML(
      '<html><body>' +
      '<button aria-controls="duplicate">Duplicate</button>' +
      '<div id="duplicate"><img id="first"></div>' +
      '<div id="duplicate"><img id="second"></div>' +
      '<div id="cycle-a" aria-controls="cycle-b">' +
      '<div id="cycle-b" aria-controls="cycle-a"><img id="cycle"></div>' +
      '</div><button id="shadow-trigger" aria-controls="shadow-panel">Shadow</button>' +
      '<div id="host"></div><img id="unrelated"></body></html>',
    );
    const host = document.querySelector('#host')!;
    const shadow = host.attachShadow({ mode: 'open' });
    // linkedom does not currently expose ShadowRoot.mode, while browsers do.
    Object.defineProperty(shadow, 'mode', { value: 'open' });
    shadow.innerHTML = '<div id="shadow-panel"><img id="shadow-image"></div>';
    const policy = createSourceControlledContentPolicy(
      document as unknown as Document,
      document.defaultView as unknown as Window,
    );

    expect(hasSourceAriaControlledRegionAncestor(
      document.querySelector<HTMLImageElement>('#first')!,
      policy,
    )).toBe(true);
    expect(hasSourceAriaControlledRegionAncestor(
      document.querySelector<HTMLImageElement>('#second')!,
      policy,
    )).toBe(true);
    expect(hasSourceAriaControlledRegionAncestor(
      document.querySelector<HTMLImageElement>('#cycle')!,
      policy,
    )).toBe(true);
    expect(hasSourceAriaControlledRegionAncestor(
      shadow.querySelector<HTMLImageElement>('#shadow-image')!,
      policy,
    )).toBe(true);
    expect(hasSourceAriaControlledRegionAncestor(
      document.querySelector<HTMLImageElement>('#unrelated')!,
      policy,
    )).toBe(false);

    const overflow = createSourceControlledContentPolicy(
      document as unknown as Document,
      document.defaultView as unknown as Window,
      1,
    );
    expect(overflow.overflow).toBe(true);
    expect(hasSourceAriaControlledRegionAncestor(
      document.querySelector<HTMLImageElement>('#unrelated')!,
      overflow,
    )).toBe(true);
  });

  it('refreshes tab image admission before A to B to A mutation reads', () => {
    const { document, window } = parseHTML(
      '<html><body>' +
      '<div id="tab-a" role="tab" aria-selected="true" aria-expanded="true" ' +
      'aria-controls="panel-a">A</div>' +
      '<div id="tab-b" role="tab" aria-selected="false" aria-expanded="false" ' +
      'aria-controls="panel-b">B</div>' +
      '<section id="panel-a" role="tabpanel"><img id="image-a" alt="A image"></section>' +
      '<section id="panel-b" role="tabpanel" hidden><img id="image-b" alt="B image"></section>' +
      '<section id="carousel"><img id="carousel-image" alt="Carousel"></section>' +
      '</body></html>',
    );
    const tabA = document.querySelector('#tab-a')!;
    const tabB = document.querySelector('#tab-b')!;
    const panelA = document.querySelector('#panel-a')!;
    const panelB = document.querySelector('#panel-b')!;
    const carousel = document.querySelector('#carousel')!;
    const imageA = document.querySelector<HTMLImageElement>('#image-a')!;
    const imageB = document.querySelector<HTMLImageElement>('#image-b')!;
    const carouselImage = document.querySelector<HTMLImageElement>(
      '#carousel-image',
    )!;
    for (const image of [imageA, imageB, carouselImage]) setImageFacts(image);
    for (const element of [
      document.documentElement,
      document.body,
      tabA,
      tabB,
      panelA,
      panelB,
    ]) setPaintFacts(element);
    Object.defineProperties(window, {
      innerWidth: { configurable: true, value: 800 },
      innerHeight: { configurable: true, value: 600 },
      scrollX: { configurable: true, value: 0 },
      scrollY: { configurable: true, value: 0 },
      devicePixelRatio: { configurable: true, value: 1 },
    });
    let controlledStyleReads = 0;
    Object.defineProperty(window, 'getComputedStyle', {
      configurable: true,
      value: (element: Element) => {
        if ([tabA, tabB, panelA, panelB].includes(element)) {
          controlledStyleReads += 1;
        }
        const hidden = element.hasAttribute('hidden');
        return {
          ...baseStyle,
          display: hidden ? 'none' : 'block',
          getPropertyValue: (name: string) => {
            if (name === 'content-visibility') return 'visible';
            if (name === 'clip' || name === 'clip-path') return 'none';
            if (name === 'overflow-x' || name === 'overflow-y') return 'visible';
            return '';
          },
        } as unknown as CSSStyleDeclaration;
      },
    });
    const readsA = observeImageContentReads(imageA);
    const readsB = observeImageContentReads(imageB);
    const identity: ReplicaSourceDocumentIdentity = {
      sessionId: 'controlled-image-transition-session',
      pageEpoch: 1,
      generation: 1,
      documentId: 'controlled-image-transition-document',
      frameId: 0,
    };
    const port = new FakeImageSourcePort(
      createImageSourcePortName(identity.sessionId),
    );
    const mutation = new NoopMutationObserver();
    const nodeIds = new Map<HTMLImageElement, number>([
      [imageA, 7],
      [imageB, 9],
      [carouselImage, 11],
    ]);
    const session = new ImageSourceSession({
      port,
      document: document as unknown as Document,
      window: window as unknown as Window,
      resolveNode: (nodeId) =>
        [...nodeIds].find(([, id]) => id === nodeId)?.[0] ?? null,
      getNodeId: (image) => nodeIds.get(image),
      createObserver: (environment) => new SourceImageObserver({
        ...environment,
        createIntersectionObserver: (callback) =>
          new ImmediateIntersectionObserver(callback),
        createResizeObserver: () => new NoopElementObserver(),
        createMutationObserver: (callback) => {
          mutation.callback = callback;
          return mutation;
        },
      }),
    });

    port.emitMessage({
      kind: 'simul:image-source-v2:start',
      document: identity,
      policyFingerprint: 'read-v1-101000',
      controlImages: false,
      accessibilityTextEnabled: true,
    });
    const initialDescriptorA = lastUpsertDescriptorForNode(port.messages, 7)!;
    expect(initialDescriptorA).toBeDefined();
    expect(lastUpsertDescriptorForNode(port.messages, 9)).toBeUndefined();
    expect(lastUpsertDescriptorForNode(port.messages, 11)).toBeDefined();

    readsA.reset();
    readsB.reset();
    const beforeAtoB = port.messages.length;
    setTabSelection(tabA, panelA, false);
    setTabSelection(tabB, panelB, true);
    mutation.trigger([
      mutationAttributeRecord(tabA, 'aria-selected'),
      mutationAttributeRecord(tabA, 'aria-expanded'),
      mutationAttributeRecord(tabB, 'aria-selected'),
      mutationAttributeRecord(tabB, 'aria-expanded'),
      mutationAttributeRecord(panelA, 'hidden'),
      mutationAttributeRecord(panelB, 'hidden'),
    ]);

    expect(readsA.snapshot()).toEqual({ label: 0, geometry: 0 });
    expect(readsB.snapshot().label).toBeGreaterThan(0);
    expect(readsB.snapshot().geometry).toBeGreaterThan(0);
    expect(port.messages.slice(beforeAtoB)).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'simul:image-source-v2:change',
        change: expect.objectContaining({ kind: 'remove', nodeId: 7 }),
      }),
      expect.objectContaining({
        kind: 'simul:image-source-v2:change',
        change: expect.objectContaining({
          kind: 'upsert',
          descriptor: expect.objectContaining({ nodeId: 9 }),
        }),
      }),
    ]));

    readsA.reset();
    port.emitMessage({
      kind: 'simul:image-source-v2:accessibility-text',
      requestId: 'inactive-a',
      descriptor: initialDescriptorA,
      policyFingerprint: 'read-v1-101000',
      controlImages: false,
    });
    expect(port.messages.at(-1)).toMatchObject({
      requestId: 'inactive-a',
      status: 'stale',
    });
    expect(readsA.snapshot()).toEqual({ label: 0, geometry: 0 });

    const controlledReadsBeforeCarouselChurn = controlledStyleReads;
    carousel.classList.add('moving');
    mutation.trigger([mutationAttributeRecord(carousel, 'class')]);
    // The carousel already contains an image, but its class remains arbitrary
    // CSS selector surface for remote controlled panels. One global,
    // content-free proof is required even when no descriptor ultimately
    // changes.
    expect(controlledStyleReads).toBeGreaterThan(
      controlledReadsBeforeCarouselChurn,
    );

    readsA.reset();
    readsB.reset();
    const beforeBtoA = port.messages.length;
    setTabSelection(tabA, panelA, true);
    setTabSelection(tabB, panelB, false);
    mutation.trigger([
      mutationAttributeRecord(tabA, 'aria-selected'),
      mutationAttributeRecord(tabA, 'aria-expanded'),
      mutationAttributeRecord(tabB, 'aria-selected'),
      mutationAttributeRecord(tabB, 'aria-expanded'),
      mutationAttributeRecord(panelA, 'hidden'),
      mutationAttributeRecord(panelB, 'hidden'),
    ]);

    expect(readsB.snapshot()).toEqual({ label: 0, geometry: 0 });
    expect(readsA.snapshot().label).toBeGreaterThan(0);
    expect(readsA.snapshot().geometry).toBeGreaterThan(0);
    expect(port.messages.slice(beforeBtoA)).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'simul:image-source-v2:change',
        change: expect.objectContaining({ kind: 'remove', nodeId: 9 }),
      }),
      expect.objectContaining({
        kind: 'simul:image-source-v2:change',
        change: expect.objectContaining({
          kind: 'upsert',
          descriptor: expect.objectContaining({ nodeId: 7 }),
        }),
      }),
    ]));
    session.dispose();
  });

  it('coalesces relationship-selector reproof when control images are enabled', () => {
    const { document, window } = parseHTML(
      '<html><body><div id="controller" aria-controls="panel"></div>' +
      '<section id="panel"><img id="image" alt="Public control image"></section>' +
      '</body></html>',
    );
    const controller = document.querySelector('#controller')!;
    const panel = document.querySelector('#panel')!;
    const image = document.querySelector<HTMLImageElement>('#image')!;
    setImageFacts(image);
    const reads = observeImageContentReads(image);
    const identity: ReplicaSourceDocumentIdentity = {
      sessionId: 'enabled-control-image-mutation-session',
      pageEpoch: 1,
      generation: 1,
      documentId: 'enabled-control-image-mutation-document',
      frameId: 0,
    };
    const port = new FakeImageSourcePort(
      createImageSourcePortName(identity.sessionId),
    );
    const mutation = new NoopMutationObserver();
    const session = new ImageSourceSession({
      port,
      document: document as unknown as Document,
      window: window as unknown as Window,
      resolveNode: (nodeId) => nodeId === 7 ? image : null,
      getNodeId: (candidate) => candidate === image ? 7 : undefined,
      createObserver: (environment) => new SourceImageObserver({
        ...environment,
        createIntersectionObserver: (callback) =>
          new ImmediateIntersectionObserver(callback),
        createResizeObserver: () => new NoopElementObserver(),
        createMutationObserver: (callback) => {
          mutation.callback = callback;
          return mutation;
        },
      }),
    });
    port.emitMessage({
      kind: 'simul:image-source-v2:start',
      document: identity,
      policyFingerprint: 'read-v1-111000',
      controlImages: true,
      accessibilityTextEnabled: true,
    });
    expect(lastUpsertDescriptorForNode(port.messages, 7)).toBeDefined();

    reads.reset();
    const messagesBeforeMutation = port.messages.length;
    controller.setAttribute('aria-controls', 'renamed-panel');
    panel.setAttribute('id', 'renamed-panel');
    mutation.trigger([
      mutationAttributeRecord(controller, 'aria-controls'),
      mutationAttributeRecord(panel, 'id'),
    ]);

    expect(reads.snapshot().label).toBeGreaterThan(0);
    expect(reads.snapshot().geometry).toBeGreaterThan(0);
    expect(port.messages).toHaveLength(messagesBeforeMutation);
    session.dispose();
  });

  it('reads direct navigation-image alt text without pixels under the bound policy', () => {
    const { document } = parseHTML(
      '<html lang="ja"><body><a href="/oshirase/"><img id="image" ' +
      'src="/pc/images/gnav-news2.gif" width="136" height="70" ' +
      'alt="お知らせ"></a></body></html>',
    );
    const image = document.querySelector<HTMLImageElement>('#image')!;
    setImageFacts(image);
    const identity: ReplicaSourceDocumentIdentity = {
      sessionId: 'image-accessibility-session',
      pageEpoch: 1,
      generation: 1,
      documentId: 'image-accessibility-document',
      frameId: 0,
    };
    const createSession = (
      targetPort: FakeImageSourcePort,
      targetIdentity: ReplicaSourceDocumentIdentity,
    ) => new ImageSourceSession({
      port: targetPort,
      document: document as unknown as Document,
      window: {
        innerWidth: 800,
        innerHeight: 600,
        scrollX: 0,
        scrollY: 0,
        devicePixelRatio: 1,
        getComputedStyle: () => baseStyle,
      } as unknown as Window,
      resolveNode: (nodeId) => nodeId === 7 ? image : null,
      getNodeId: () => 7,
      createObserver: (environment) => new SourceImageObserver({
        ...environment,
        documentIdentity: targetIdentity,
        createIntersectionObserver: (callback) =>
          new ImmediateIntersectionObserver(callback),
        createResizeObserver: () => new NoopElementObserver(),
        createMutationObserver: () => new NoopMutationObserver(),
      }),
    });
    const blockedIdentity = {
      ...identity,
      sessionId: 'control-image-blocked-session',
      documentId: 'control-image-blocked-document',
    };
    const blockedPort = new FakeImageSourcePort(
      createImageSourcePortName(blockedIdentity.sessionId),
    );
    const blockedSession = createSession(blockedPort, blockedIdentity);
    blockedPort.emitMessage({
      kind: 'simul:image-source-v2:start',
      document: blockedIdentity,
      policyFingerprint: 'read-v1-100000',
      controlImages: false,
      accessibilityTextEnabled: true,
    });
    expect(blockedPort.messages.at(-1)).toMatchObject({
      kind: 'simul:image-source-v2:ready',
      summary: { candidateImages: 1, observedImages: 0 },
    });
    blockedSession.dispose();
    const port = new FakeImageSourcePort(
      createImageSourcePortName(identity.sessionId),
    );
    const session = createSession(port, identity);
    port.emitMessage({
      kind: 'simul:image-source-v2:start',
      document: identity,
      policyFingerprint: 'read-v1-111000',
      controlImages: true,
      accessibilityTextEnabled: true,
    });
    const sourceDescriptor = lastUpsertDescriptor(port.messages)!;
    port.emitMessage({
      kind: 'simul:image-source-v2:accessibility-text',
      requestId: 'alt-ready',
      descriptor: sourceDescriptor,
      policyFingerprint: 'read-v1-111000',
      controlImages: true,
    });
    expect(port.messages.at(-1)).toMatchObject({
      kind: 'simul:image-source-v2:accessibility-text',
      requestId: 'alt-ready',
      status: 'ready',
      evidence: {
        text: 'お知らせ',
        source: 'alt',
        nearestElementLanguage: 'ja',
      },
    });
    port.emitMessage({
      kind: 'simul:image-source-v2:accessibility-text',
      requestId: 'alt-forged-policy',
      descriptor: sourceDescriptor,
      policyFingerprint: 'read-v1-011000',
      controlImages: true,
    });
    expect(port.messages.at(-1)).toMatchObject({
      requestId: 'alt-forged-policy',
      status: 'blocked',
    });
    session.dispose();
  });

  it('answers a pixels request for an off-screen image with its file facts', async () => {
    const { document } = parseHTML(
      '<html lang="ja"><body>' +
      '<img id="image" src="https://cdn.example.test/kv.png" alt="Banner">' +
      '</body></html>',
    );
    const image = document.querySelector<HTMLImageElement>('#image')!;
    Object.defineProperties(image, {
      complete: { configurable: true, value: true },
      naturalWidth: { configurable: true, value: 400 },
      naturalHeight: { configurable: true, value: 200 },
      offsetWidth: { configurable: true, value: 200 },
      offsetHeight: { configurable: true, value: 100 },
      currentSrc: { configurable: true, value: 'https://cdn.example.test/kv.png' },
      // Far below the 800x600 viewport: a screenshot cannot see it.
      getBoundingClientRect: {
        configurable: true,
        value: () => rect(0, 5_000, 200, 100),
      },
    });
    const hidden = new Set<Element>();
    const style = (element: Element) => ({
      ...baseStyle,
      display: hidden.has(element) ? 'none' : 'block',
      getPropertyValue: (name: string) => {
        if (name === 'object-fit') return 'fill';
        if (name === 'object-position') return '50% 50%';
        if (name.startsWith('border-') || name.startsWith('padding-')) return '0px';
        return '';
      },
    }) as unknown as CSSStyleDeclaration;
    const identity: ReplicaSourceDocumentIdentity = {
      sessionId: 'image-file-session',
      pageEpoch: 1,
      generation: 1,
      documentId: 'image-file-document',
      frameId: 0,
    };
    const port = new FakeImageSourcePort(
      createImageSourcePortName(identity.sessionId),
    );
    let encoded: string | undefined = 'data:image/png;base64,AAAA';
    const encodeImageRegion = vi.fn(async () => encoded);
    const session = new ImageSourceSession({
      port,
      document: document as unknown as Document,
      window: {
        innerWidth: 800,
        innerHeight: 600,
        scrollX: 0,
        scrollY: 0,
        devicePixelRatio: 1,
        getComputedStyle: style,
      } as unknown as Window,
      resolveNode: (nodeId) => nodeId === 7 ? image : null,
      getNodeId: () => 7,
      encodeImageRegion,
      createObserver: (environment) => new SourceImageObserver({
        ...environment,
        createIntersectionObserver: (callback) =>
          new ImmediateIntersectionObserver(callback),
        createResizeObserver: () => new NoopElementObserver(),
        createMutationObserver: () => new NoopMutationObserver(),
      }),
    });
    port.emitMessage({
      kind: 'simul:image-source-v2:start',
      document: identity,
      policyFingerprint: 'read-v1-100000',
      controlImages: false,
      accessibilityTextEnabled: true,
    });
    const descriptor = lastUpsertDescriptorForNode(port.messages, 7)!;
    expect(descriptor).toBeDefined();

    port.emitMessage({
      kind: 'simul:image-source-v2:measure',
      requestId: 'off-screen-measure',
      descriptor,
    });
    expect(port.messages.at(-1)).toMatchObject({
      requestId: 'off-screen-measure',
      status: 'hidden',
    });

    port.emitMessage({
      kind: 'simul:image-source-v2:pixels',
      requestId: 'facts-only',
      descriptor,
      includePixels: false,
    });
    await vi.waitFor(() => expect(port.messages.at(-1)).toMatchObject({
      requestId: 'facts-only',
    }));
    expect(port.messages.at(-1)).toEqual({
      kind: 'simul:image-source-v2:pixels',
      requestId: 'facts-only',
      descriptor,
      status: 'ready',
      file: {
        document: descriptor.document,
        nodeId: 7,
        contentRevision: descriptor.contentRevision,
        observationRevision: descriptor.observationRevision,
        layout: {
          boxWidth: 200, boxHeight: 100,
          insetLeft: 0, insetTop: 0, insetRight: 0, insetBottom: 0,
          objectFit: 'fill', objectPosition: '50% 50%',
        },
        naturalWidth: 400,
        naturalHeight: 200,
        url: 'https://cdn.example.test/kv.png',
        nearestElementLanguage: 'ja',
      },
    });
    expect(encodeImageRegion).not.toHaveBeenCalled();

    port.emitMessage({
      kind: 'simul:image-source-v2:pixels',
      requestId: 'with-pixels',
      descriptor,
      includePixels: true,
    });
    await vi.waitFor(() => expect(port.messages.at(-1)).toMatchObject({
      requestId: 'with-pixels',
      status: 'ready',
      file: { pixels: { dataUrl: 'data:image/png;base64,AAAA', width: 400, height: 200 } },
    }));
    expect(encodeImageRegion).toHaveBeenCalledWith(image, {
      sourceX: 0, sourceY: 0, sourceWidth: 400, sourceHeight: 200,
      width: 400, height: 200,
    });

    // A cross-origin image the page may not read keeps its URL and placement.
    encoded = undefined;
    port.emitMessage({
      kind: 'simul:image-source-v2:pixels',
      requestId: 'tainted',
      descriptor,
      includePixels: true,
    });
    await vi.waitFor(() => expect(port.messages.at(-1)).toMatchObject({
      requestId: 'tainted',
      status: 'ready',
    }));
    expect((port.messages.at(-1) as { file: object }).file).not.toHaveProperty('pixels');

    // An image its own style hides is not read from its file either.
    hidden.add(image);
    port.emitMessage({
      kind: 'simul:image-source-v2:pixels',
      requestId: 'style-hidden',
      descriptor,
      includePixels: true,
    });
    await vi.waitFor(() => expect(port.messages.at(-1)).toMatchObject({
      requestId: 'style-hidden',
    }));
    expect(port.messages.at(-1)).toMatchObject({ status: 'blocked' });
    expect(JSON.stringify(port.messages.at(-1))).not.toContain('kv.png');

    port.emitMessage({
      kind: 'simul:image-source-v2:pixels',
      requestId: 'stale',
      descriptor: { ...descriptor, contentRevision: descriptor.contentRevision + 1 },
      includePixels: false,
    });
    expect(port.messages.at(-1)).toMatchObject({
      requestId: 'stale',
      status: 'stale',
    });

    // A lazy image the tab has not fetched keeps its layout and URL only. Its
    // 0x0 natural size is a new observation, so ask with the new descriptor.
    hidden.delete(image);
    Object.defineProperties(image, {
      complete: { configurable: true, value: false },
      naturalWidth: { configurable: true, value: 0 },
      naturalHeight: { configurable: true, value: 0 },
    });
    encoded = 'data:image/png;base64,AAAA';
    port.emitMessage({
      kind: 'simul:image-source-v2:measure',
      requestId: 'refresh-lazy',
      descriptor,
    });
    const lazyDescriptor = lastUpsertDescriptorForNode(port.messages, 7)!;
    expect(lazyDescriptor.intrinsicWidth).toBe(0);
    port.emitMessage({
      kind: 'simul:image-source-v2:pixels',
      requestId: 'lazy',
      descriptor: lazyDescriptor,
      includePixels: true,
    });
    await vi.waitFor(() => expect(port.messages.at(-1)).toMatchObject({
      requestId: 'lazy',
      status: 'ready',
      file: { url: 'https://cdn.example.test/kv.png' },
    }));
    const lazyFile = (port.messages.at(-1) as { file: object }).file;
    expect(lazyFile).not.toHaveProperty('pixels');
    expect(lazyFile).not.toHaveProperty('naturalWidth');
    session.dispose();
  });

  it('reads an image\'s label though a secret field lies over it, which the mirror sends anyway (D232)', () => {
    const { document } = parseHTML(
      '<html><body><img id="image" alt="Public label">' +
      '<input id="overlap" autocomplete="one-time-code"></body></html>',
    );
    const image = document.querySelector<HTMLImageElement>('#image')!;
    const overlap = document.querySelector<HTMLInputElement>('#overlap')!;
    setImageFacts(image);
    Object.defineProperty(overlap, 'getBoundingClientRect', {
      configurable: true,
      value: () => rect(20, 20, 80, 30),
    });
    const identity: ReplicaSourceDocumentIdentity = {
      sessionId: 'overlap-accessibility-session',
      pageEpoch: 1,
      generation: 1,
      documentId: 'overlap-accessibility-document',
      frameId: 0,
    };
    const port = new FakeImageSourcePort(
      createImageSourcePortName(identity.sessionId),
    );
    const session = new ImageSourceSession({
      port,
      document: document as unknown as Document,
      window: {
        innerWidth: 800,
        innerHeight: 600,
        scrollX: 0,
        scrollY: 0,
        devicePixelRatio: 1,
        getComputedStyle: () => baseStyle,
      } as unknown as Window,
      resolveNode: (nodeId) => nodeId === 7 ? image : null,
      getNodeId: () => 7,
      createObserver: (environment) => new SourceImageObserver({
        ...environment,
        createIntersectionObserver: (callback) =>
          new ImmediateIntersectionObserver(callback),
        createResizeObserver: () => new NoopElementObserver(),
        createMutationObserver: () => new NoopMutationObserver(),
      }),
    });
    port.emitMessage({
      kind: 'simul:image-source-v2:start',
      document: identity,
      policyFingerprint: 'read-v1-111000',
      controlImages: true,
      accessibilityTextEnabled: true,
    });
    const sourceDescriptor = lastUpsertDescriptor(port.messages)!;
    port.emitMessage({
      kind: 'simul:image-source-v2:accessibility-text',
      requestId: 'overlapped-alt',
      descriptor: sourceDescriptor,
      policyFingerprint: 'read-v1-111000',
      controlImages: true,
    });
    expect(port.messages.at(-1)).toMatchObject({
      kind: 'simul:image-source-v2:accessibility-text',
      requestId: 'overlapped-alt',
      status: 'ready',
      evidence: { text: 'Public label', source: 'alt' },
    });
    session.dispose();
  });

  it('gates non-activation control accessibility and pixels together', () => {
    const { document } = parseHTML(
      '<html><body><div role="textbox"><img id="image" alt="Open"></div></body></html>',
    );
    const image = document.querySelector<HTMLImageElement>('#image')!;
    setImageFacts(image);
    installHitTest(document as unknown as Document, image);
    const identity: ReplicaSourceDocumentIdentity = {
      sessionId: 'control-image-session',
      pageEpoch: 1,
      generation: 1,
      documentId: 'control-image-document',
      frameId: 0,
    };
    const createSession = (
      targetPort: FakeImageSourcePort,
      targetIdentity: ReplicaSourceDocumentIdentity,
    ) => new ImageSourceSession({
      port: targetPort,
      document: document as unknown as Document,
      window: {
        innerWidth: 800,
        innerHeight: 600,
        scrollX: 0,
        scrollY: 0,
        devicePixelRatio: 1,
        getComputedStyle: () => baseStyle,
      } as unknown as Window,
      resolveNode: (nodeId) => nodeId === 7 ? image : null,
      getNodeId: () => 7,
      createObserver: (environment) => new SourceImageObserver({
        ...environment,
        documentIdentity: targetIdentity,
        createIntersectionObserver: (callback) =>
          new ImmediateIntersectionObserver(callback),
        createResizeObserver: () => new NoopElementObserver(),
        createMutationObserver: () => new NoopMutationObserver(),
      }),
    });
    const blockedIdentity = {
      ...identity,
      sessionId: 'control-image-disabled-session',
      documentId: 'control-image-disabled-document',
    };
    const blockedPort = new FakeImageSourcePort(
      createImageSourcePortName(blockedIdentity.sessionId),
    );
    const blockedSession = createSession(blockedPort, blockedIdentity);
    blockedPort.emitMessage({
      kind: 'simul:image-source-v2:start',
      document: blockedIdentity,
      policyFingerprint: 'read-v1-100000',
      controlImages: false,
      accessibilityTextEnabled: true,
    });
    expect(blockedPort.messages.at(-1)).toMatchObject({
      kind: 'simul:image-source-v2:ready',
      summary: { candidateImages: 1, observedImages: 0 },
    });
    blockedSession.dispose();
    const port = new FakeImageSourcePort(
      createImageSourcePortName(identity.sessionId),
    );
    const session = createSession(port, identity);

    port.emitMessage({
      kind: 'simul:image-source-v2:start',
      document: identity,
      policyFingerprint: 'read-v1-110000',
      controlImages: true,
      accessibilityTextEnabled: true,
    });
    const sourceDescriptor = lastUpsertDescriptor(port.messages)!;
    port.emitMessage({
      kind: 'simul:image-source-v2:measure',
      requestId: 'measure-control-image',
      descriptor: sourceDescriptor,
    });

    expect(port.messages.at(-1)).toMatchObject({
      kind: 'simul:image-source-v2:metrics',
      requestId: 'measure-control-image',
      status: 'ready',
    });
    port.emitMessage({
      kind: 'simul:image-source-v2:accessibility-text',
      requestId: 'read-control-image',
      descriptor: sourceDescriptor,
      policyFingerprint: 'read-v1-110000',
      controlImages: true,
    });
    expect(port.messages.at(-1)).toMatchObject({
      kind: 'simul:image-source-v2:accessibility-text',
      requestId: 'read-control-image',
      status: 'ready',
      evidence: { text: 'Open' },
    });
    session.dispose();
  });

  it('keeps a policy-approved navigation image measurable as control metadata changes', () => {
    const { document } = parseHTML(
      '<html><head><base href="https://page.example/root/"></head><body>' +
      '<a id="navigation" href="/news" role="button"><img id="image"></a>' +
      '</body></html>',
    );
    const image = document.querySelector<HTMLImageElement>('#image')!;
    const navigation = document.querySelector('#navigation')!;
    setImageFacts(image);
    installHitTest(document as unknown as Document, image);
    const identity: ReplicaSourceDocumentIdentity = {
      sessionId: 'public-navigation-session',
      pageEpoch: 1,
      generation: 1,
      documentId: 'public-navigation-document',
      frameId: 0,
    };
    const port = new FakeImageSourcePort(
      createImageSourcePortName(identity.sessionId),
    );
    const sourceWindow = {
      innerWidth: 800,
      innerHeight: 600,
      scrollX: 0,
      scrollY: 0,
      devicePixelRatio: 1,
      getComputedStyle: () => baseStyle,
    } as unknown as Window;
    const session = new ImageSourceSession({
      port,
      document: document as unknown as Document,
      window: sourceWindow,
      resolveNode: (nodeId) => nodeId === 7 ? image : null,
      getNodeId: (candidate) => candidate === image ? 7 : undefined,
      createObserver: (environment) => new SourceImageObserver({
        ...environment,
        createIntersectionObserver: (callback) =>
          new ImmediateIntersectionObserver(callback),
        createResizeObserver: () => new NoopElementObserver(),
        createMutationObserver: () => new NoopMutationObserver(),
      }),
    });

    port.emitMessage({
      kind: 'simul:image-source-v2:start',
      document: identity,
      policyFingerprint: 'read-v1-110000',
      controlImages: true,
      accessibilityTextEnabled: false,
    });
    const firstDescriptor = lastUpsertDescriptor(port.messages);
    expect(firstDescriptor).toBeDefined();
    port.emitMessage({
      kind: 'simul:image-source-v2:measure',
      requestId: 'measure-public',
      descriptor: firstDescriptor,
    });
    expect(port.messages.at(-1)).toMatchObject({
      kind: 'simul:image-source-v2:metrics',
      requestId: 'measure-public',
      status: 'ready',
    });

    navigation.removeAttribute('href');
    port.emitMessage({
      kind: 'simul:image-source-v2:measure',
      requestId: 'measure-without-href',
      descriptor: firstDescriptor,
    });
    expect(port.messages.at(-1)).toMatchObject({
      kind: 'simul:image-source-v2:metrics',
      requestId: 'measure-without-href',
      status: 'ready',
    });

    navigation.setAttribute('href', '/restored');
    port.emitMessage({
      kind: 'simul:image-source-v2:measure',
      requestId: 'measure-old-revision',
      descriptor: firstDescriptor,
    });
    const restoredDescriptor = lastUpsertDescriptor(port.messages);
    expect(restoredDescriptor).toEqual(firstDescriptor);
    port.emitMessage({
      kind: 'simul:image-source-v2:measure',
      requestId: 'measure-restored',
      descriptor: restoredDescriptor,
    });
    expect(port.messages.at(-1)).toMatchObject({
      kind: 'simul:image-source-v2:metrics',
      requestId: 'measure-restored',
      status: 'ready',
    });

    navigation.setAttribute('aria-expanded', 'false');
    port.emitMessage({
      kind: 'simul:image-source-v2:measure',
      requestId: 'measure-stateful',
      descriptor: restoredDescriptor,
    });
    expect(port.messages.at(-1)).toMatchObject({
      kind: 'simul:image-source-v2:metrics',
      requestId: 'measure-stateful',
      status: 'ready',
    });

    navigation.removeAttribute('aria-expanded');
    port.emitMessage({
      kind: 'simul:image-source-v2:measure',
      requestId: 'measure-stateful-old-revision',
      descriptor: restoredDescriptor,
    });
    const statelessDescriptor = lastUpsertDescriptor(port.messages);
    expect(port.messages.at(-1)).toMatchObject({
      kind: 'simul:image-source-v2:metrics',
      requestId: 'measure-stateful-old-revision',
      status: 'ready',
    });
    port.emitMessage({
      kind: 'simul:image-source-v2:measure',
      requestId: 'measure-stateless-restored',
      descriptor: statelessDescriptor,
    });
    expect(port.messages.at(-1)).toMatchObject({
      kind: 'simul:image-source-v2:metrics',
      requestId: 'measure-stateless-restored',
      status: 'ready',
    });
    session.dispose();
  });

  it('gives a rectangle for an earlier observation of the same picture under the same admission, by where the image is now (D182)', () => {
    const { document } = parseHTML('<html><body><img id="image"></body></html>');
    const image = document.querySelector<HTMLImageElement>('#image')!;
    setImageFacts(image);
    let top = 0;
    Object.defineProperty(image, 'getBoundingClientRect', {
      configurable: true,
      value: () => rect(0, top, 200, 100),
    });
    installHitTest(document as unknown as Document, image);
    const identity: ReplicaSourceDocumentIdentity = {
      sessionId: 'carried-measure-session',
      pageEpoch: 1,
      generation: 1,
      documentId: 'carried-measure-document',
      frameId: 0,
    };
    const port = new FakeImageSourcePort(
      createImageSourcePortName(identity.sessionId),
    );
    const sourceWindow = {
      innerWidth: 800,
      innerHeight: 600,
      scrollX: 0,
      scrollY: 0,
      devicePixelRatio: 1,
      getComputedStyle: () => baseStyle,
    } as unknown as Window;
    const session = new ImageSourceSession({
      port,
      document: document as unknown as Document,
      window: sourceWindow,
      resolveNode: (nodeId) => nodeId === 7 ? image : null,
      getNodeId: (candidate) => candidate === image ? 7 : undefined,
      createObserver: (environment) => new SourceImageObserver({
        ...environment,
        createIntersectionObserver: (callback) =>
          new ImmediateIntersectionObserver(callback),
        createResizeObserver: () => new NoopElementObserver(),
        createMutationObserver: () => new NoopMutationObserver(),
      }),
    });
    port.emitMessage({ kind: 'simul:image-source-v2:start', document: identity });
    const first = lastUpsertDescriptorForNode(port.messages, 7)!;
    expect(first.admissionRevision).toBeDefined();

    // The view now cuts off the image's top (as a scroll or a script
    // moves it): a new observation and capture, the same picture and
    // admission.
    top = -40;
    port.emitMessage({
      kind: 'simul:image-source-v2:measure',
      requestId: 'carried',
      descriptor: first,
    });
    const moved = lastUpsertDescriptorForNode(port.messages, 7)!;
    expect(moved.observationRevision).toBeGreaterThan(first.observationRevision);
    expect(moved.admissionRevision).toBe(first.admissionRevision);
    expect(moved.pictureRevision).toBe(first.pictureRevision);
    // The rectangle is where the image is now, and names the observation
    // asked about, which the panel's checks compare around its screenshot.
    expect(port.messages.at(-1)).toMatchObject({
      kind: 'simul:image-source-v2:metrics',
      requestId: 'carried',
      status: 'ready',
      metrics: {
        observationRevision: first.observationRevision,
        top: -40,
      },
    });
    session.dispose();
  });

  it('does not measure an image for tab pixels while the tab is pinch-zoomed (D119)', () => {
    const { document } = parseHTML(
      '<html><body><img id="image"></body></html>',
    );
    const image = document.querySelector<HTMLImageElement>('#image')!;
    setImageFacts(image);
    installHitTest(document as unknown as Document, image);
    const identity: ReplicaSourceDocumentIdentity = {
      sessionId: 'pinch-session',
      pageEpoch: 1,
      generation: 1,
      documentId: 'pinch-document',
      frameId: 0,
    };
    const port = new FakeImageSourcePort(
      createImageSourcePortName(identity.sessionId),
    );
    // Chrome keeps innerWidth and innerHeight at the layout viewport's size
    // under a pinch; only visualViewport says the view is magnified.
    const visualViewport = { scale: 1, offsetLeft: 0, offsetTop: 0 };
    const sourceWindow = {
      innerWidth: 800,
      innerHeight: 600,
      scrollX: 0,
      scrollY: 0,
      devicePixelRatio: 1,
      visualViewport,
      getComputedStyle: () => baseStyle,
    } as unknown as Window;
    const session = new ImageSourceSession({
      port,
      document: document as unknown as Document,
      window: sourceWindow,
      resolveNode: (nodeId) => nodeId === 7 ? image : null,
      getNodeId: (candidate) => candidate === image ? 7 : undefined,
      createObserver: (environment) => new SourceImageObserver({
        ...environment,
        createIntersectionObserver: (callback) =>
          new ImmediateIntersectionObserver(callback),
        createResizeObserver: () => new NoopElementObserver(),
        createMutationObserver: () => new NoopMutationObserver(),
      }),
    });
    port.emitMessage({
      kind: 'simul:image-source-v2:start',
      document: identity,
      policyFingerprint: 'read-v1-110000',
      controlImages: true,
      accessibilityTextEnabled: false,
    });
    const descriptor = lastUpsertDescriptor(port.messages);
    expect(descriptor).toBeDefined();
    const measure = (requestId: string) => {
      port.emitMessage({
        kind: 'simul:image-source-v2:measure',
        requestId,
        descriptor,
      });
      return port.messages.at(-1);
    };

    expect(measure('unmagnified')).toMatchObject({
      requestId: 'unmagnified',
      status: 'ready',
    });

    visualViewport.scale = 2;
    visualViewport.offsetTop = 200;
    expect(measure('pinched')).toEqual({
      kind: 'simul:image-source-v2:metrics',
      requestId: 'pinched',
      status: 'hidden',
    });

    // Magnified with the view still at the layout viewport's corner: the
    // crop would be the right place at half the size, so it is refused too.
    visualViewport.offsetTop = 0;
    expect(measure('pinched-at-corner')).toMatchObject({ status: 'hidden' });

    visualViewport.scale = 1;
    expect(measure('back-out')).toMatchObject({
      requestId: 'back-out',
      status: 'ready',
    });
    session.dispose();
  });

  it('offers the images on screen again when a pinch zoom ends, if one was refused', () => {
    const { document } = parseHTML(
      '<html><body><img id="image"></body></html>',
    );
    const image = document.querySelector<HTMLImageElement>('#image')!;
    setImageFacts(image);
    installHitTest(document as unknown as Document, image);
    const identity: ReplicaSourceDocumentIdentity = {
      sessionId: 'pinch-end-session',
      pageEpoch: 1,
      generation: 1,
      documentId: 'pinch-end-document',
      frameId: 0,
    };
    const port = new FakeImageSourcePort(
      createImageSourcePortName(identity.sessionId),
    );
    const visualViewport = new FakeVisualViewport();
    const session = new ImageSourceSession({
      port,
      document: document as unknown as Document,
      window: {
        innerWidth: 800,
        innerHeight: 600,
        scrollX: 0,
        scrollY: 0,
        devicePixelRatio: 1,
        visualViewport,
        getComputedStyle: () => baseStyle,
      } as unknown as Window,
      resolveNode: (nodeId) => nodeId === 7 ? image : null,
      getNodeId: (candidate) => candidate === image ? 7 : undefined,
      createObserver: (environment) => new SourceImageObserver({
        ...environment,
        createIntersectionObserver: (callback) =>
          new ImmediateIntersectionObserver(callback),
        createResizeObserver: () => new NoopElementObserver(),
        createMutationObserver: () => new NoopMutationObserver(),
      }),
    });
    // Only the visual viewport's own size and scale are listened to.
    expect(visualViewport.listenerTypes()).toEqual(['resize']);
    port.emitMessage({
      kind: 'simul:image-source-v2:start',
      document: identity,
      policyFingerprint: 'read-v1-110000',
      controlImages: true,
      accessibilityTextEnabled: false,
    });
    const first = lastUpsertDescriptor(port.messages)!;
    expect(first).toBeDefined();
    const measure = (requestId: string, descriptor: SourceImageDescriptor) => {
      port.emitMessage({
        kind: 'simul:image-source-v2:measure',
        requestId,
        descriptor,
      });
      return port.messages.at(-1);
    };
    const sentBy = (act: () => void): unknown[] => {
      const before = port.messages.length;
      act();
      return port.messages.slice(before);
    };

    // A pinch in and back out that no image was asked about sends nothing.
    expect(sentBy(() => visualViewport.resizeTo(2))).toEqual([]);
    expect(sentBy(() => visualViewport.resizeTo(1))).toEqual([]);

    visualViewport.scale = 2;
    expect(measure('pinched', first)).toMatchObject({ status: 'hidden' });
    // Still magnified, at another scale: nothing may be read from the tab.
    expect(sentBy(() => visualViewport.resizeTo(1.4))).toEqual([]);
    expect(measure('still-pinched', first)).toMatchObject({ status: 'hidden' });

    // The magnification ends: the image on screen is a new observation, and
    // nothing else about it changes.
    const offered = sentBy(() => visualViewport.resizeTo(1));
    expect(offered).toEqual([{
      kind: 'simul:image-source-v2:change',
      change: {
        kind: 'upsert',
        descriptor: {
          ...first,
          observationRevision: first.observationRevision + 1,
        },
      },
    }]);
    const second = lastUpsertDescriptor(port.messages)!;
    expect(measure('offered', second)).toMatchObject({
      requestId: 'offered',
      status: 'ready',
    });

    // Once: a later change of the viewport's size sends nothing more.
    expect(sentBy(() => visualViewport.resizeTo(1))).toEqual([]);

    // The next pinch that refuses an image is answered at its end again.
    visualViewport.scale = 3;
    expect(measure('pinched-again', second)).toMatchObject({ status: 'hidden' });
    expect(sentBy(() => visualViewport.resizeTo(1))).toHaveLength(1);

    visualViewport.scale = 2;
    expect(measure('pinched-at-the-end', lastUpsertDescriptor(port.messages)!))
      .toMatchObject({ status: 'hidden' });
    session.dispose();
    expect(visualViewport.listenerTypes()).toEqual([]);
    expect(sentBy(() => visualViewport.resizeTo(1))).toEqual([]);
  });

  it('looks at the pictures on screen again when the system\'s colour scheme changes', () => {
    const { document } = parseHTML(
      '<html><body><img id="image"></body></html>',
    );
    const image = document.querySelector<HTMLImageElement>('#image')!;
    setImageFacts(image);
    // The picture a dark colour scheme gives the image, by CSS alone.
    const picture = { content: 'normal' };
    const style = (element: Element) => ({
      ...baseStyle,
      content: element === image ? picture.content : 'normal',
      getPropertyValue: (name: string) =>
        name === 'object-view-box' ? 'none' : '',
    }) as unknown as CSSStyleDeclaration;
    Object.defineProperty(document.defaultView!, 'getComputedStyle', {
      configurable: true,
      value: style,
    });
    const identity: ReplicaSourceDocumentIdentity = {
      sessionId: 'colour-scheme-session',
      pageEpoch: 1,
      generation: 1,
      documentId: 'colour-scheme-document',
      frameId: 0,
    };
    const port = new FakeImageSourcePort(
      createImageSourcePortName(identity.sessionId),
    );
    const queries: string[] = [];
    const media = new Map<string, FakeMediaQueryList>();
    const sourceWindow = {
      innerWidth: 800, innerHeight: 600, scrollX: 0, scrollY: 0,
      devicePixelRatio: 1,
      getComputedStyle: style,
      matchMedia: (query: string) => {
        queries.push(query);
        const list = new FakeMediaQueryList();
        media.set(query, list);
        return list;
      },
    };
    const session = new ImageSourceSession({
      port,
      document: document as unknown as Document,
      window: sourceWindow as unknown as Window,
      resolveNode: (nodeId) => nodeId === 7 ? image : null,
      getNodeId: (candidate) => candidate === image ? 7 : undefined,
      createObserver: (environment) => new SourceImageObserver({
        ...environment,
        createIntersectionObserver: (callback) =>
          new ImmediateIntersectionObserver(callback),
        createResizeObserver: () => new NoopElementObserver(),
        createMutationObserver: () => new NoopMutationObserver(),
      }),
    });
    // One query for each media feature a picture may hang on, one listener
    // each (the contrast, forced colours and the pixel ratio since D172).
    expect(queries).toEqual([
      '(prefers-color-scheme: dark)',
      '(prefers-contrast: more)',
      '(prefers-contrast: less)',
      '(forced-colors: active)',
      '(resolution: 1dppx)',
    ]);
    for (const list of media.values()) expect(list.listeners()).toBe(1);
    const scheme = media.get('(prefers-color-scheme: dark)')!;
    port.emitMessage({
      kind: 'simul:image-source-v2:start',
      document: identity,
      policyFingerprint: 'read-v1-110000',
      controlImages: true,
      accessibilityTextEnabled: false,
    });
    const light = lastUpsertDescriptor(port.messages)!;
    expect(Object.hasOwn(light, 'cssPicture')).toBe(false);
    const sentBy = (act: () => void): unknown[] => {
      const before = port.messages.length;
      act();
      return port.messages.slice(before);
    };

    // A change of the scheme that changes no picture sends nothing.
    expect(sentBy(() => scheme.change())).toEqual([]);

    // The scheme goes dark and the page's CSS gives the image another
    // picture: no mutation, no load, no resize reports it.
    picture.content = 'url("https://cdn.example.test/dark.png")';
    const dark = sentBy(() => scheme.change());
    expect(dark).toMatchObject([{
      kind: 'simul:image-source-v2:change',
      change: {
        kind: 'upsert',
        descriptor: {
          nodeId: 7,
          contentRevision: light.contentRevision,
          captureRevision: light.captureRevision! + 1,
          cssPicture: expect.any(Number),
        },
      },
    }]);
    expect(JSON.stringify(dark)).not.toMatch(/(?:url|dark\.png|example)/iu);

    // And light again: the image's own file, a new capture.
    picture.content = 'normal';
    const back = sentBy(() => scheme.change());
    expect(back).toHaveLength(1);
    expect(Object.hasOwn(lastUpsertDescriptor(port.messages)!, 'cssPicture'))
      .toBe(false);
    expect(lastUpsertDescriptor(port.messages)!.captureRevision)
      .toBe(light.captureRevision! + 2);

    // Forced colours and more contrast are followed the same way (D172).
    picture.content = 'url("https://cdn.example.test/contrast.png")';
    expect(sentBy(() => media.get('(prefers-contrast: more)')!.change()))
      .toHaveLength(1);
    picture.content = 'normal';
    expect(sentBy(() => media.get('(forced-colors: active)')!.change()))
      .toHaveLength(1);

    // The pixel ratio changes (the window moves to another screen, or the
    // page is zoomed): an `image-set()` may pick another candidate. The
    // query for the old ratio is dropped and one for the new one is made.
    const oldRatio = media.get('(resolution: 1dppx)')!;
    sourceWindow.devicePixelRatio = 2;
    picture.content = 'url("https://cdn.example.test/2x.png")';
    expect(sentBy(() => oldRatio.change())).toHaveLength(1);
    expect(oldRatio.listeners()).toBe(0);
    expect(queries.at(-1)).toBe('(resolution: 2dppx)');
    expect(media.get('(resolution: 2dppx)')!.listeners()).toBe(1);

    session.dispose();
    for (const list of media.values()) expect(list.listeners()).toBe(0);
    picture.content = 'url("https://cdn.example.test/dark.png")';
    expect(sentBy(() => scheme.change())).toEqual([]);
  });

  it('gives a rectangle for a CSS picture once its file has decoded and been painted (D172)', async () => {
    // Nothing reports the load of a picture that CSS gives: a screenshot
    // made while its file was on its way showed an empty box, and the panel
    // looked again twice later in case.
    const { document } = parseHTML(
      '<html><body><img id="image"></body></html>',
    );
    const image = document.querySelector<HTMLImageElement>('#image')!;
    setImageFacts(image);
    installHitTest(document as unknown as Document, image);
    const picture = { content: 'normal' };
    const style = (element: Element) => ({
      ...baseStyle,
      content: element === image ? picture.content : 'normal',
      getPropertyValue: (name: string) =>
        name === 'object-view-box' ? 'none' : '',
    }) as unknown as CSSStyleDeclaration;
    Object.defineProperty(document.defaultView!, 'getComputedStyle', {
      configurable: true,
      value: style,
    });
    const identity: ReplicaSourceDocumentIdentity = {
      sessionId: 'decode-wait-session',
      pageEpoch: 1,
      generation: 1,
      documentId: 'decode-wait-document',
      frameId: 0,
    };
    const port = new FakeImageSourcePort(
      createImageSourcePortName(identity.sessionId),
    );
    const scheme = new FakeMediaQueryList();
    const frames = new FakePaintClock();
    const loads: string[] = [];
    const decodes = new Map<string, PromiseWithResolvers<void>>();
    class FakeImage {
      decoding = 'auto';
      #src = '';
      set src(value: string) {
        this.#src = value;
        loads.push(value);
        decodes.set(value, Promise.withResolvers<void>());
      }
      decode(): Promise<void> {
        return decodes.get(this.#src)!.promise;
      }
    }
    let observer!: SourceImageObserver;
    const session = new ImageSourceSession({
      port,
      document: document as unknown as Document,
      window: {
        innerWidth: 800, innerHeight: 600, scrollX: 0, scrollY: 0,
        devicePixelRatio: 1,
        getComputedStyle: style,
        matchMedia: () => scheme,
        requestAnimationFrame: frames.requestAnimationFrame,
        setTimeout: frames.setTimeout,
        clearTimeout: frames.clearTimeout,
        Image: FakeImage,
      } as unknown as Window,
      resolveNode: (nodeId) => nodeId === 7 ? image : null,
      getNodeId: (candidate) => candidate === image ? 7 : undefined,
      createObserver: (environment) => observer = new SourceImageObserver({
        ...environment,
        createIntersectionObserver: (callback) =>
          new ImmediateIntersectionObserver(callback),
        createResizeObserver: () => new NoopElementObserver(),
        createMutationObserver: () => new NoopMutationObserver(),
      }),
    });
    port.emitMessage({
      kind: 'simul:image-source-v2:start',
      document: identity,
      policyFingerprint: 'read-v1-110000',
      controlImages: true,
      accessibilityTextEnabled: false,
    });
    const answers = (requestId: string) => port.messages.filter((message) =>
      (message as { requestId?: string }).requestId === requestId);
    const measure = (requestId: string, descriptor: SourceImageDescriptor) =>
      port.emitMessage({
        kind: 'simul:image-source-v2:measure',
        requestId,
        descriptor,
      });
    const swap = (content: string): SourceImageDescriptor => {
      picture.content = content;
      scheme.change();
      return lastUpsertDescriptor(port.messages)!;
    };
    const paint = () => {
      frames.frame();
      frames.frame();
    };
    // The image's own file needs no decode.
    paint();
    expect(loads).toEqual([]);

    // A CSS picture: its file is decoded through an Image(), and its
    // rectangle waits for that and then for the frame that paints it.
    const dark = swap('url("https://cdn.example.test/dark.png")');
    expect(loads).toEqual(['https://cdn.example.test/dark.png']);
    expect(frames.timers()).toContain(CSS_PICTURE_DECODE_WAIT_MS);
    measure('dark', dark);
    paint();
    expect(answers('dark')).toEqual([]);
    const asked = frames.requested();
    decodes.get('https://cdn.example.test/dark.png')!.resolve();
    await vi.waitFor(() => expect(frames.requested()).toBeGreaterThan(asked));
    expect(answers('dark')).toEqual([]);
    paint();
    expect(answers('dark')).toMatchObject([{ status: 'ready' }]);
    expect(frames.timers()).toEqual([]);

    // The same file again later is not decoded again.
    swap('normal');
    paint();
    const again = swap('url("https://cdn.example.test/dark.png")');
    expect(loads).toHaveLength(1);
    measure('again', again);
    paint();
    expect(answers('again')).toMatchObject([{ status: 'ready' }]);

    // A file that takes longer than the wait: the rectangle is given as
    // before, and the image is reported again once its file has decoded.
    const slow = swap('url("https://cdn.example.test/slow.png")');
    measure('slow', slow);
    paint();
    expect(answers('slow')).toEqual([]);
    frames.timeout();
    expect(answers('slow')).toMatchObject([{ status: 'ready' }]);
    const reported = port.messages.length;
    decodes.get('https://cdn.example.test/slow.png')!.resolve();
    await vi.waitFor(() => expect(port.messages.length).toBeGreaterThan(reported));
    const loaded = lastUpsertDescriptor(port.messages)!;
    expect(loaded.cssPicture).toBe(slow.cssPicture);
    expect(loaded.captureRevision).toBe(slow.captureRevision! + 1);
    expect(loaded.pictureRevision).toBeGreaterThan(slow.pictureRevision!);
    paint();

    // A file that fails paints nothing either way: no second report.
    const broken = swap('url("https://cdn.example.test/broken.png")');
    measure('broken', broken);
    paint();
    const askedBroken = frames.requested();
    decodes.get('https://cdn.example.test/broken.png')!.reject(new Error('404'));
    await vi.waitFor(() =>
      expect(frames.requested()).toBeGreaterThan(askedBroken));
    expect(answers('broken')).toEqual([]);
    paint();
    expect(answers('broken')).toMatchObject([{ status: 'ready' }]);
    expect(lastUpsertDescriptor(port.messages)).toEqual(broken);

    // An image that moves while its file is on its way waits for it still
    // (D250): a hover that gives a card another picture and enlarges it.
    swap('url("https://cdn.example.test/hover.png")');
    Object.defineProperty(image, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        x: 10, y: 10, left: 10, top: 10, right: 230, bottom: 130, width: 220, height: 120,
      }),
    });
    const askedHover = lastUpsertDescriptor(port.messages)!;
    observer.refreshImage(image as unknown as HTMLImageElement);
    const hover = lastUpsertDescriptor(port.messages)!;
    expect(hover.captureRevision).toBeGreaterThan(askedHover.captureRevision!);
    expect(hover.cssPicture).toBe(askedHover.cssPicture);
    measure('hover', hover);
    paint();
    expect(answers('hover')).toEqual([]);
    const askedPaint = frames.requested();
    decodes.get('https://cdn.example.test/hover.png')!.resolve();
    await vi.waitFor(() => expect(frames.requested()).toBeGreaterThan(askedPaint));
    paint();
    expect(answers('hover')).toMatchObject([{ status: 'ready' }]);

    // A gradient names no file.
    swap('linear-gradient(red, blue)');
    expect(loads).toHaveLength(4);
    session.dispose();
  });

  it('gives a rectangle for a screenshot once the tab has painted the image\'s new picture', () => {
    // The page script reports a change of picture before the tab paints
    // it. A screenshot taken at once showed the picture before, and its
    // words were then kept for the new one.
    const { document } = parseHTML(
      '<html><body><img id="image"></body></html>',
    );
    const image = document.querySelector<HTMLImageElement>('#image')!;
    setImageFacts(image);
    installHitTest(document as unknown as Document, image);
    const picture = { content: 'normal' };
    const style = (element: Element) => ({
      ...baseStyle,
      content: element === image ? picture.content : 'normal',
      getPropertyValue: (name: string) =>
        name === 'object-view-box' ? 'none' : '',
    }) as unknown as CSSStyleDeclaration;
    Object.defineProperty(document.defaultView!, 'getComputedStyle', {
      configurable: true,
      value: style,
    });
    const identity: ReplicaSourceDocumentIdentity = {
      sessionId: 'paint-wait-session',
      pageEpoch: 1,
      generation: 1,
      documentId: 'paint-wait-document',
      frameId: 0,
    };
    const port = new FakeImageSourcePort(
      createImageSourcePortName(identity.sessionId),
    );
    const scheme = new FakeMediaQueryList();
    const frames = new FakePaintClock();
    const visualViewport = new FakeVisualViewport();
    const session = new ImageSourceSession({
      port,
      document: document as unknown as Document,
      window: {
        innerWidth: 800, innerHeight: 600, scrollX: 0, scrollY: 0,
        devicePixelRatio: 1,
        visualViewport,
        getComputedStyle: style,
        matchMedia: () => scheme,
        requestAnimationFrame: frames.requestAnimationFrame,
        setTimeout: frames.setTimeout,
        clearTimeout: frames.clearTimeout,
      } as unknown as Window,
      resolveNode: (nodeId) => nodeId === 7 ? image : null,
      getNodeId: (candidate) => candidate === image ? 7 : undefined,
      createObserver: (environment) => new SourceImageObserver({
        ...environment,
        createIntersectionObserver: (callback) =>
          new ImmediateIntersectionObserver(callback),
        createResizeObserver: () => new NoopElementObserver(),
        createMutationObserver: () => new NoopMutationObserver(),
      }),
    });
    port.emitMessage({
      kind: 'simul:image-source-v2:start',
      document: identity,
      policyFingerprint: 'read-v1-110000',
      controlImages: true,
      accessibilityTextEnabled: false,
    });
    const answers = (requestId: string) => port.messages.filter((message) =>
      (message as { requestId?: string }).requestId === requestId);
    const measure = (requestId: string, descriptor: SourceImageDescriptor) =>
      port.emitMessage({
        kind: 'simul:image-source-v2:measure',
        requestId,
        descriptor,
      });
    const swap = (content: string): SourceImageDescriptor => {
      picture.content = content;
      scheme.change();
      return lastUpsertDescriptor(port.messages)!;
    };

    // The image was just found: its first paint is a frame away too. One
    // wait (two frame callbacks, and a timer in case no frame comes).
    const first = lastUpsertDescriptor(port.messages)!;
    expect(PICTURE_PAINT_WAIT_LIMIT_MS).toBe(250);
    expect(frames.timers()).toEqual([250]);
    measure('first', first);
    expect(answers('first')).toEqual([]);
    // The first frame callback runs before that frame is painted.
    frames.frame();
    expect(answers('first')).toEqual([]);
    // The second runs after it.
    frames.frame();
    expect(answers('first')).toMatchObject([{ status: 'ready' }]);
    expect(frames.timers()).toEqual([]);
    // Painted: the next rectangle is given at once.
    measure('painted', first);
    expect(answers('painted')).toMatchObject([{ status: 'ready' }]);

    // CSS gives the image another picture.
    const dark = swap('url("https://cdn.example.test/dark.png")');
    measure('dark', dark);
    expect(answers('dark')).toEqual([]);
    // Something that is not a rectangle does not wait.
    port.emitMessage({
      kind: 'simul:image-source-v2:pixels',
      requestId: 'file',
      descriptor: dark,
      includePixels: false,
    });
    frames.frame();
    // The picture changes again before the frame after: the rectangle that
    // was asked for is of a picture that is gone.
    const darker = swap('url("https://cdn.example.test/darker.png")');
    measure('darker', darker);
    frames.frame();
    expect(answers('dark')).toEqual([]);
    expect(answers('darker')).toEqual([]);
    frames.frame();
    expect(answers('dark')).toMatchObject([{ status: 'stale' }]);
    expect(answers('darker')).toMatchObject([{ status: 'ready' }]);
    expect(frames.timers()).toEqual([]);

    // A tab that paints no frame (hidden, or its window covered): the
    // rectangle is given when the wait's limit passes.
    const light = swap('normal');
    measure('light', light);
    expect(answers('light')).toEqual([]);
    frames.timeout();
    expect(answers('light')).toMatchObject([{ status: 'ready' }]);
    // A frame that comes after all answers nothing twice.
    frames.frame();
    frames.frame();
    expect(answers('light')).toHaveLength(1);

    // A new observation of the same picture (the image is offered again
    // at the end of a pinch) is nothing to wait for.
    const waits = frames.requested();
    visualViewport.scale = 2;
    measure('pinched', light);
    expect(answers('pinched')).toMatchObject([{ status: 'hidden' }]);
    visualViewport.resizeTo(1);
    const offered = lastUpsertDescriptor(port.messages)!;
    expect(offered).toEqual({
      ...light,
      observationRevision: light.observationRevision + 1,
    });
    expect(frames.requested()).toBe(waits);
    measure('offered', offered);
    expect(answers('offered')).toMatchObject([{ status: 'ready' }]);

    // No more than 32 rectangles wait at once. One more is held pending, not
    // answered with pre-paint geometry and not dropped as stale: on a static
    // page a deferred job only becomes eligible on a later observation, so a
    // stale answer here lost the image for good (C11).
    const many = swap('url("https://cdn.example.test/many.png")');
    for (let index = 0; index < 33; index += 1) measure(`many-${index}`, many);
    expect(answers('many-31')).toEqual([]);
    expect(answers('many-32')).toEqual([]);
    frames.frame();
    frames.frame();
    expect(answers('many-0')).toMatchObject([{ status: 'ready' }]);
    expect(answers('many-31')).toMatchObject([{ status: 'ready' }]);
    // The overflowed request is measured and eligible to be read as soon as
    // the picture paints, with no further page mutation.
    expect(answers('many-32')).toMatchObject([{ status: 'ready' }]);

    // With the session, what waits goes: no answer, and no timer left.
    const last = swap('url("https://cdn.example.test/dark.png")');
    measure('last', last);
    expect(frames.timers()).toEqual([PICTURE_PAINT_WAIT_LIMIT_MS]);
    session.dispose();
    expect(frames.timers()).toEqual([]);
    frames.frame();
    frames.frame();
    expect(answers('last')).toEqual([]);
  });

  it('answers a rectangle at once where the window has no frames or timers', () => {
    const { document } = parseHTML('<html><body><img id="image"></body></html>');
    const image = document.querySelector<HTMLImageElement>('#image')!;
    setImageFacts(image);
    for (const [index, extra] of [
      {},
      { setTimeout: () => { throw new Error('refused'); } },
      {
        setTimeout: () => 1,
        clearTimeout: () => { throw new Error('refused'); },
        requestAnimationFrame: () => { throw new Error('refused'); },
      },
    ].entries()) {
      const identity: ReplicaSourceDocumentIdentity = {
        sessionId: `no-frames-session-${index}`,
        pageEpoch: 1,
        generation: 1,
        documentId: `no-frames-document-${index}`,
        frameId: 0,
      };
      const port = new FakeImageSourcePort(
        createImageSourcePortName(identity.sessionId),
      );
      const session = new ImageSourceSession({
        port,
        document: document as unknown as Document,
        window: {
          innerWidth: 800, innerHeight: 600, scrollX: 0, scrollY: 0,
          devicePixelRatio: 1,
          getComputedStyle: () => baseStyle,
          ...extra,
        } as unknown as Window,
        resolveNode: (nodeId) => nodeId === 7 ? image : null,
        getNodeId: (candidate) => candidate === image ? 7 : undefined,
        createObserver: (environment) => new SourceImageObserver({
          ...environment,
          createIntersectionObserver: (callback) =>
            new ImmediateIntersectionObserver(callback),
          createResizeObserver: () => new NoopElementObserver(),
          createMutationObserver: () => new NoopMutationObserver(),
        }),
      });
      port.emitMessage({
        kind: 'simul:image-source-v2:start',
        document: identity,
        policyFingerprint: 'read-v1-110000',
        controlImages: true,
        accessibilityTextEnabled: false,
      });
      port.emitMessage({
        kind: 'simul:image-source-v2:measure',
        requestId: `at-once-${index}`,
        descriptor: lastUpsertDescriptor(port.messages)!,
      });
      // With a timer and no frames, the timer is what answers.
      const answered = port.messages.some((message) =>
        (message as { requestId?: string }).requestId === `at-once-${index}`);
      expect(answered).toBe(index !== 2);
      expect(() => session.dispose()).not.toThrow();
    }
  });

  it('starts without matchMedia, and with one that throws or takes no listener', () => {
    const { document } = parseHTML('<html><body><img id="image"></body></html>');
    const identity: ReplicaSourceDocumentIdentity = {
      sessionId: 'no-match-media-session',
      pageEpoch: 1,
      generation: 1,
      documentId: 'no-match-media-document',
      frameId: 0,
    };
    for (const matchMedia of [
      undefined,
      () => { throw new Error('refused'); },
      () => undefined,
      () => ({ matches: false }),
      () => ({
        addEventListener: () => { throw new Error('refused'); },
        removeEventListener: () => { throw new Error('refused'); },
      }),
      () => ({
        addEventListener: () => undefined,
        removeEventListener: () => { throw new Error('refused'); },
      }),
    ]) {
      const port = new FakeImageSourcePort(
        createImageSourcePortName(identity.sessionId),
      );
      const session = new ImageSourceSession({
        port,
        document: document as unknown as Document,
        window: {
          innerWidth: 800, innerHeight: 600, scrollX: 0, scrollY: 0,
          devicePixelRatio: 1, matchMedia,
          getComputedStyle: () => baseStyle,
        } as unknown as Window,
        resolveNode: () => null,
        getNodeId: () => undefined,
        createObserver: (environment) => new SourceImageObserver({
          ...environment,
          createIntersectionObserver: () => new NoopElementObserver(),
          createResizeObserver: () => new NoopElementObserver(),
          createMutationObserver: () => new NoopMutationObserver(),
        }),
      });
      port.emitMessage({ kind: 'simul:image-source-v2:start', document: identity });
      expect(port.messages.at(-1)).toMatchObject({
        kind: 'simul:image-source-v2:ready',
      });
      expect(() => session.dispose()).not.toThrow();
    }
  });

  it('starts without a visual viewport, and with one that takes no listener', () => {
    const { document } = parseHTML('<html><body><img id="image"></body></html>');
    const identity: ReplicaSourceDocumentIdentity = {
      sessionId: 'no-visual-viewport-session',
      pageEpoch: 1,
      generation: 1,
      documentId: 'no-visual-viewport-document',
      frameId: 0,
    };
    for (const visualViewport of [
      undefined,
      null,
      { scale: 1 },
      {
        scale: 1,
        addEventListener: () => { throw new Error('refused'); },
        removeEventListener: () => { throw new Error('refused'); },
      },
    ]) {
      const port = new FakeImageSourcePort(
        createImageSourcePortName(identity.sessionId),
      );
      const session = new ImageSourceSession({
        port,
        document: document as unknown as Document,
        window: {
          innerWidth: 800, innerHeight: 600, scrollX: 0, scrollY: 0,
          devicePixelRatio: 1, visualViewport,
          getComputedStyle: () => baseStyle,
        } as unknown as Window,
        resolveNode: () => null,
        getNodeId: () => undefined,
        createObserver: (environment) => new SourceImageObserver({
          ...environment,
          createIntersectionObserver: () => new NoopElementObserver(),
          createResizeObserver: () => new NoopElementObserver(),
          createMutationObserver: () => new NoopMutationObserver(),
        }),
      });
      port.emitMessage({ kind: 'simul:image-source-v2:start', document: identity });
      expect(port.messages.at(-1)).toMatchObject({
        kind: 'simul:image-source-v2:ready',
      });
      expect(() => session.dispose()).not.toThrow();
    }
  });

  it('reads the one file a CSS picture shows whole, and no file for any other CSS picture (D172)', async () => {
    const { document } = parseHTML(
      '<html><body>' +
      '<img id="image" src="https://cdn.example.test/first.png">' +
      '</body></html>',
    );
    const image = document.querySelector<HTMLImageElement>('#image')!;
    Object.defineProperties(image, {
      complete: { configurable: true, value: true },
      naturalWidth: { configurable: true, value: 400 },
      naturalHeight: { configurable: true, value: 200 },
      offsetWidth: { configurable: true, value: 200 },
      offsetHeight: { configurable: true, value: 100 },
      currentSrc: { configurable: true, value: 'https://cdn.example.test/first.png' },
      getBoundingClientRect: {
        configurable: true,
        value: () => rect(0, 5_000, 200, 100),
      },
    });
    // The picture the page shows is another file's, through `content`.
    const picture = { content: 'url("https://cdn.example.test/second.png")', viewBox: 'none' };
    const style = (element: Element) => ({
      ...baseStyle,
      content: element === image ? picture.content : 'normal',
      getPropertyValue: (name: string) => {
        if (name === 'object-fit') return 'fill';
        if (name === 'object-position') return '50% 50%';
        if (name === 'object-view-box') {
          return element === image ? picture.viewBox : 'none';
        }
        if (name.startsWith('border-') || name.startsWith('padding-')) return '0px';
        return '';
      },
    }) as unknown as CSSStyleDeclaration;
    // The observer reads styles through the image's own document.
    Object.defineProperty(document.defaultView!, 'getComputedStyle', {
      configurable: true,
      value: style,
    });
    const identity: ReplicaSourceDocumentIdentity = {
      sessionId: 'css-picture-file-session',
      pageEpoch: 1,
      generation: 1,
      documentId: 'css-picture-file-document',
      frameId: 0,
    };
    const port = new FakeImageSourcePort(
      createImageSourcePortName(identity.sessionId),
    );
    const encodeImageRegion = vi.fn(async () => 'data:image/png;base64,AAAA');
    const session = new ImageSourceSession({
      port,
      document: document as unknown as Document,
      window: {
        innerWidth: 800, innerHeight: 600, scrollX: 0, scrollY: 0,
        devicePixelRatio: 1,
        getComputedStyle: style,
      } as unknown as Window,
      resolveNode: (nodeId) => nodeId === 7 ? image : null,
      getNodeId: () => 7,
      encodeImageRegion,
      createObserver: (environment) => new SourceImageObserver({
        ...environment,
        createIntersectionObserver: (callback) =>
          new ImmediateIntersectionObserver(callback),
        createResizeObserver: () => new NoopElementObserver(),
        createMutationObserver: () => new NoopMutationObserver(),
      }),
    });
    port.emitMessage({
      kind: 'simul:image-source-v2:start',
      document: identity,
      policyFingerprint: 'read-v1-100000',
      controlImages: false,
      accessibilityTextEnabled: true,
    });
    const answer = async (requestId: string) => {
      // Asking refreshes the image first, so the newest descriptor is asked.
      port.emitMessage({
        kind: 'simul:image-source-v2:measure',
        requestId: `${requestId}-refresh`,
        descriptor: lastUpsertDescriptorForNode(port.messages, 7)!,
      });
      const descriptor = lastUpsertDescriptorForNode(port.messages, 7)!;
      port.emitMessage({
        kind: 'simul:image-source-v2:pixels',
        requestId,
        descriptor,
        includePixels: true,
      });
      await vi.waitFor(() => expect(port.messages.at(-1)).toMatchObject({
        requestId,
      }));
      return { descriptor, reply: port.messages.at(-1) as { status: string } };
    };

    // `content: url(X)` with no view box shows X whole: X is described for
    // the extension to fetch, never the image's own file (D172).
    const swapped = await answer('content');
    expect(swapped.descriptor.cssPicture).toEqual(expect.any(Number));
    expect(swapped.reply).toMatchObject({
      status: 'ready',
      file: { url: 'https://cdn.example.test/second.png' },
    });
    expect(encodeImageRegion).not.toHaveBeenCalled();

    // A candidate of an image-set(), a gradient, or a file after a part of
    // another: which picture shows is the screen's to say.
    for (const [index, content] of [
      'image-set(url("https://cdn.example.test/second.png") 1x, url("https://cdn.example.test/third.png") 2x)',
      'linear-gradient(rgb(255, 0, 0), rgb(0, 0, 255))',
      'url("https://cdn.example.test/second.png") "x"',
    ].entries()) {
      picture.content = content;
      const other = await answer(`other-${index}`);
      expect(other.descriptor.cssPicture).toEqual(expect.any(Number));
      expect(other.reply.status).toBe('blocked');
    }

    picture.content = 'normal';
    picture.viewBox = 'inset(10px 20px)';
    const cropped = await answer('view-box');
    expect(cropped.descriptor.cssPicture).toEqual(expect.any(Number));
    expect(cropped.descriptor.cssPicture).not.toBe(swapped.descriptor.cssPicture);
    // The same file with a view box: a part of it.
    picture.content = 'url("https://cdn.example.test/second.png")';
    expect((await answer('file-view-box')).reply.status).toBe('blocked');
    picture.content = 'normal';
    expect(cropped.reply.status).toBe('blocked');
    expect(encodeImageRegion).not.toHaveBeenCalled();

    // A `content` that is text, the image's own file by `content`, and a
    // view box of the whole file paint the file: it is read as before.
    for (const [index, [content, viewBox]] of ([
      ['""', 'none'],
      ['"x" url("https://cdn.example.test/second.png")', 'none'],
      ['url("https://cdn.example.test/first.png")', 'none'],
      ['normal', 'inset(0px)'],
    ] as const).entries()) {
      picture.content = content;
      picture.viewBox = viewBox;
      const own = await answer(`own-file-${index}`);
      expect(Object.hasOwn(own.descriptor, 'cssPicture')).toBe(false);
      expect(own.reply).toMatchObject({
        status: 'ready',
        file: { url: 'https://cdn.example.test/first.png' },
      });
    }

    // Its own file again: read as before.
    picture.content = 'normal';
    picture.viewBox = 'none';
    const plain = await answer('plain');
    expect(Object.hasOwn(plain.descriptor, 'cssPicture')).toBe(false);
    expect(plain.reply).toMatchObject({
      status: 'ready',
      file: {
        url: 'https://cdn.example.test/first.png',
        pixels: { dataUrl: 'data:image/png;base64,AAAA' },
      },
    });
    session.dispose();
  });

  it('rejects hidden, rotated, and secret-control-overlapped pixels but allows public controls', () => {
    const { document } = parseHTML(
      '<html><body><img id="image"><input id="private">' +
      '<input id="public" type="search"><button id="button">Go</button>' +
      '</body></html>',
    );
    const image = document.querySelector('#image')! as unknown as HTMLImageElement;
    const control = document.querySelector('#private')!;
    const publicControl = document.querySelector('#public')!;
    const button = document.querySelector('#button')!;
    const imageRect = rect(10, 10, 200, 100);
    installHitTest(document as unknown as Document, image);
    Object.defineProperty(image, 'getBoundingClientRect', {
      value: () => imageRect,
    });
    Object.defineProperty(control, 'getBoundingClientRect', {
      value: () => rect(50, 30, 80, 30),
    });
    Object.defineProperty(publicControl, 'getBoundingClientRect', {
      value: () => rect(120, 40, 60, 20),
    });
    Object.defineProperty(button, 'getBoundingClientRect', {
      value: () => rect(20, 80, 60, 20),
    });
    const styles = new Map<Element, CSSStyleDeclaration>();
    const sourceWindow = {
      getComputedStyle: (element: Element) => styles.get(element) ?? baseStyle,
    } as unknown as Window;

    // Public text controls and buttons may overlap: their text is already
    // readable in the replica, so their pixels expose nothing new.
    expect(hasSafeCaptureGeometry(
      image,
      imageRect,
      document as unknown as Document,
      sourceWindow,
    )).toBe(true);
    // A password control overlapping the image blocks capture regardless of
    // the control-images switch.
    control.setAttribute('type', 'password');
    expect(hasSafeCaptureGeometry(
      image,
      imageRect,
      document as unknown as Document,
      sourceWindow,
    )).toBe(false);
    expect(hasSafeCaptureGeometry(
      image,
      imageRect,
      document as unknown as Document,
      sourceWindow,
      { allowControlImages: true },
    )).toBe(false);

    control.remove();
    expect(hasSafeCaptureGeometry(
      image,
      imageRect,
      document as unknown as Document,
      sourceWindow,
    )).toBe(true);
    styles.set(image, { ...baseStyle, visibility: 'hidden' });
    expect(hasSafeCaptureGeometry(
      image,
      imageRect,
      document as unknown as Document,
      sourceWindow,
    )).toBe(false);

    styles.set(image, { ...baseStyle, transform: 'matrix(0, 1, -1, 0, 0, 0)' });
    expect(hasSafeCaptureGeometry(
      image,
      imageRect,
      document as unknown as Document,
      sourceWindow,
    )).toBe(false);

    styles.set(image, baseStyle);
    styles.set(document.body, {
      ...baseStyle,
      transform: 'matrix3d(-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)',
    });
    expect(hasSafeCaptureGeometry(
      image,
      imageRect,
      document as unknown as Document,
      sourceWindow,
    )).toBe(false);

    styles.delete(document.body);
    styles.set(image, {
      ...baseStyle,
      transform: 'matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 30, 10, 0, 1)',
    });
    expect(hasSafeCaptureGeometry(
      image,
      imageRect,
      document as unknown as Document,
      sourceWindow,
    )).toBe(true);
  });

  it('allows a separate overlapping public navigation button', () => {
    const { document } = parseHTML(
      '<html><head><base href="https://page.example/"></head><body>' +
      '<img id="image"><a id="overlap" href="/news" role="button">News</a>' +
      '</body></html>',
    );
    const image = document.querySelector('#image')! as unknown as HTMLImageElement;
    const overlap = document.querySelector('#overlap')!;
    const imageRect = rect(10, 10, 200, 100);
    Object.defineProperty(image, 'getBoundingClientRect', {
      value: () => imageRect,
    });
    Object.defineProperty(overlap, 'getBoundingClientRect', {
      value: () => rect(50, 30, 80, 30),
    });
    const sourceWindow = {
      getComputedStyle: () => baseStyle,
    } as unknown as Window;
    installHitTest(document as unknown as Document, image);

    // Only credential-secret overlaps block capture; a public link or button
    // is ordinary page text. Its painted label is handled by the text-cover
    // hit test, not by the overlap rule.
    expect(hasSafeCaptureGeometry(
      image,
      imageRect,
      document as unknown as Document,
      sourceWindow,
    )).toBe(true);
  });

  it('blocks payment-card and one-time-code control overlaps under every profile', () => {
    for (const markup of [
      '<input id="overlap" autocomplete="cc-number">',
      '<input id="overlap" type="text" autocomplete="one-time-code">',
      // A file input is an ordinary control since D75; a password field is
      // still a credential.
      '<input id="overlap" type="password">',
    ]) {
      const { document } = parseHTML(
        `<html><body><img id="image">${markup}</body></html>`,
      );
      const image = document.querySelector('#image')! as unknown as HTMLImageElement;
      const overlap = document.querySelector('#overlap')!;
      const imageRect = rect(10, 10, 200, 100);
      Object.defineProperty(image, 'getBoundingClientRect', {
        value: () => imageRect,
      });
      Object.defineProperty(overlap, 'getBoundingClientRect', {
        value: () => rect(50, 30, 80, 30),
      });
      const sourceWindow = {
        getComputedStyle: () => baseStyle,
      } as unknown as Window;
      expect(hasSafeCaptureGeometry(
        image,
        imageRect,
        document as unknown as Document,
        sourceWindow,
        { allowControlImages: true },
      )).toBe(false);
    }
  });

  it('blocks a generic painted secret overlay and keeps its decision sticky', () => {
    const { document } = parseHTML(
      '<html><body><img id="image">' +
      '<div id="overlay" autocomplete="one-time-code"></div></body></html>',
    );
    const image = document.querySelector('#image')! as unknown as HTMLImageElement;
    const overlay = document.querySelector('#overlay')!;
    const imageRect = rect(10, 10, 200, 100);
    Object.defineProperty(image, 'getBoundingClientRect', {
      value: () => imageRect,
    });
    Object.defineProperty(overlay, 'getBoundingClientRect', {
      value: () => rect(40, 25, 100, 40),
    });
    const sourceWindow = {
      getComputedStyle: () => baseStyle,
    } as unknown as Window;
    Object.defineProperty(document, 'defaultView', {
      configurable: true,
      value: sourceWindow,
    });
    const classifier = sourceDocumentSecretClassifier(document);
    const isSecret = (element: Element) =>
      // Exercise the exact document-lifetime classifier used by the session.
      element.ownerDocument === document &&
      (element === overlay
        ? classifier.classify(element, {
            tagName: element.localName,
            autocomplete: element.getAttribute('autocomplete') ?? undefined,
          }) === 'secret'
        : false);

    expect(hasSafeCaptureGeometry(
      image,
      imageRect,
      document as unknown as Document,
      sourceWindow,
      { isSecret },
    )).toBe(false);

    overlay.removeAttribute('autocomplete');
    expect(hasSafeCaptureGeometry(
      image,
      imageRect,
      document as unknown as Document,
      sourceWindow,
      { isSecret },
    )).toBe(false);
  });

  it('never treats a shadow host or its ancestors as a foreign overlay over the hosted image', () => {
    const { document } = parseHTML(
      '<html><body><section id="wrapper"><div id="host"></div>' +
      '<div id="overlay"></div></section></body></html>',
    );
    const host = document.querySelector('#host')!;
    const wrapper = document.querySelector('#wrapper')!;
    const overlay = document.querySelector('#overlay')!;
    const shadow = host.attachShadow({ mode: 'open' });
    // linkedom does not currently expose ShadowRoot.mode, while browsers do.
    Object.defineProperty(shadow, 'mode', { value: 'open' });
    shadow.innerHTML = '<img id="image">';
    const image = shadow.querySelector('#image')! as unknown as HTMLImageElement;
    const imageRect = rect(10, 10, 200, 100);
    for (const element of [image, host, wrapper]) {
      Object.defineProperty(element, 'getBoundingClientRect', {
        value: () => imageRect,
      });
    }
    Object.defineProperty(overlay, 'getBoundingClientRect', {
      value: () => rect(40, 25, 100, 40),
    });
    const sourceWindow = {
      getComputedStyle: () => baseStyle,
    } as unknown as Window;
    const flagged = new Set<Element>([host, wrapper]);
    const isSecret = (element: Element) => flagged.has(element);

    // The host and its ancestors are the image's own composed ancestry, not
    // elements painted over it, even though Element.contains() cannot see
    // through the shadow boundary.
    expect(host.contains(image)).toBe(false);
    expect(hasProtectedSiblingOverlap(
      image,
      imageRect,
      document as unknown as Document,
      sourceWindow,
      isSecret,
    )).toBe(false);

    // A genuinely foreign secret element painted over the image still blocks.
    flagged.add(overlay);
    expect(hasProtectedSiblingOverlap(
      image,
      imageRect,
      document as unknown as Document,
      sourceWindow,
      isSecret,
    )).toBe(true);
  });

  it('asks about the roots above an image before it reads its alt text (D125)', () => {
    const { document } = parseHTML(
      '<html><body><div id="host"><img id="image" alt="Card ending 4242"></div></body></html>',
    );
    const image = document.querySelector<HTMLImageElement>('#image')!;
    const host = document.querySelector('#host')!;
    setImageFacts(image);
    // Chrome reads null from `assignedSlot` for a node slotted into a closed root.
    Object.defineProperty(image, 'assignedSlot', { configurable: true, value: null });
    const reader = closedRootReader();
    installSourceShadowRootReader(document as unknown as Document, reader.read);
    const identity: ReplicaSourceDocumentIdentity = {
      sessionId: 'late-root-accessibility-session',
      pageEpoch: 1,
      generation: 1,
      documentId: 'late-root-accessibility-document',
      frameId: 0,
    };
    const port = new FakeImageSourcePort(
      createImageSourcePortName(identity.sessionId),
    );
    const session = new ImageSourceSession({
      port,
      document: document as unknown as Document,
      window: {
        innerWidth: 800,
        innerHeight: 600,
        scrollX: 0,
        scrollY: 0,
        devicePixelRatio: 1,
        getComputedStyle: () => baseStyle,
      } as unknown as Window,
      resolveNode: (nodeId) => nodeId === 7 ? image : null,
      getNodeId: () => 7,
      createObserver: (environment) => new SourceImageObserver({
        ...environment,
        createIntersectionObserver: (callback) =>
          new ImmediateIntersectionObserver(callback),
        createResizeObserver: () => new NoopElementObserver(),
        createMutationObserver: () => new NoopMutationObserver(),
      }),
    });
    port.emitMessage({
      kind: 'simul:image-source-v2:start',
      document: identity,
      policyFingerprint: 'read-v1-111000',
      controlImages: true,
      accessibilityTextEnabled: true,
    });
    const descriptor = lastUpsertDescriptor(port.messages)!;
    const ask = (requestId: string) => port.emitMessage({
      kind: 'simul:image-source-v2:accessibility-text',
      requestId,
      descriptor,
      policyFingerprint: 'read-v1-111000',
      controlImages: true,
    });
    ask('before');
    expect(port.messages.at(-1)).toMatchObject({ requestId: 'before', status: 'ready' });

    // A closed root puts the image inside a one-time-code region; nothing fires.
    reader.attach(host, '<section autocomplete="one-time-code"><slot></slot></section>');
    ask('after');
    expect(port.messages.at(-1)).toMatchObject({ requestId: 'after', status: 'blocked' });
    expect(reader.calls.filter((element) => element === host).length).toBeGreaterThan(1);
    session.dispose();
  });

  it('asks again about an element painted over an image and refuses while its root is new (D125)', () => {
    const { document } = parseHTML(
      '<html><body><img id="image"><x-pay id="pay"></x-pay></body></html>',
    );
    const image = document.querySelector('#image')! as unknown as HTMLImageElement;
    const pay = document.querySelector('#pay')!;
    const reader = closedRootReader();
    installSourceShadowRootReader(document as unknown as Document, reader.read);
    const imageRect = rect(10, 10, 200, 100);
    Object.defineProperty(image, 'getBoundingClientRect', { value: () => imageRect });
    Object.defineProperty(pay, 'getBoundingClientRect', { value: () => rect(40, 25, 100, 40) });
    const sourceWindow = { getComputedStyle: () => baseStyle } as unknown as Window;
    const isSecret = (element: Element) =>
      element.getAttribute('autocomplete') === 'cc-number';
    const overlap = () => hasProtectedSiblingOverlap(
      image,
      imageRect,
      document as unknown as Document,
      sourceWindow,
      isSecret,
    );
    expect(overlap()).toBe(false);
    expect(readSourceShadowRoot(pay)).toBeUndefined();

    // A root holding a card field is attached to the element; nothing fires.
    const root = reader.attach(pay, '<input id="card" autocomplete="cc-number">');
    Object.defineProperty(root.querySelector('#card')!, 'getBoundingClientRect', {
      value: () => rect(40, 25, 100, 40),
    });
    expect(overlap()).toBe(true);
    // The root is known now: its field refuses the capture by itself.
    expect(readSourceShadowRoot(pay)).toBe(root);
    expect(overlap()).toBe(true);
  });

  it('lets a capture go over a closed root it has known for a while that holds nothing secret (D125)', () => {
    const { document } = parseHTML(
      '<html><body><img id="image"><x-badge id="badge"></x-badge></body></html>',
    );
    const image = document.querySelector('#image')! as unknown as HTMLImageElement;
    const badge = document.querySelector('#badge')!;
    const reader = closedRootReader();
    const root = reader.attach(badge, '<span id="label">New</span>');
    installSourceShadowRootReader(document as unknown as Document, reader.read);
    expect(readSourceShadowRoot(badge)).toBe(root);
    const imageRect = rect(10, 10, 200, 100);
    Object.defineProperty(image, 'getBoundingClientRect', { value: () => imageRect });
    for (const element of [badge, root.querySelector('#label')!]) {
      Object.defineProperty(element, 'getBoundingClientRect', { value: () => rect(40, 25, 100, 40) });
    }
    const sourceWindow = { getComputedStyle: () => baseStyle } as unknown as Window;
    expect(hasProtectedSiblingOverlap(
      image,
      imageRect,
      document as unknown as Document,
      sourceWindow,
      () => false,
    )).toBe(false);
  });

  it('finds a credential control in a closed root painted over an image (D125)', () => {
    const { document } = parseHTML(
      '<html><body><img id="image"><x-pay id="pay"></x-pay></body></html>',
    );
    const image = document.querySelector('#image')! as unknown as HTMLImageElement;
    const pay = document.querySelector('#pay')!;
    const reader = closedRootReader();
    const outer = reader.attach(pay, '<x-field id="field"></x-field>');
    const inner = reader.attach(
      outer.querySelector('#field')!,
      '<input id="card" autocomplete="cc-number">',
    );
    const card = inner.querySelector('#card')!;
    const imageRect = rect(10, 10, 200, 100);
    Object.defineProperty(image, 'getBoundingClientRect', { value: () => imageRect });
    for (const element of [pay, outer.querySelector('#field')!, card]) {
      Object.defineProperty(element, 'getBoundingClientRect', {
        value: () => rect(40, 25, 100, 40),
      });
    }
    const sourceWindow = {
      getComputedStyle: () => baseStyle,
    } as unknown as Window;
    const isSecret = (element: Element) =>
      element.getAttribute('autocomplete') === 'cc-number';
    const overlap = () => hasProtectedSiblingOverlap(
      image,
      imageRect,
      document as unknown as Document,
      sourceWindow,
      isSecret,
    );

    // Unseen before D125: the field's pixels could reach the image's OCR.
    expect(overlap()).toBe(false);
    installSourceShadowRootReader(document as unknown as Document, reader.read);
    expect(overlap()).toBe(true);
  });
});

describe('foreign text cover detection', () => {
  function geometryFixture(markup: string) {
    const { document } = parseHTML(`<html><body>${markup}</body></html>`);
    const image = document.querySelector('#image')! as unknown as HTMLImageElement;
    const imageRect = rect(10, 10, 200, 100);
    Object.defineProperty(image, 'getBoundingClientRect', { value: () => imageRect });
    const sourceWindow = {
      getComputedStyle: () => baseStyle,
    } as unknown as Window;
    const safe = () => hasSafeCaptureGeometry(
      image,
      imageRect,
      document as unknown as Document,
      sourceWindow,
    );
    const hitTest = (value: (x: number, y: number) => Element | null) => {
      Object.defineProperty(document, 'elementFromPoint', {
        configurable: true,
        value,
      });
    };
    return { document, image, safe, hitTest };
  }

  it('defers capture while an element with its own text covers the image', () => {
    const { document, image, safe, hitTest } = geometryFixture(
      '<img id="image"><div id="caption">Sale ends Friday</div>',
    );
    const caption = document.querySelector('#caption')!;
    hitTest((x, y) => x > 100 && y > 60 ? caption : image);
    expect(safe()).toBe(false);
    // Once the caption moves away the same image becomes capturable again.
    hitTest(() => image);
    expect(safe()).toBe(true);
  });

  it('hit-tests past an image named `elementFromPoint` (D213)', () => {
    const { document, image, safe, hitTest } = geometryFixture(
      '<img id="image"><img id="named">',
    );
    hitTest(() => image);
    onTestFinished(nameOnDocument(
      document as unknown as Document, 'elementFromPoint', document.querySelector('#named')!,
    ));
    expect(safe()).toBe(true);
  });

  it('counts text nested one level inside the covering element', () => {
    const { document, safe, hitTest } = geometryFixture(
      '<img id="image"><header id="bar"><span>Sign in</span></header>',
    );
    hitTest(() => document.querySelector('#bar'));
    expect(safe()).toBe(false);
  });

  it('finds text nested a few levels inside the covering element (C8)', () => {
    const { document, safe, hitTest } = geometryFixture(
      '<img id="image">' +
      '<header id="bar"><div><div><span>Sign in</span></div></div></header>',
    );
    hitTest(() => document.querySelector('#bar'));
    expect(safe()).toBe(false);
  });

  it('blocks a secret overlap and a foreign text cover together (C8)', () => {
    const { document, safe, hitTest } = geometryFixture(
      '<img id="image"><input id="secret" type="password">' +
      '<div id="caption">Sale ends Friday</div>',
    );
    const caption = document.querySelector('#caption')!;
    const secret = document.querySelector('#secret')!;
    Object.defineProperty(secret, 'getBoundingClientRect', {
      value: () => rect(50, 30, 120, 20),
    });
    // The hit test names a real covering element here, so the cover check is
    // not a no-op; the credential-overlap scan runs on the same document.
    hitTest(() => caption);
    expect(safe()).toBe(false);

    caption.remove();
    hitTest(() => secret);
    expect(safe()).toBe(false);

    // Remove the credential control too: the same document becomes capturable,
    // so both checks were active rather than one masking the other.
    secret.remove();
    hitTest(() => null);
    expect(safe()).toBe(true);
  });

  it('samples the edge midpoints, not only the centre and corners (C8)', () => {
    const { document, image, safe, hitTest } = geometryFixture(
      '<img id="image"><div id="caption">Sale ends Friday</div>',
    );
    const caption = document.querySelector('#caption')!;
    // A thin caption along the top edge sits between the old corner samples.
    hitTest((_x, y) => y < 25 ? caption : image);
    expect(safe()).toBe(false);
  });

  it('ignores transparent overlays and wrappers without text', () => {
    const { document, safe, hitTest } = geometryFixture(
      '<a id="link" href="/x"><span id="empty"></span></a>' +
      '<div id="layout"><div><div><div>' +
      '<p>Deep layout text</p>' +
      '</div></div></div></div><img id="image">',
    );
    hitTest(() => document.querySelector('#link'));
    expect(safe()).toBe(true);
    // Text beyond the bounded own-text walk is layout structure, not a cover.
    hitTest(() => document.querySelector('#layout'));
    expect(safe()).toBe(true);
  });

  it('treats the image itself and its ancestors as safe', () => {
    const { document, image, safe, hitTest } = geometryFixture(
      '<figure id="figure"><img id="image"><figcaption>Below the image</figcaption></figure>',
    );
    const figure = document.querySelector('#figure')!;
    hitTest((x) => x < 60 ? image : figure);
    expect(safe()).toBe(true);
  });

  it('descends into an open shadow root to find a covering text overlay', () => {
    const { document, safe, hitTest } = geometryFixture(
      '<div id="host"></div><img id="image">',
    );
    const host = document.querySelector('#host')!;
    const shadow = host.attachShadow({ mode: 'open' });
    // linkedom does not currently expose ShadowRoot.mode, while browsers do.
    Object.defineProperty(shadow, 'mode', { value: 'open' });
    shadow.innerHTML = '<div id="toast">Copied to clipboard</div>';
    hitTest(() => host);
    // A text-free host by itself is not a cover.
    expect(safe()).toBe(true);
    Object.defineProperty(shadow, 'elementFromPoint', {
      configurable: true,
      value: () => shadow.querySelector('#toast'),
    });
    expect(safe()).toBe(false);
  });

  it('descends into a closed shadow root to find a covering text overlay (D125)', () => {
    const { document, safe, hitTest } = geometryFixture(
      '<x-toast id="host"></x-toast><img id="image">',
    );
    const host = document.querySelector('#host')!;
    const reader = closedRootReader();
    const shadow = reader.attach(host, '<x-inner id="inner"></x-inner>');
    const nested = reader.attach(
      shadow.querySelector('#inner')!,
      '<div id="toast">Copied to clipboard</div>',
    );
    hitTest(() => host);
    Object.defineProperty(shadow, 'elementFromPoint', {
      configurable: true,
      value: () => shadow.querySelector('#inner'),
    });
    Object.defineProperty(nested, 'elementFromPoint', {
      configurable: true,
      value: () => nested.querySelector('#toast'),
    });
    // Without the page reader the hit test stops at the text-free host.
    expect(safe()).toBe(true);
    installSourceShadowRootReader(document as unknown as Document, reader.read);
    expect(safe()).toBe(false);
  });

  it('treats a root attached since over the image as covering it until it is known (D125)', () => {
    const { document, safe, hitTest } = geometryFixture(
      '<div id="toast"></div><img id="image">',
    );
    const toast = document.querySelector('#toast')!;
    const reader = closedRootReader();
    installSourceShadowRootReader(document as unknown as Document, reader.read);
    hitTest(() => toast);
    expect(safe()).toBe(true);

    const shadow = reader.attach(toast, '<p id="text">Copied to clipboard</p>');
    Object.defineProperty(shadow, 'elementFromPoint', {
      configurable: true,
      value: () => shadow.querySelector('#text'),
    });
    expect(safe()).toBe(false);
    expect(readSourceShadowRoot(toast)).toBe(shadow);
    expect(safe()).toBe(false);
  });

  it('fails closed when the hit test itself is unreadable', () => {
    const { safe, hitTest } = geometryFixture('<img id="image">');
    hitTest(() => {
      throw new Error('hostile elementFromPoint');
    });
    expect(safe()).toBe(false);
  });

  it('fails closed on documents without a hit test', () => {
    const { document, safe } = geometryFixture('<img id="image"><div>Nearby text</div>');
    // The document cannot prove that no foreign text covers the image, so the
    // capture is deferred instead of assumed safe (C8).
    expect(typeof document.elementFromPoint).not.toBe('function');
    expect(safe()).toBe(false);
  });
});

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    x: left,
    y: top,
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    toJSON: () => ({}),
  } as DOMRect;
}

function setImageFacts(image: HTMLImageElement): void {
  Object.defineProperties(image, {
    naturalWidth: { configurable: true, value: 200 },
    naturalHeight: { configurable: true, value: 100 },
    getBoundingClientRect: {
      configurable: true,
      value: () => rect(0, 0, 200, 100),
    },
  });
}

/**
 * linkedom has no document-level hit test. Install one that answers with the
 * image itself, which is how a document with no text overlay behaves now that
 * the cover check fails closed without a hit test (C8).
 */
function installHitTest(document: Document, top: Element | null = null): void {
  Object.defineProperty(document, 'elementFromPoint', {
    configurable: true,
    value: () => top,
  });
}

function setPaintFacts(element: Element): void {
  Object.defineProperty(element, 'getClientRects', {
    configurable: true,
    value: () => {
      const paint = rect(0, 0, 200, 40);
      return {
        0: paint,
        length: 1,
        item: (index: number) => index === 0 ? paint : null,
      } as unknown as DOMRectList;
    },
  });
}

function observeImageContentReads(image: HTMLImageElement): {
  readonly reset: () => void;
  readonly snapshot: () => { readonly label: number; readonly geometry: number };
} {
  let label = 0;
  let geometry = 0;
  const getAttribute = image.getAttribute.bind(image);
  const getBoundingClientRect = image.getBoundingClientRect.bind(image);
  Object.defineProperties(image, {
    getAttribute: {
      configurable: true,
      value: (name: string) => {
        if (name === 'alt' || name === 'aria-label') label += 1;
        return getAttribute(name);
      },
    },
    getBoundingClientRect: {
      configurable: true,
      value: () => {
        geometry += 1;
        return getBoundingClientRect();
      },
    },
  });
  return Object.freeze({
    reset: () => {
      label = 0;
      geometry = 0;
    },
    snapshot: () => Object.freeze({ label, geometry }),
  });
}

function setTabSelection(
  trigger: Element,
  panel: Element,
  selected: boolean,
): void {
  trigger.setAttribute('aria-selected', String(selected));
  trigger.setAttribute('aria-expanded', String(selected));
  if (selected) panel.removeAttribute('hidden');
  else panel.setAttribute('hidden', '');
}

function mutationAttributeRecord(
  target: Element,
  attributeName: string,
): MutationRecord {
  return {
    type: 'attributes',
    target,
    attributeName,
  } as unknown as MutationRecord;
}

function lastUpsertDescriptor(
  messages: readonly unknown[],
): SourceImageDescriptor | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const candidate = messages[index] as {
      readonly kind?: unknown;
      readonly change?: {
        readonly kind?: unknown;
        readonly descriptor?: unknown;
      };
    };
    if (
      candidate.kind === 'simul:image-source-v2:change' &&
      candidate.change?.kind === 'upsert'
    ) return candidate.change.descriptor as SourceImageDescriptor;
  }
  return undefined;
}

function lastUpsertDescriptorForNode(
  messages: readonly unknown[],
  nodeId: number,
): SourceImageDescriptor | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const candidate = messages[index] as {
      readonly kind?: unknown;
      readonly change?: {
        readonly kind?: unknown;
        readonly descriptor?: SourceImageDescriptor;
      };
    };
    if (
      candidate.kind === 'simul:image-source-v2:change' &&
      candidate.change?.kind === 'upsert' &&
      candidate.change.descriptor?.nodeId === nodeId
    ) return candidate.change.descriptor;
  }
  return undefined;
}

class FakeImageSourcePort {
  readonly messages: unknown[] = [];
  readonly onMessage = new FakeEvent<(message: unknown) => void>();
  readonly onDisconnect = new FakeEvent<() => void>();

  constructor(readonly name: string) {}

  postMessage(message: unknown): void {
    this.messages.push(message);
  }

  disconnect(): void {}

  emitMessage(message: unknown): void {
    this.onMessage.emit(message);
  }
}

class FakeEvent<T extends (...args: never[]) => void> {
  readonly #listeners = new Set<T>();

  addListener(listener: T): void {
    this.#listeners.add(listener);
  }

  removeListener(listener: T): void {
    this.#listeners.delete(listener);
  }

  emit(...args: Parameters<T>): void {
    for (const listener of this.#listeners) listener(...args);
  }
}

/** What `matchMedia()` gives: the listeners of its `change`. */
class FakeMediaQueryList {
  matches = false;
  readonly #listeners = new Set<() => void>();

  addEventListener(type: string, listener: () => void): void {
    if (type === 'change') this.#listeners.add(listener);
  }

  removeEventListener(type: string, listener: () => void): void {
    if (type === 'change') this.#listeners.delete(listener);
  }

  listeners(): number {
    return this.#listeners.size;
  }

  change(): void {
    this.matches = !this.matches;
    for (const listener of [...this.#listeners]) listener();
  }
}

/** `requestAnimationFrame` and timers of a window, fired by the test. */
class FakePaintClock {
  readonly #frames: (() => void)[] = [];
  readonly #timers = new Map<number, { readonly callback: () => void; readonly milliseconds: number }>();
  #handle = 0;
  #requested = 0;

  readonly requestAnimationFrame = (callback: () => void): number => {
    this.#requested += 1;
    this.#frames.push(callback);
    return this.#requested;
  };

  readonly setTimeout = (callback: () => void, milliseconds: number): number => {
    this.#handle += 1;
    this.#timers.set(this.#handle, { callback, milliseconds });
    return this.#handle;
  };

  readonly clearTimeout = (handle: number): void => {
    this.#timers.delete(handle);
  };

  /** One frame: the callbacks requested before it. */
  frame(): void {
    for (const callback of this.#frames.splice(0)) callback();
  }

  /** The waiting timers' delays. */
  timers(): number[] {
    return [...this.#timers.values()].map(({ milliseconds }) => milliseconds);
  }

  /** Fires every waiting timer. */
  timeout(): void {
    for (const [handle, { callback }] of [...this.#timers]) {
      this.#timers.delete(handle);
      callback();
    }
  }

  requested(): number {
    return this.#requested;
  }
}

/** `window.visualViewport`: a scale, and the listeners of its events. */
class FakeVisualViewport {
  scale = 1;
  offsetLeft = 0;
  offsetTop = 0;
  readonly #listeners = new Map<string, Set<() => void>>();

  addEventListener(type: string, listener: () => void): void {
    const listeners = this.#listeners.get(type) ?? new Set();
    listeners.add(listener);
    this.#listeners.set(type, listeners);
  }

  removeEventListener(type: string, listener: () => void): void {
    this.#listeners.get(type)?.delete(listener);
    if (this.#listeners.get(type)?.size === 0) this.#listeners.delete(type);
  }

  listenerTypes(): string[] {
    return [...this.#listeners.keys()];
  }

  /** A pinch step: the new scale, then the event Chrome fires for it. */
  resizeTo(scale: number): void {
    this.scale = scale;
    for (const listener of [...(this.#listeners.get('resize') ?? [])]) listener();
  }
}

class NoopElementObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

class ImmediateIntersectionObserver {
  constructor(
    private readonly callback: (
      entries: readonly IntersectionObserverEntry[],
    ) => void,
  ) {}

  observe(target: Element): void {
    this.callback([{
      target,
      isIntersecting: true,
    } as IntersectionObserverEntry]);
  }

  unobserve(): void {}
  disconnect(): void {}
}

class NoopMutationObserver {
  callback: (records: readonly MutationRecord[]) => void = () => undefined;
  observe(): void {}
  disconnect(): void {}

  trigger(records: readonly MutationRecord[]): void {
    this.callback(records);
  }
}
