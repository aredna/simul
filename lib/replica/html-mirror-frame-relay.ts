/**
 * The panel's side of another site's frame (D246): runs the reader in the
 * page's own frames when the page's reader asks, and hands what each frame
 * reads to the page's reader, with the frame's token. See
 * `html-mirror-frame.ts`.
 */
import {
  MAX_HTML_MIRROR_FRAMES,
  createHtmlMirrorFramePortName,
  probeHtmlMirrorChildFrame,
  readHtmlMirrorFrameContent,
  type HtmlMirrorFrameControllerMessage,
  type HtmlMirrorFrameStart,
} from './html-mirror-frame';
import type { HtmlMirrorLimitSettings } from './html-mirror-limits';
import type { SelectableReplicaFidelityPolicy } from './fidelity-policy';
import { acknowledgePortDisconnect } from '../port-disconnect';

/** A frame whose document went is looked for again after this long. */
const FRAME_LOOK_AGAIN_MS = 1_000;

export interface HtmlMirrorFrameRelayEnvironment {
  readonly tabId: number;
  readonly sessionId: string;
  readonly fidelityPolicy: SelectableReplicaFidelityPolicy;
  readonly limits: HtmlMirrorLimitSettings;
  readonly showEverything: boolean;
  /** To the page's reader. */
  readonly post: (message: HtmlMirrorFrameControllerMessage) => void;
  /** The frames of the page: their documents, and whether each is one of its own. */
  readonly listFrames?: (tabId: number) => Promise<readonly {
    readonly frameId: number;
    readonly documentId?: string;
    readonly result?: unknown;
  }[]>;
  readonly injectReader?: (tabId: number, documentId: string) => Promise<void>;
  readonly connect?: (
    tabId: number,
    frameId: number,
    documentId: string,
    name: string,
  ) => Browser.runtime.Port;
  readonly setTimer?: (callback: () => void, milliseconds: number) => unknown;
  readonly clearTimer?: (handle: unknown) => void;
}

export class HtmlMirrorFrameRelay {
  readonly #ports = new Map<string, {
    readonly port: Browser.runtime.Port;
    token?: string;
  }>();
  /** The frames whose reader is being started. */
  readonly #starting = new Set<string>();
  #looking = false;
  #lookAgain = false;
  #lookTimer: unknown;
  #disposed = false;

  constructor(private readonly environment: HtmlMirrorFrameRelayEnvironment) {}

  /** Runs the reader in each of the page's frames it does not run in yet. */
  look(): void {
    if (this.#disposed) return;
    if (this.#looking) {
      this.#lookAgain = true;
      return;
    }
    this.#looking = true;
    void this.#look().finally(() => {
      this.#looking = false;
      if (this.#lookAgain && !this.#disposed) {
        this.#lookAgain = false;
        this.look();
      }
    });
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    if (this.#lookTimer !== undefined) {
      if (this.environment.clearTimer) this.environment.clearTimer(this.#lookTimer);
      else clearTimeout(this.#lookTimer as ReturnType<typeof setTimeout>);
    }
    for (const { port } of this.#ports.values()) {
      try {
        port.disconnect();
      } catch {
        // Already gone with its frame.
      }
    }
    this.#ports.clear();
  }

  async #look(): Promise<void> {
    const { tabId } = this.environment;
    let frames: Awaited<ReturnType<NonNullable<HtmlMirrorFrameRelayEnvironment['listFrames']>>>;
    try {
      frames = await (this.environment.listFrames ?? listChromeFrames)(tabId);
    } catch {
      return;
    }
    for (const frame of frames) {
      if (
        this.#disposed ||
        this.#ports.size + this.#starting.size >= MAX_HTML_MIRROR_FRAMES
      ) break;
      const documentId = frame.documentId;
      if (
        frame.frameId === 0 || frame.result !== true ||
        typeof documentId !== 'string' ||
        this.#ports.has(documentId) || this.#starting.has(documentId)
      ) continue;
      // Each by itself: a frame that takes long to load, and no reader until
      // then, keeps none of the others blank (D250).
      this.#starting.add(documentId);
      void this.#start(frame.frameId, documentId);
    }
    if (frames.some(({ documentId }) =>
      typeof documentId === 'string' && this.#ports.has(documentId))) this.#postReady();
  }

  /** Runs the reader in one frame, and starts it. */
  async #start(frameId: number, documentId: string): Promise<void> {
    const { tabId } = this.environment;
    try {
      await (this.environment.injectReader ?? injectChromeReader)(tabId, documentId);
      if (this.#disposed) return;
      const port = (this.environment.connect ?? connectChromeFrame)(
        tabId,
        frameId,
        documentId,
        createHtmlMirrorFramePortName(this.environment.sessionId),
      );
      const entry: { readonly port: Browser.runtime.Port; token?: string } = { port };
      this.#ports.set(documentId, entry);
      port.onMessage.addListener((input: unknown) => {
        const content = readHtmlMirrorFrameContent(input);
        if (this.#disposed || this.#ports.get(documentId) !== entry) return;
        if (!content) {
          port.disconnect();
          this.#forget(documentId, entry);
          return;
        }
        entry.token = content.token;
        this.#post({
          protocolVersion: 2,
          kind: 'simul:html-mirror-v2:frame-content',
          sessionId: this.environment.sessionId,
          token: content.token,
          graph: content.graph,
        });
      });
      port.onDisconnect.addListener(() => {
        acknowledgePortDisconnect();
        this.#forget(documentId, entry);
      });
      const start: HtmlMirrorFrameStart = {
        kind: 'simul:html-mirror-frame-v1:start',
        fidelityPolicy: this.environment.fidelityPolicy,
        limits: this.environment.limits,
        showEverything: this.environment.showEverything,
      };
      port.postMessage(start);
      this.#postReady();
    } catch {
      // A frame that went, or takes no reader, stays blank.
    } finally {
      this.#starting.delete(documentId);
    }
  }

  /**
   * A frame's reader listens for its token before the page's reader posts
   * it: the reader is injected before this.
   */
  #postReady(): void {
    this.#post({
      protocolVersion: 2,
      kind: 'simul:html-mirror-v2:frames-ready',
      sessionId: this.environment.sessionId,
    });
  }

  /** A frame's document went: its box is blank, and its frame is looked at again. */
  #forget(documentId: string, entry: { readonly port: Browser.runtime.Port; token?: string }): void {
    if (this.#disposed || this.#ports.get(documentId) !== entry) return;
    this.#ports.delete(documentId);
    if (entry.token) {
      this.#post({
        protocolVersion: 2,
        kind: 'simul:html-mirror-v2:frame-content',
        sessionId: this.environment.sessionId,
        token: entry.token,
        graph: null,
      });
    }
    if (this.#lookTimer !== undefined) return;
    const lookAgain = (): void => {
      this.#lookTimer = undefined;
      this.look();
    };
    this.#lookTimer = this.environment.setTimer
      ? this.environment.setTimer(lookAgain, FRAME_LOOK_AGAIN_MS)
      : setTimeout(lookAgain, FRAME_LOOK_AGAIN_MS);
  }

  #post(message: HtmlMirrorFrameControllerMessage): void {
    if (this.#disposed) return;
    try {
      this.environment.post(message);
    } catch {
      this.dispose();
    }
  }
}

async function listChromeFrames(tabId: number) {
  return browser.scripting.executeScript({
    target: { tabId, allFrames: true },
    // A frame still loading answers too, and holds up no other (D250).
    injectImmediately: true,
    func: probeHtmlMirrorChildFrame,
  });
}

async function injectChromeReader(tabId: number, documentId: string): Promise<void> {
  await browser.scripting.executeScript({
    target: { tabId, documentIds: [documentId] },
    files: ['/page-mirror.js'],
  });
}

function connectChromeFrame(
  tabId: number,
  frameId: number,
  documentId: string,
  name: string,
): Browser.runtime.Port {
  return browser.tabs.connect(tabId, { frameId, documentId, name });
}
