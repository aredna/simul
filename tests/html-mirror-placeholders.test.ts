import { parseHTML } from 'linkedom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { HTML_MIRROR_FRAME_TOKEN_KEY } from '../lib/replica/html-mirror-frame';
import {
  createHtmlMirrorAck,
  createHtmlMirrorCheckpointRequest,
  createHtmlMirrorPortName,
  createHtmlMirrorStart,
  decodeHtmlMirrorWireMessage,
  type HtmlMirrorCheckpoint,
  type HtmlMirrorPatchBatch,
} from '../lib/replica/html-mirror-protocol';
import {
  HtmlMirrorSourceSession,
  WeakNodeIdRegistry,
} from '../lib/replica/html-mirror-source';
import { createReplicaIdentity } from '../lib/replica/replica-identity';

beforeEach(() => {
  const { window } = parseHTML('<html><body></body></html>');
  Object.assign(globalThis, { Node: window.Node, Element: window.Element, Text: window.Text });
});

describe('what the mirror holds a placeholder of (D250)', () => {
  it.each([
    ['a frame with text in it', '<iframe id="x" src="https://a.test/">\n</iframe>'],
    ['an object', '<object id="x" data="a.svg"><p>fallback</p></object>'],
    ['an audio player', '<audio id="x" controls>No audio.</audio>'],
    ['a template for scripts off', '<noscript id="x">No script</noscript>'],
  ])('is shown and hidden without a read of the whole page: %s', (_, markup) => {
    const page = createPage(`<p>before</p>${markup}<p>after</p>`);
    const x = page.document.querySelector('#x')!;
    if (x.localName === 'iframe') x.appendChild(page.document.createTextNode('\n'));
    let hidden = false;
    page.layOut((element) => element === x && hidden);
    const mirror = openMirror(page, 'session-a');
    mirror.start();
    hidden = true;
    mirror.attribute(x, 'class');
    hidden = false;
    mirror.attribute(x, 'class');
    expect(mirror.errors()).toEqual([]);
    expect(mirror.checkpoints()).toHaveLength(1);
  });

  it.each([
    ['a frame', '<iframe id="x" src="https://a.test/"></iframe>'],
    ['a password field', '<input id="x" type="password">'],
  ])('may be animated to a value that stays: %s', (_, markup) => {
    const page = createPage(`<p id="p">before</p>${markup}`);
    page.layOut(() => false);
    let animations: unknown[] = [];
    Object.defineProperty(page.document, 'getAnimations', {
      configurable: true,
      value: () => animations,
    });
    const mirror = openMirror(page, 'session-a');
    mirror.start();
    animations = [{
      playState: 'finished',
      effect: {
        target: page.document.querySelector('#x'),
        getKeyframes: () => [{ computedOffset: 1, opacity: '0.5', composite: 'auto' }],
        getComputedTiming: () => ({ progress: 1 }),
      },
    }];
    mirror.attribute(page.document.querySelector('#p')!, 'title');
    expect(mirror.errors()).toEqual([]);
    expect(mirror.patches().length).toBeGreaterThan(0);
    expect(mirror.checkpoints()).toHaveLength(1);
  });

  it('goes with what a component\'s slot shows', () => {
    const page = createPage(
      '<x-dialog id="host"><p>dialog text</p><script type="application/json">{}</script>' +
      '<input type="password"></x-dialog><p>after</p>',
    );
    const host = page.document.querySelector('#host')!;
    const root = host.attachShadow({ mode: 'open' });
    Object.defineProperty(root, 'mode', { value: 'open' });
    Object.defineProperty(root, 'isConnected', { get: () => host.isConnected });
    root.innerHTML = '<div id="box"><slot></slot></div>';
    const box = root.querySelector('#box')!;
    const slot = root.querySelector('slot')!;
    Object.defineProperty(slot, 'assignedNodes', { configurable: true, value: () => [...host.childNodes] });
    for (const child of host.childNodes) {
      Object.defineProperty(child, 'assignedSlot', { configurable: true, value: slot });
    }
    let open = false;
    page.layOut(
      (element) => !open && (root.contains(element) || (element !== host && host.contains(element))),
      (element) => element === box && !open,
      [...root.querySelectorAll('*')],
    );
    const mirror = openMirror(page, 'session-a');
    mirror.start();
    expect(JSON.stringify(mirror.checkpoints())).not.toContain('dialog text');
    open = true;
    mirror.attribute(box, 'class');
    expect(mirror.errors()).toEqual([]);
    expect(JSON.stringify(mirror.patches())).toContain('dialog text');
    expect(mirror.checkpoints()).toHaveLength(1);
  });

  it('has the size it has once the panel it stands in is shown', () => {
    const page = createPage(
      '<div id="panel"><h2 title="a">Panel</h2><ul><li><b></b></li><li><b></b></li></ul>' +
      '<iframe id="x" src="https://a.test/"></iframe><p>under the frame</p></div><p>after</p>',
    );
    const panel = page.document.querySelector('#panel')!;
    let open = false;
    page.layOut(
      (element) => panel.contains(element) && !open,
      (element) => element === panel && !open,
    );
    page.size('#x', () => open ? [300, 200] : [0, 0]);
    const mirror = openMirror(page, 'session-a');
    mirror.start();
    expect(JSON.stringify(mirror.checkpoints())).not.toContain('heldBox');
    open = true;
    mirror.attribute(panel, 'class');
    expect(mirror.errors()).toEqual([]);
    expect(JSON.stringify(mirror.patches())).toContain('"heldBox":{"width":300,"height":200');
  });

  it('has the size of its layout, which a transform does not change', () => {
    const page = createPage('<iframe id="x" src="https://a.test/"></iframe><iframe id="y" src="https://b.test/"></iframe>');
    page.layOut(() => false);
    // Drawn at half its size, inside `transform: scale(0.5)`.
    page.size('#x', () => [150, 100]);
    page.size('#y', () => [300.5, 99.75]);
    for (const [selector, width, height] of [['#x', 300, 200], ['#y', 301, 100]] as const) {
      const element = page.document.querySelector(selector)!;
      Object.defineProperty(element, 'offsetWidth', { value: width });
      Object.defineProperty(element, 'offsetHeight', { value: height });
    }
    const mirror = openMirror(page, 'session-a');
    mirror.start();
    const text = JSON.stringify(mirror.checkpoints());
    expect(text).toContain('"heldBox":{"width":300,"height":200');
    expect(text).toContain('"heldBox":{"width":300.5,"height":99.75');
  });
});

describe('a frame of another site drawn in its box (D246, D250)', () => {
  it('stays drawn, and its own changes read nothing again, after the page is read whole', () => {
    const page = createPage('<p>before</p><iframe id="x" src="https://a.test/"></iframe><p>after</p>');
    const x = page.document.querySelector('#x')!;
    page.layOut(() => false);
    const posts = page.frame('#x');
    const mirror = openMirror(page, 'session-a');
    mirror.start();
    mirror.drawFrame(posts, 'Sign in');
    expect(JSON.stringify(mirror.patches().at(-1))).toContain('Sign in');
    mirror.recover();
    expect(JSON.stringify(mirror.checkpoints().at(-1))).toContain('Sign in');
    expect(mirror.checkpoints()).toHaveLength(2);
    for (const height of [60, 70, 80]) {
      x.setAttribute('style', `height:${height}px`);
      mirror.attribute(x, 'style');
    }
    expect(mirror.errors()).toEqual([]);
    expect(mirror.checkpoints()).toHaveLength(2);
  });

  it('is drawn in each of two mirrors of the tab, and stays in one when the other closes', () => {
    const page = createPage('<p>before</p><iframe id="x" src="https://a.test/"></iframe><p id="after">after</p>');
    page.layOut(() => false);
    const posts = page.frame('#x');
    const a = openMirror(page, 'session-a');
    a.start();
    const tokenA = a.drawFrame(posts, 'Version 1');
    const b = openMirror(page, 'session-b');
    b.start();
    const tokenB = b.drawFrame(posts, 'Version 1');
    expect(tokenA).not.toBe(tokenB);
    a.content(tokenA, 'Version 2');
    b.content(tokenB, 'Version 2');
    for (const mirror of [a, b]) {
      expect(JSON.stringify(mirror.patches().at(-1))).toContain('Version 2');
    }
    // One mirror's read is not the other's: the frame it does not hold is blank.
    b.port.disconnectFromPanel();
    a.recover();
    expect(JSON.stringify(a.checkpoints().at(-1))).toContain('Version 2');
    a.content(tokenA, 'Version 3');
    expect(JSON.stringify(a.patches().at(-1))).toContain('Version 3');
    expect(a.errors()).toEqual([]);
  });

  it('is asked for at once when it is new, not after the wait of another frame', () => {
    const page = createPage('<iframe id="x" src="https://a.test/"></iframe>');
    page.layOut(() => false);
    page.frame('#x');
    const mirror = openMirror(page, 'session-a');
    mirror.start();
    // The frame stays blank, so the waits grow.
    for (const wait of [0, 1_000, 2_000]) mirror.runTimers((delay) => delay === wait, 1);
    expect(mirror.timers.map(({ delay }) => delay)).toContain(4_000);
    const added = page.document.createElement('iframe');
    added.setAttribute('src', 'https://b.test/');
    added.id = 'new';
    page.document.querySelector('main')!.append(added);
    page.size('#new', () => [300, 44]);
    mirror.child(page.document.querySelector('main')!, added);
    const delays = mirror.timers.map(({ delay }) => delay);
    expect(delays).toContain(0);
    expect(delays).not.toContain(4_000);
  });
});

function createPage(markup: string) {
  const { document, window } = parseHTML(
    `<!doctype html><html><head></head><body><main>${markup}</main></body></html>`,
  );
  Object.defineProperty(window, 'top', { configurable: true, value: window });
  Object.defineProperty(document, 'baseURI', { configurable: true, value: 'https://example.test/' });
  for (const element of document.querySelectorAll('*')) {
    Object.defineProperty(element, 'baseURI', { configurable: true, value: 'https://example.test/' });
  }
  const size = (selector: string, read: () => readonly [number, number]) => {
    Object.defineProperty(document.querySelector(selector)!, 'getBoundingClientRect', {
      configurable: true,
      value: () => {
        const [width, height] = read();
        return { left: 0, top: 0, width, height, right: width, bottom: height };
      },
    });
  };
  return {
    document,
    window: window as unknown as Window,
    registry: new WeakNodeIdRegistry(),
    size,
    /** What has no box, and what is `display: none` itself; a frame is 300 by 44. */
    layOut(
      noBox: (element: Element) => boolean,
      notDisplayed: (element: Element) => boolean = noBox,
      more: readonly Element[] = [],
    ) {
      for (const element of [...document.querySelectorAll('*'), ...more]) {
        Object.defineProperty(element, 'getClientRects', {
          configurable: true,
          value: () => {
            const rects = noBox(element)
              ? []
              : [{ left: 0, top: 0, right: 100, bottom: 50, width: 100, height: 50 }];
            return Object.assign(rects, { item: (index: number) => rects[index] ?? null });
          },
        });
      }
      for (const frame of document.querySelectorAll('iframe')) size(`#${frame.id}`, () => [300, 44]);
      Object.defineProperty(window, 'getComputedStyle', {
        configurable: true,
        value: (element: Element) => ({
          display: notDisplayed(element) ? 'none' : 'block',
          position: 'static',
          visibility: 'visible',
          opacity: '1',
          backgroundColor: 'rgba(0, 0, 0, 0)',
          overflowX: 'visible',
          overflowY: 'visible',
          getPropertyValue: (name: string) =>
            name === 'float' ? 'none' : name.startsWith('margin-') ? '0px' : '',
        }),
      });
    },
    frame(selector: string) {
      const postMessage = vi.fn();
      Object.defineProperty(document.querySelector(selector)!, 'contentWindow', {
        configurable: true,
        value: { postMessage },
      });
      return postMessage;
    },
  };
}

function openMirror(page: ReturnType<typeof createPage>, sessionId: string) {
  const identity = createReplicaIdentity({
    sessionId, pageEpoch: 1, generation: 1, documentId: 'document-1', frameId: 0, sequence: 0,
  });
  const port = new FakePort(createHtmlMirrorPortName(sessionId));
  const frames: Array<() => void> = [];
  const timers: Array<{ readonly callback: () => void; readonly delay: number }> = [];
  let mutated!: MutationCallback;
  new HtmlMirrorSourceSession({
    port: port as unknown as Browser.runtime.Port,
    document: page.document,
    window: page.window,
    registry: page.registry,
    now: () => 1,
    createMutationObserver: (callback) => {
      mutated = callback;
      return { observe: () => undefined, disconnect: () => undefined };
    },
    scheduleFrame: (callback) => {
      frames.push(callback as () => void);
      return callback;
    },
    cancelFrame: (handle) => {
      const index = frames.indexOf(handle as () => void);
      if (index >= 0) frames.splice(index, 1);
    },
    setTimer: (callback, delay) => {
      const timer = { callback, delay };
      timers.push(timer);
      return timer;
    },
    clearTimer: (handle) => {
      const index = timers.indexOf(handle as typeof timers[number]);
      if (index >= 0) timers.splice(index, 1);
    },
  } as ConstructorParameters<typeof HtmlMirrorSourceSession>[0]);
  const of = <T>(kind: string): T[] => port.posts.filter((message) =>
    (message as { kind?: string }).kind === `simul:html-mirror-v2:${kind}`) as T[];
  const patches = () => of<HtmlMirrorPatchBatch>('patch');
  const checkpoints = () => of<HtmlMirrorCheckpoint>('checkpoint');
  const acknowledge = () => {
    const last = [...patches(), ...checkpoints()]
      .sort((one, other) => one.identity.sequence - other.identity.sequence).at(-1)!;
    port.emit(createHtmlMirrorAck(identity, last.identity.sequence));
  };
  const flush = () => {
    for (let turn = 0; frames.length > 0 && turn < 20; turn += 1) frames.shift()!();
    acknowledge();
  };
  const message = (body: object) => port.emit({ protocolVersion: 2, sessionId, ...body });
  const mutate = (record: object) => {
    mutated([record as MutationRecord], {} as MutationObserver);
    flush();
  };
  const api = {
    port,
    timers,
    patches,
    checkpoints,
    errors: () => of<{ readonly code: string }>('error').map(({ code }) => code),
    start: () => {
      port.emit(createHtmlMirrorStart(identity, 'conservative'));
      acknowledge();
    },
    recover: () => {
      const sequence = Math.max(
        ...[...patches(), ...checkpoints()].map(({ identity: { sequence: at } }) => at),
      );
      port.emit(createHtmlMirrorCheckpointRequest(identity, sequence));
      flush();
    },
    runTimers: (wanted: (delay: number) => boolean, most = 40) => {
      for (let turn = 0; turn < most; turn += 1) {
        const index = timers.findIndex(({ delay }) => wanted(delay));
        if (index < 0) return;
        timers.splice(index, 1)[0]!.callback();
      }
    },
    attribute: (target: Element, attributeName: string) =>
      mutate({ type: 'attributes', target, attributeName }),
    child: (target: Element, added: Element) =>
      mutate({ type: 'childList', target, addedNodes: [added], removedNodes: [] }),
    content: (token: string, text: string) => {
      message({ kind: 'simul:html-mirror-v2:frame-content', token, graph: frameGraph(text) });
      flush();
    },
    /** The panel's answer and the frame's reading; the frame's token. */
    drawFrame: (posts: ReturnType<typeof vi.fn>, text: string): string => {
      for (let turn = 0; turn < 40 && of('frames').length === 0 && timers.length > 0; turn += 1) {
        timers.shift()!.callback();
      }
      message({ kind: 'simul:html-mirror-v2:frames-ready' });
      const token = (posts.mock.calls.at(-1)![0] as Record<string, string>)[HTML_MIRROR_FRAME_TOKEN_KEY]!;
      api.content(token, text);
      return token;
    },
  };
  return api;
}

function frameGraph(text: string) {
  const element = (id: number, tagName: string, children: object[] = []) => ({
    kind: 'element', id, namespace: 'html', tagName, attributes: [], children,
  });
  return {
    root: element(1, 'html', [
      element(2, 'head'),
      element(3, 'body', [element(4, 'div', [{ kind: 'text', id: 5, text, translatable: true }])]),
    ]),
    adoptedStyleSheets: [],
  };
}

class FakePort {
  readonly posts: unknown[] = [];
  readonly #message = new Set<(input: unknown) => void>();
  readonly #disconnect = new Set<() => void>();
  readonly onMessage = {
    addListener: (listener: (input: unknown) => void) => this.#message.add(listener),
    removeListener: (listener: (input: unknown) => void) => this.#message.delete(listener),
  };
  readonly onDisconnect = {
    addListener: (listener: () => void) => this.#disconnect.add(listener),
    removeListener: (listener: () => void) => this.#disconnect.delete(listener),
  };

  constructor(readonly name: string) {}

  postMessage(message: unknown): void {
    this.posts.push(decodeHtmlMirrorWireMessage(message));
  }

  disconnect(): void {}

  emit(message: unknown): void {
    for (const listener of [...this.#message]) listener(message);
  }

  disconnectFromPanel(): void {
    for (const listener of [...this.#disconnect]) listener();
  }
}
