import { parseHTML } from 'linkedom';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  FULL_VISIBLE_REPLICA_READ_SCOPE,
  PAGE_ONLY_REPLICA_READ_SCOPE,
  STANDARD_REPLICA_READ_SCOPE,
} from '../lib/replica/read-scope-policy';
import {
  MAX_SEMANTIC_SOURCE_RECORDS,
  createSemanticSourceAck,
  createSemanticSourcePortName,
  createSemanticSourceStart,
  SEMANTIC_PAGE_EDITOR_MARK,
  semanticSourceProofSignature,
  type SemanticSourceBatch,
} from '../lib/replica/semantic-source-protocol';
import {
  SemanticSourceSession,
  noteSemanticSourceStyleSheetChange,
  eagerlyClassifySourceDocumentSecrets,
  rememberSourceEventSecret,
  rememberSourceMutationSecrets,
  type SemanticSourcePort,
} from '../lib/replica/semantic-source-session';
import { SemanticSourceReceiver } from '../lib/replica/semantic-source-receiver';
import { noteSourceEditingTarget } from '../lib/replica/html-mirror-sanitizer';
import { StickySourceSecretClassifier } from '../lib/replica/source-secret-classifier';
import { hasSourceCredentialSecretAncestor } from '../lib/replica/source-privacy-policy';
import type { ReplicaSourceDocumentIdentity } from '../lib/replica/source-identity';
import {
  installSourceShadowRootReader,
  probeSourceShadowRoot,
} from '../lib/replica/source-shadow-root';
import { closedRootReader } from './support/closed-shadow-roots';
import {
  sourceSheetsMayClassify,
  styleSheetTextClassifies,
} from '../lib/replica/style-sheet-reach';
import { wholeSemanticBatch } from './support/semantic-batches';
import { DOCUMENT_NAMES, nameOnDocument } from './support/named-document';

const identity: ReplicaSourceDocumentIdentity = {
  sessionId: 'semantic-source-session',
  pageEpoch: 2,
  generation: 2,
  documentId: 'semantic-source-document',
  frameId: 0,
};

describe('semantic source session', () => {
  it('classifies before value access and keeps credential classification sticky', () => {
    const { document, window } = parseHTML(
      '<html><body><input id="safe" type="text"><input id="secret" type="password"></body></html>',
    );
    const safe = document.querySelector<HTMLInputElement>('#safe')!;
    const secret = document.querySelector<HTMLInputElement>('#secret')!;
    safe.value = 'visible draft';
    // The password's value is read only for its length (D91), after the
    // field is classified; the characters never reach a message.
    let secretReads = 0;
    Object.defineProperty(secret, 'value', {
      configurable: true,
      get: () => {
        secretReads += 1;
        return 'hunter22';
      },
      set: () => undefined,
    });
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(port, document, window);

    port.emit(createSemanticSourceStart(
      'isolated-html',
      identity,
      FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));

    const first = port.messages[0]!;
    expect(first.records.map((record) => record.text)).toContain('visible draft');
    expect(first.records.some((record) => record.nodeId === nodeId(secret)))
      .toBe(false);
    expect(first.proofs.filter((proof) =>
      'nodeId' in proof && proof.nodeId === nodeId(secret))).toEqual([
      expect.objectContaining({ kind: 'masked-length', length: 8 }),
    ]);
    expect(JSON.stringify(port.messages)).not.toContain('hunter22');
    const readsBeforeTypeChange = secretReads;

    secret.setAttribute('type', 'text');
    port.emit(createSemanticSourceAck(
      identity,
      first.policyFingerprint,
      first.sequence,
    ));
    session.refresh();
    const second = port.messages.at(-1)!;
    expect(second.records.some((record) => record.nodeId === nodeId(secret)))
      .toBe(false);
    // Still a credential (sticky), but no longer drawn as dots: unread.
    expect(second.proofs.some((proof) =>
      'nodeId' in proof && proof.nodeId === nodeId(secret))).toBe(false);
    expect(secretReads).toBe(readsBeforeTypeChange);
    session.dispose();
  });

  it('sends only the length of a credential field, and follows typing (D91)', () => {
    const { document, window } = parseHTML(
      '<html><body><input id="card" type="text" autocomplete="cc-number">' +
      '<input id="code" type="number" autocomplete="one-time-code">' +
      '<section autocomplete="one-time-code"><input id="inner" type="password"></section>' +
      '<input id="plain" type="text"></body></html>',
    );
    const card = document.querySelector<HTMLInputElement>('#card')!;
    const code = document.querySelector<HTMLInputElement>('#code')!;
    const inner = document.querySelector<HTMLInputElement>('#inner')!;
    card.value = '4111111111111111';
    code.value = '123456';
    inner.value = 'region secret';
    document.querySelector<HTMLInputElement>('#plain')!.value = 'plain draft';
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(port, document, window);
    port.emit(createSemanticSourceStart(
      'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));

    const first = port.messages[0]!;
    // A number field cannot hold dots, and a field inside a credential region
    // is not drawn at all, so neither sends a length.
    expect(first.proofs.filter((proof) => proof.kind === 'masked-length'))
      .toEqual([expect.objectContaining({
        nodeId: nodeId(card), length: 16, revision: 1, gate: 'formValues',
      })]);
    expect(first.records.map((record) => record.text)).toEqual(['plain draft']);
    const sent = JSON.stringify(port.messages);
    for (const secret of ['4111', '123456', 'region secret']) {
      expect(sent).not.toContain(secret);
    }

    card.value = '41111';
    port.emit(createSemanticSourceAck(
      identity, first.policyFingerprint, first.sequence,
    ));
    session.refresh();
    expect(port.messages.at(-1)!.proofs.filter(
      (proof) => proof.kind === 'masked-length',
    )).toEqual([expect.objectContaining({ length: 5, revision: 2 })]);
    session.dispose();
  });

  it('reads no credential length without the form-values setting (D91)', () => {
    const { document, window } = parseHTML(
      '<html><body><input id="pw" type="password"></body></html>',
    );
    const password = document.querySelector<HTMLInputElement>('#pw')!;
    let reads = 0;
    Object.defineProperty(password, 'value', {
      configurable: true,
      get: () => {
        reads += 1;
        return 'hunter22';
      },
    });
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(port, document, window);
    port.emit(createSemanticSourceStart(
      'isolated-html', identity, PAGE_ONLY_REPLICA_READ_SCOPE,
    ));
    expect(port.messages.flatMap((message) => message.proofs)).toEqual([]);
    expect(reads).toBe(0);
    session.dispose();
  });

  it('remembers same-task computed masking from synchronous edit events', () => {
    const { document } = parseHTML(
      '<html><body><div id="draft" contenteditable="true">public</div></body></html>',
    );
    const draft = document.querySelector('#draft')!;
    const classifier = new StickySourceSecretClassifier();
    const sourceWindow = {
      getComputedStyle: (element: Element) => ({
        getPropertyValue: (name: string) =>
          name === '-webkit-text-security' && element.classList.contains('masked')
            ? 'disc'
            : 'none',
      }),
    } as unknown as Window;
    draft.classList.add('masked');
    rememberSourceEventSecret({
      target: draft,
      composedPath: () => [draft],
    } as unknown as Event, sourceWindow, classifier);
    draft.textContent = 'same-task secret';
    draft.classList.remove('masked');

    expect(hasSourceCredentialSecretAncestor(
      draft,
      classifier,
      sourceWindow,
    )).toBe(true);
  });

  it('wires synchronous edit classification before the deferred rescan', () => {
    const { document, window } = parseHTML(
      '<html><body><div id="draft" contenteditable="true">public</div></body></html>',
    );
    const draft = document.querySelector('#draft')!;
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(
      port,
      document,
      window,
      'isolated-html',
      undefined,
      (element) => ({
        display: 'block',
        visibility: 'visible',
        getPropertyValue: (name: string) =>
          name === '-webkit-text-security' && element.classList.contains('masked')
            ? 'disc'
            : 'none',
      }) as unknown as CSSStyleDeclaration,
    );
    port.emit(createSemanticSourceStart(
      'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));
    const first = port.messages[0]!;
    port.emit(createSemanticSourceAck(
      identity,
      first.policyFingerprint,
      first.sequence,
    ));

    draft.classList.add('masked');
    draft.textContent = 'same-task secret';
    draft.dispatchEvent(new window.Event('input', { bubbles: true }));
    draft.classList.remove('masked');

    expect(port.messages[1]!.records.some(
      ({ text }) => text === 'same-task secret',
    )).toBe(false);
    port.emit(createSemanticSourceAck(
      identity,
      port.messages[1]!.policyFingerprint,
      port.messages[1]!.sequence,
    ));
    session.refresh();
    expect(port.messages.at(-1)!.records.some(
      ({ text }) => text === 'same-task secret',
    )).toBe(false);
    session.dispose();
  });

  it('does not take a class change beside new content as masking (D75)', () => {
    const { document } = parseHTML(
      '<html><body><div id="draft" contenteditable="true">secret</div></body></html>',
    );
    const draft = document.querySelector('#draft')!;
    const classifier = new StickySourceSecretClassifier();
    const sourceWindow = {
      getComputedStyle: () => ({ getPropertyValue: () => 'none' }),
    } as unknown as Window;
    rememberSourceMutationSecrets([
      {
        type: 'attributes',
        target: draft,
        attributeName: 'class',
        oldValue: 'masked',
      } as unknown as MutationRecord,
      {
        type: 'childList',
        target: draft,
        addedNodes: [] as unknown as NodeList,
      } as unknown as MutationRecord,
    ], sourceWindow, classifier);

    expect(hasSourceCredentialSecretAncestor(
      draft,
      classifier,
      sourceWindow,
    )).toBe(false);
  });

  it('reads a value whose class flipped twice in one task (D75)', () => {
    const { document, window } = parseHTML(
      '<html><body><input id="otp" type="text"></body></html>',
    );
    const input = document.querySelector<HTMLInputElement>('#otp')!;
    const classifier = new StickySourceSecretClassifier();
    input.classList.add('is-focused');
    input.value = 'typed value';
    input.classList.remove('is-focused');
    rememberSourceMutationSecrets([
      {
        type: 'attributes',
        target: input,
        attributeName: 'class',
        oldValue: '',
      } as unknown as MutationRecord,
      {
        type: 'attributes',
        target: input,
        attributeName: 'class',
        oldValue: 'is-focused',
      } as unknown as MutationRecord,
    ], {
      getComputedStyle: () => ({ getPropertyValue: () => 'none' }),
    } as unknown as Window, classifier);
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(
      port,
      document,
      window,
      'isolated-html',
      classifier,
    );

    port.emit(createSemanticSourceStart(
      'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));

    expect(port.messages[0]!.records.some((record) =>
      record.nodeId === nodeId(input) && record.presentation === 'value' &&
      record.text === 'typed value')).toBe(true);
    session.dispose();
  });

  it('reads a newly added control whose class changed once (D75)', () => {
    const { document } = parseHTML('<html><body></body></html>');
    const input = document.createElement('input') as HTMLInputElement;
    input.type = 'text';
    input.className = 'is-new';
    document.body.append(input);
    input.className = '';
    const classifier = new StickySourceSecretClassifier();
    const sourceWindow = {
      getComputedStyle: () => ({ getPropertyValue: () => 'none' }),
    } as unknown as Window;

    rememberSourceMutationSecrets([
      {
        type: 'childList',
        target: document.body,
        addedNodes: [input] as unknown as NodeList,
      } as unknown as MutationRecord,
      {
        type: 'attributes',
        target: input,
        attributeName: 'class',
        oldValue: 'is-new',
      } as unknown as MutationRecord,
    ], sourceWindow, classifier);

    expect(hasSourceCredentialSecretAncestor(
      input,
      classifier,
      sourceWindow,
    )).toBe(false);
  });

  it('taints a subtree removed from a sticky secret target before public addition', () => {
    const { document } = parseHTML(`
      <html><body>
        <section id="secret" autocomplete="one-time-code">
          <input id="draft" type="text">
        </section>
        <main id="public"></main>
      </body></html>
    `);
    const secret = document.querySelector('#secret')!;
    const draft = document.querySelector<HTMLInputElement>('#draft')!;
    const publicTarget = document.querySelector('#public')!;
    const classifier = new StickySourceSecretClassifier();
    const sourceWindow = {
      getComputedStyle: () => ({ getPropertyValue: () => 'none' }),
    } as unknown as Window;
    expect(hasSourceCredentialSecretAncestor(
      secret,
      classifier,
      sourceWindow,
    )).toBe(true);
    expect(classifier.isSecret(draft)).toBe(false);

    publicTarget.append(draft);
    rememberSourceMutationSecrets([
      {
        type: 'childList',
        target: secret,
        addedNodes: [] as unknown as NodeList,
        removedNodes: [draft] as unknown as NodeList,
      } as unknown as MutationRecord,
      {
        type: 'childList',
        target: publicTarget,
        addedNodes: [draft] as unknown as NodeList,
        removedNodes: [] as unknown as NodeList,
      } as unknown as MutationRecord,
    ], sourceWindow, classifier);

    expect(hasSourceCredentialSecretAncestor(
      draft,
      classifier,
      sourceWindow,
    )).toBe(true);
  });

  it('primes secret descendants so public moves stay withheld across reconnects', () => {
    const { document, window } = parseHTML(`
      <html><body>
        <section autocomplete="webauthn">
          <input id="draft" type="text"><span id="secret-text">ancestor text credential</span>
        </section>
        <main id="public" contenteditable="true"></main>
      </body></html>
    `);
    const draft = document.querySelector<HTMLInputElement>('#draft')!;
    const secretText = document.querySelector('#secret-text')!.firstChild!;
    draft.value = 'ancestor credential';
    const classifier = new StickySourceSecretClassifier();
    const sourceWindow = {
      getComputedStyle: () => ({ getPropertyValue: () => 'none' }),
    } as unknown as Window;
    eagerlyClassifySourceDocumentSecrets(document, sourceWindow, classifier);
    document.querySelector('#public')!.append(draft, secretText);
    let valueReads = 0;
    let textReads = 0;
    Object.defineProperty(draft, 'value', {
      configurable: true,
      get: () => {
        valueReads += 1;
        throw new Error('primed secret descendants must not be read');
      },
    });
    Object.defineProperty(secretText, 'nodeValue', {
      configurable: true,
      get: () => {
        textReads += 1;
        throw new Error('primed secret Text must not be read');
      },
    });

    const bridge = 'isolated-html' as const;
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, bridge),
    );
    const session = createSession(
      port,
      document,
      window,
      bridge,
      classifier,
    );
    port.emit(createSemanticSourceStart(
      bridge, identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));
    expect(port.messages[0]!.records.some(
      ({ nodeId: recordNodeId }) =>
        recordNodeId === nodeId(draft) || recordNodeId === nodeId(secretText),
    )).toBe(false);
    session.dispose();
    expect(valueReads).toBe(0);
    expect(textReads).toBe(0);
  });

  it('does not turn ordinary dynamic class and text updates into credentials', () => {
    const { document } = parseHTML(
      '<html><body><div id="status">updated</div></body></html>',
    );
    const status = document.querySelector('#status')!;
    const classifier = new StickySourceSecretClassifier();
    const sourceWindow = {
      getComputedStyle: () => ({ getPropertyValue: () => 'none' }),
    } as unknown as Window;
    rememberSourceMutationSecrets([
      {
        type: 'attributes',
        target: status,
        attributeName: 'class',
        oldValue: 'loading',
      } as unknown as MutationRecord,
      {
        type: 'childList',
        target: status,
        addedNodes: [] as unknown as NodeList,
      } as unknown as MutationRecord,
    ], sourceWindow, classifier);

    expect(hasSourceCredentialSecretAncestor(
      status,
      classifier,
      sourceWindow,
    )).toBe(false);
  });

  it('coalesces mutations behind apply ACK and emits full-state removals', () => {
    const { document, window } = parseHTML(
      '<html><body><textarea id="draft">first</textarea></body></html>',
    );
    const draft = document.querySelector<HTMLTextAreaElement>('#draft')!;
    draft.value = 'first';
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(port, document, window, 'isolated-html');
    port.emit(createSemanticSourceStart(
      'isolated-html',
      identity,
      FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));
    const first = port.messages[0]!;

    draft.value = 'second';
    session.refresh();
    session.refresh();
    expect(port.messages).toHaveLength(1);

    port.emit(createSemanticSourceAck(
      identity,
      first.policyFingerprint,
      first.sequence,
    ));
    expect(port.messages).toHaveLength(2);
    expect(port.messages[1]!.records.map((record) => record.text))
      .toContain('second');

    draft.remove();
    session.refresh();
    expect(port.messages).toHaveLength(2);
    port.emit(createSemanticSourceAck(
      identity,
      first.policyFingerprint,
      port.messages[1]!.sequence,
    ));
    expect(port.messages[2]!.records).toEqual([]);
    session.dispose();
  });

  it('polls silent programmatic control property changes without a DOM event', () => {
    const { document, window } = parseHTML(
      '<html><body><input id="query" type="search"><textarea id="draft"></textarea>' +
      '<select id="choice" multiple><option>One</option><option>Two</option></select></body></html>',
    );
    const input = document.querySelector<HTMLInputElement>('#query')!;
    const textarea = document.querySelector<HTMLTextAreaElement>('#draft')!;
    const select = document.querySelector<HTMLSelectElement>('#choice')!;
    const firstOption = select.options.item(0)!;
    const secondOption = select.options.item(1)!;
    let selectedOption = firstOption;
    input.value = 'first query';
    textarea.value = 'first draft';
    Object.defineProperties(select, {
      selectedIndex: {
        configurable: true,
        get: () => selectedOption === firstOption ? 0 : 1,
      },
      selectedOptions: {
        configurable: true,
        get: () => [selectedOption],
      },
      multiple: {
        configurable: true,
        get: () => true,
      },
    });
    Object.defineProperty(firstOption, 'selected', {
      configurable: true,
      get: () => selectedOption === firstOption,
    });
    Object.defineProperty(secondOption, 'selected', {
      configurable: true,
      get: () => selectedOption === secondOption,
    });
    const timers: Array<() => void> = [];
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(
      port,
      document,
      window,
      'isolated-html',
      undefined,
      undefined,
      timers,
    );
    port.emit(createSemanticSourceStart(
      'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));
    const first = port.messages[0]!;
    port.emit(createSemanticSourceAck(
      identity,
      first.policyFingerprint,
      first.sequence,
    ));

    input.value = 'second query';
    textarea.value = 'second draft';
    selectedOption = secondOption;
    const poll = timers.shift();
    expect(poll).toBeTypeOf('function');
    poll?.();

    expect(port.messages).toHaveLength(2);
    expect(port.messages[1]!.records.map(({ text }) => text)).toEqual(
      expect.arrayContaining(['second query', 'second draft']),
    );
    expect(port.messages[1]!.proofs).toContainEqual(expect.objectContaining({
      kind: 'select-state',
      selectedOptionNodeIds: [nodeId(secondOption)],
    }));
    session.dispose();
  });

  it('polls selected options beyond the first option-scan window', () => {
    const options = Array.from(
      { length: 1_026 },
      (_, index) => `<option>Choice ${index}</option>`,
    ).join('');
    const { document, window } = parseHTML(
      `<html><body><select id="choice" multiple>${options}</select></body></html>`,
    );
    const select = document.querySelector<HTMLSelectElement>('#choice')!;
    const first = select.options.item(0)!;
    const penultimate = select.options.item(1_024)!;
    const last = select.options.item(1_025)!;
    let tail = last;
    Object.defineProperties(select, {
      selectedIndex: { configurable: true, get: () => 0 },
      selectedOptions: { configurable: true, get: () => [first, tail] },
      multiple: { configurable: true, get: () => true },
    });
    for (const option of [first, penultimate, last]) {
      Object.defineProperty(option, 'selected', {
        configurable: true,
        get: () => option === first || option === tail,
      });
    }
    const timers: Array<() => void> = [];
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(
      port,
      document,
      window,
      'isolated-html',
      undefined,
      undefined,
      timers,
    );
    port.emit(createSemanticSourceStart(
      'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));
    const firstBatch = port.messages[0]!;
    port.emit(createSemanticSourceAck(
      identity,
      firstBatch.policyFingerprint,
      firstBatch.sequence,
    ));

    tail = penultimate;
    timers.shift()?.();

    expect(port.messages).toHaveLength(2);
    expect(port.messages[1]!.proofs).toContainEqual(expect.objectContaining({
      kind: 'select-state',
      selectedOptionNodeIds: [nodeId(first), nodeId(penultimate)],
    }));
    session.dispose();
  });

  it('sleeps the control poller until a pollable control is discovered', () => {
    const { document, window } = parseHTML(
      '<html><body><main>Article text</main></body></html>',
    );
    const timers: Array<() => void> = [];
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(
      port,
      document,
      window,
      'isolated-html',
      undefined,
      undefined,
      timers,
    );
    port.emit(createSemanticSourceStart(
      'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));
    const initial = port.messages[0]!;
    expect(timers).toHaveLength(0);

    const input = document.createElement('input');
    input.value = 'new draft';
    document.body.append(input);
    session.refresh();
    port.emit(createSemanticSourceAck(
      identity,
      initial.policyFingerprint,
      initial.sequence,
    ));

    expect(port.messages.at(-1)?.records.map(({ text }) => text))
      .toContain('new draft');
    expect(timers).toHaveLength(1);
    session.dispose();
  });

  it('tracks native select picker state on activation and silent close', () => {
    const { document, window } = parseHTML(
      '<html><body><select id="choice"><option selected>One</option></select></body></html>',
    );
    const select = document.querySelector<HTMLSelectElement>('#choice')!;
    const option = select.options.item(0)!;
    const originalMatches = select.matches.bind(select);
    let pickerOpen = false;
    Object.defineProperties(select, {
      selectedIndex: { configurable: true, get: () => 0 },
      selectedOptions: { configurable: true, get: () => [option] },
      multiple: { configurable: true, get: () => false },
    });
    Object.defineProperty(option, 'selected', {
      configurable: true,
      get: () => true,
    });
    select.matches = ((selector: string) => selector === ':open'
      ? pickerOpen
      : originalMatches(selector)) as typeof select.matches;
    const timers: Array<() => void> = [];
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(
      port,
      document,
      window,
      'isolated-html',
      undefined,
      undefined,
      timers,
    );
    port.emit(createSemanticSourceStart(
      'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));
    const initial = port.messages[0]!;
    expect(initial.proofs).toContainEqual(expect.objectContaining({
      kind: 'select-state',
      pickerOpen: false,
    }));
    port.emit(createSemanticSourceAck(
      identity,
      initial.policyFingerprint,
      initial.sequence,
    ));

    pickerOpen = true;
    expect(select.matches(':open')).toBe(true);
    select.dispatchEvent(new window.Event('click', { bubbles: true }));
    expect(port.messages[1]!.proofs).toContainEqual(expect.objectContaining({
      kind: 'select-state',
      pickerOpen: true,
    }));
    port.emit(createSemanticSourceAck(
      identity,
      port.messages[1]!.policyFingerprint,
      port.messages[1]!.sequence,
    ));

    pickerOpen = false;
    const poll = timers.shift();
    expect(poll).toBeTypeOf('function');
    poll?.();
    expect(port.messages[2]!.proofs).toContainEqual(expect.objectContaining({
      kind: 'select-state',
      pickerOpen: false,
    }));
    session.dispose();
  });

  it('rechecks native picker state after the browser activation action', () => {
    const { document, window } = parseHTML(
      '<html><body><select><option selected>One</option></select></body></html>',
    );
    const select = document.querySelector<HTMLSelectElement>('select')!;
    const option = select.options.item(0)!;
    const originalMatches = select.matches.bind(select);
    let pickerOpen = false;
    Object.defineProperties(select, {
      selectedIndex: { configurable: true, get: () => 0 },
      selectedOptions: { configurable: true, get: () => [option] },
      multiple: { configurable: true, get: () => false },
    });
    Object.defineProperty(option, 'selected', {
      configurable: true,
      get: () => true,
    });
    select.matches = ((selector: string) => selector === ':open'
      ? pickerOpen
      : originalMatches(selector)) as typeof select.matches;
    const timers: Array<() => void> = [];
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(
      port, document, window, 'isolated-html', undefined, undefined, timers,
    );
    port.emit(createSemanticSourceStart(
      'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));
    const initial = port.messages[0]!;
    port.emit(createSemanticSourceAck(
      identity, initial.policyFingerprint, initial.sequence,
    ));

    select.dispatchEvent(new window.Event('click', { bubbles: true }));
    expect(port.messages).toHaveLength(1);
    pickerOpen = true;
    const postActivation = timers.pop();
    expect(postActivation).toBeTypeOf('function');
    postActivation?.();

    expect(port.messages[1]!.proofs).toContainEqual(expect.objectContaining({
      kind: 'select-state',
      pickerOpen: true,
    }));
    session.dispose();
  });

  it('tracks a shadow-root select through its composed activation path', () => {
    const { document, window } = parseHTML(
      '<html><body><div id="host"></div></body></html>',
    );
    const host = document.querySelector('#host')!;
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = '<select><option selected>One</option></select>';
    const select = shadow.querySelector<HTMLSelectElement>('select')!;
    const option = select.options.item(0)!;
    let pickerOpen = false;
    Object.defineProperties(select, {
      selectedIndex: { configurable: true, get: () => 0 },
      selectedOptions: { configurable: true, get: () => [option] },
      multiple: { configurable: true, get: () => false },
    });
    Object.defineProperty(option, 'selected', {
      configurable: true,
      get: () => true,
    });
    const originalMatches = select.matches.bind(select);
    select.matches = ((selector: string) => selector === ':open'
      ? pickerOpen
      : originalMatches(selector)) as typeof select.matches;
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(port, document, window);
    port.emit(createSemanticSourceStart(
      'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));
    const initial = port.messages[0]!;
    port.emit(createSemanticSourceAck(
      identity,
      initial.policyFingerprint,
      initial.sequence,
    ));

    pickerOpen = true;
    const activation = new window.Event('click', {
      bubbles: true,
      composed: true,
    });
    Object.defineProperty(activation, 'composedPath', {
      configurable: true,
      value: () => [select, shadow, host, document.body, document],
    });
    host.dispatchEvent(activation);

    expect(port.messages[1]!.proofs).toContainEqual(expect.objectContaining({
      kind: 'select-state',
      pickerOpen: true,
    }));
    session.dispose();
  });

  it('observes controls inserted inside an open shadow root', () => {
    const { document, window } = parseHTML(
      '<html><body><div id="host"></div></body></html>',
    );
    const shadow = document.querySelector('#host')!.attachShadow({ mode: 'open' });
    const mutationHarness: SemanticMutationHarness = { observed: [] };
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(
      port,
      document,
      window,
      'isolated-html',
      undefined,
      undefined,
      undefined,
      mutationHarness,
    );
    port.emit(createSemanticSourceStart(
      'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));
    expect(mutationHarness.observed).toEqual(expect.arrayContaining([
      document,
      shadow,
    ]));
    const initial = port.messages[0]!;
    port.emit(createSemanticSourceAck(
      identity,
      initial.policyFingerprint,
      initial.sequence,
    ));

    const select = document.createElement('select');
    select.innerHTML = '<option selected>Late choice</option>';
    Object.defineProperty(select, 'multiple', {
      configurable: true,
      get: () => false,
    });
    shadow.append(select);
    mutationHarness.callback?.([{
      type: 'childList',
      target: shadow,
      addedNodes: [select],
      removedNodes: [],
    } as unknown as MutationRecord], {} as MutationObserver);

    expect(port.messages[1]!.proofs).toContainEqual(expect.objectContaining({
      kind: 'select-presentation',
      nodeId: nodeId(select),
    }));
    session.dispose();
  });

  it('reads controls in closed shadow roots and only the length of their credentials (D125)', () => {
    const { document, window } = parseHTML(
      '<html><body><x-form id="form"></x-form></body></html>',
    );
    const reader = closedRootReader();
    const form = reader.attach(
      document.querySelector('#form')!,
      '<input id="name" value="visible draft"><x-vault id="vault"></x-vault>',
    );
    const vault = reader.attach(
      form.querySelector('#vault')!,
      '<input id="pin" type="password"><select id="choice"><option selected>Choice label</option></select>',
    );
    installSourceShadowRootReader(document as unknown as Document, reader.read);
    const name = form.querySelector<HTMLInputElement>('#name')!;
    name.value = 'visible draft';
    const pin = vault.querySelector<HTMLInputElement>('#pin')!;
    let secretReads = 0;
    Object.defineProperty(pin, 'value', {
      configurable: true,
      get: () => {
        secretReads += 1;
        return 'hunter22';
      },
      set: () => undefined,
    });
    const select = vault.querySelector<HTMLSelectElement>('#choice')!;
    const option = select.options.item(0)!;
    Object.defineProperties(select, {
      selectedIndex: { configurable: true, get: () => 0 },
      selectedOptions: { configurable: true, get: () => [option] },
      multiple: { configurable: true, get: () => false },
    });
    Object.defineProperty(option, 'selected', { configurable: true, get: () => true });
    const mutationHarness: SemanticMutationHarness = { observed: [] };
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(
      port, document, window, 'isolated-html',
      undefined, undefined, undefined, mutationHarness,
    );

    port.emit(createSemanticSourceStart(
      'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));

    // Both closed roots are observed, the nested one too.
    expect(mutationHarness.observed).toEqual(expect.arrayContaining([
      document, form, vault,
    ]));
    const first = port.messages[0]!;
    expect(first.records.map((record) => record.text)).toContain('visible draft');
    expect(first.records.some((record) => record.nodeId === nodeId(pin))).toBe(false);
    expect(first.proofs.filter((proof) =>
      'nodeId' in proof && proof.nodeId === nodeId(pin))).toEqual([
      expect.objectContaining({ kind: 'masked-length', length: 8 }),
    ]);
    expect(first.proofs).toContainEqual(expect.objectContaining({
      kind: 'select-presentation',
      nodeId: nodeId(select),
    }));
    expect(JSON.stringify(port.messages)).not.toContain('hunter22');
    expect(secretReads).toBeGreaterThan(0);

    // A password field added later in the nested closed root.
    port.emit(createSemanticSourceAck(identity, first.policyFingerprint, first.sequence));
    const late = document.createElement('input');
    late.setAttribute('type', 'password');
    Object.defineProperty(late, 'value', {
      configurable: true,
      get: () => 'late-secret-99',
      set: () => undefined,
    });
    vault.append(late);
    mutationHarness.callback?.([{
      type: 'childList', target: vault, addedNodes: [late], removedNodes: [],
    } as unknown as MutationRecord], {} as MutationObserver);
    const second = port.messages.at(-1)!;
    expect(second.proofs.filter((proof) =>
      'nodeId' in proof && proof.nodeId === nodeId(late))).toEqual([
      expect.objectContaining({ kind: 'masked-length', length: 14 }),
    ]);
    expect(JSON.stringify(port.messages)).not.toContain('late-secret-99');
    session.dispose();
  });

  it('primes the credential ledger inside closed shadow roots (D125)', () => {
    const { document, window } = parseHTML(
      '<html><body><x-form id="form"></x-form><main id="page"></main></body></html>',
    );
    const reader = closedRootReader();
    const form = reader.attach(document.querySelector('#form')!, '<x-vault id="vault"></x-vault>');
    const vault = reader.attach(
      form.querySelector('#vault')!,
      '<input id="pin" type="password"><section id="otp" autocomplete="one-time-code"><b id="digit">1</b></section>',
    );
    installSourceShadowRootReader(document as unknown as Document, reader.read);
    const classifier = new StickySourceSecretClassifier();

    eagerlyClassifySourceDocumentSecrets(
      document as unknown as Document,
      window as unknown as Window,
      classifier,
    );

    expect(classifier.isSecret(vault.querySelector('#pin')!)).toBe(true);
    expect(classifier.isSecret(vault.querySelector('#digit')!)).toBe(true);
    expect(classifier.isSecret(form.querySelector('#vault')!)).toBe(false);

    // A host inserted with its closed root already attached.
    const added = document.createElement('x-added');
    const addedRoot = reader.attach(added, '<input id="late" autocomplete="cc-number">');
    document.querySelector('#page')!.append(added);
    rememberSourceMutationSecrets([{
      type: 'childList',
      target: document.querySelector('#page')!,
      addedNodes: [added],
      removedNodes: [],
    } as unknown as MutationRecord], window as unknown as Window, classifier);
    expect(classifier.isSecret(addedRoot.querySelector('#late')!)).toBe(true);
  });

  it('treats a disclosure panel as able to hold user input when a closed root in it does (D125)', () => {
    const { document, window } = parseHTML(
      '<html><body><button aria-expanded="false" aria-controls="menu">Menu</button>' +
        '<div id="menu" hidden><x-field id="field"></x-field>Account notices</div></body></html>',
    );
    const reader = closedRootReader();
    reader.attach(document.querySelector('#field')!, '<input value="panel draft">');
    installSourceShadowRootReader(document as unknown as Document, reader.read);
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(port, document, window);
    port.emit(createSemanticSourceStart(
      'isolated-html',
      identity,
      { ...FULL_VISIBLE_REPLICA_READ_SCOPE, controlSemantics: false },
    ));

    const first = port.messages[0]!;
    expect(first.proofs.some((proof) => proof.kind === 'disclosure-state')).toBe(false);
    expect(first.records.map((record) => record.text)).not.toContain('Account notices');
    session.dispose();
  });

  it('reads the text of a closed root inside a validated disclosure (D125)', () => {
    const { document, window } = parseHTML(
      '<html><body><button aria-expanded="true" aria-controls="menu">Menu</button>' +
        '<div id="menu"><x-notice id="notice"></x-notice></div></body></html>',
    );
    const reader = closedRootReader();
    reader.attach(document.querySelector('#notice')!, '<p>Closed root notice</p>');
    installSourceShadowRootReader(document as unknown as Document, reader.read);
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(port, document, window);
    port.emit(createSemanticSourceStart(
      'isolated-html',
      identity,
      { ...FULL_VISIBLE_REPLICA_READ_SCOPE, controlSemantics: false },
    ));

    expect(port.messages[0]!.proofs.some((proof) => proof.kind === 'disclosure-state'))
      .toBe(true);
    expect(port.messages[0]!.records.map((record) => record.text))
      .toContain('Closed root notice');
    session.dispose();
  });

  it('treats a tab panel as able to hold user input when a closed root in it does (D125)', () => {
    const { document, window } = parseHTML(`
      <html><body><div role="tablist">
        <div id="tab-a" role="tab" aria-selected="true" aria-expanded="true"
          aria-controls="panel-a">A</div>
        <div id="tab-b" role="tab" aria-selected="false" aria-expanded="false"
          aria-controls="panel-b">B</div>
      </div>
      <section id="panel-a" role="tabpanel" aria-hidden="false">Active news<x-field id="field"></x-field></section>
      <section id="panel-b" role="tabpanel" aria-hidden="true" hidden>Inactive news</section>
      </body></html>
    `);
    installPaintedTabFixture(document, window as unknown as Window);
    const reader = closedRootReader();
    reader.attach(document.querySelector('#field')!, '<input value="tab draft">');
    installSourceShadowRootReader(document as unknown as Document, reader.read);
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(
      port, document, window, 'isolated-html', undefined, tabFixtureComputedStyle,
    );
    port.emit(createSemanticSourceStart(
      'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));

    const panelA = nodeId(document.querySelector('#panel-a')!);
    expect(port.messages[0]!.proofs.some((proof) =>
      proof.kind === 'tab-state' && proof.panelNodeId === panelA)).toBe(false);
    session.dispose();
  });

  it('remembers what a closed root held when its host left a credential region (D125)', () => {
    const { document, window } = parseHTML(
      '<html><body><section id="otp" autocomplete="one-time-code"><x-digit id="digit"></x-digit></section></body></html>',
    );
    const reader = closedRootReader();
    const digit = document.querySelector('#digit')!;
    const root = reader.attach(digit, '<b id="inner">7</b>');
    installSourceShadowRootReader(document as unknown as Document, reader.read);
    const classifier = new StickySourceSecretClassifier();
    const region = document.querySelector('#otp')!;

    digit.remove();
    rememberSourceMutationSecrets([{
      type: 'childList', target: region, addedNodes: [], removedNodes: [digit],
    } as unknown as MutationRecord], window as unknown as Window, classifier);

    expect(classifier.isSecret(digit)).toBe(true);
    expect(classifier.isSecret(root.querySelector('#inner')!)).toBe(true);
  });

  it('reads the page again before sending a value under a closed root attached since (D125)', () => {
    const { document, window } = parseHTML(
      '<html><body><div id="host"><input id="field"></div><p>page</p></body></html>',
    );
    const reader = closedRootReader();
    installSourceShadowRootReader(document as unknown as Document, reader.read);
    const host = document.querySelector('#host')!;
    const field = document.querySelector<HTMLInputElement>('#field')!;
    field.value = 'typed before';
    // Chrome reads null from `assignedSlot` for a node slotted into a closed root.
    Object.defineProperty(field, 'assignedSlot', { configurable: true, value: null });
    const masking = ((element: Element) => ({
      display: 'block',
      visibility: 'visible',
      getPropertyValue: (name: string) =>
        name === '-webkit-text-security' && element.classList.contains('mask')
          ? 'disc'
          : 'none',
    })) as unknown as Window['getComputedStyle'];
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(port, document, window, 'isolated-html', undefined, masking);
    port.emit(createSemanticSourceStart(
      'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));
    const first = port.messages[0]!;
    expect(first.records.map((record) => record.text)).toContain('typed before');
    port.emit(createSemanticSourceAck(identity, first.policyFingerprint, first.sequence));

    // A closed root wraps the field in a masking box; nothing fires. The
    // value then changes: the root is asked about before it is sent.
    reader.attach(host, '<div class="mask"><slot></slot></div>');
    field.value = 'typed-secret-51';
    session.refresh();

    expect(JSON.stringify(port.messages)).not.toContain('typed-secret-51');
    expect(reader.calls).toContain(host);
    session.dispose();
  });

  it('reads no computed style for an attribute change that cannot be credential evidence (D125)', () => {
    const { document } = parseHTML(
      '<html><body><x-card id="card"><input id="field" type="text"></x-card></body></html>',
    );
    let reads = 0;
    const sourceWindow = {
      getComputedStyle: () => {
        reads += 1;
        return { getPropertyValue: () => 'none' };
      },
    } as unknown as Window;
    const classifier = new StickySourceSecretClassifier();
    const card = document.querySelector('#card')!;
    const field = document.querySelector('#field')!;
    const change = (target: Element, attributeName: string, oldValue: string) =>
      ({ type: 'attributes', target, attributeName, oldValue }) as unknown as MutationRecord;

    // An animation, a class, a data attribute: no style is read.
    card.setAttribute('style', 'transform: rotate(2deg)');
    rememberSourceMutationSecrets([
      change(card, 'style', 'transform: rotate(1deg)'),
      change(card, 'class', 'a'),
      change(card, 'data-frame', '1'),
    ], sourceWindow, classifier);
    expect(reads).toBe(0);

    // A type that was password, and inline masking, are read as before.
    field.setAttribute('type', 'text');
    rememberSourceMutationSecrets([change(field, 'type', 'password')], sourceWindow, classifier);
    expect(reads).toBe(1);
    expect(classifier.isSecret(field)).toBe(true);
    card.setAttribute('style', 'color: red');
    rememberSourceMutationSecrets(
      [change(card, 'style', '-webkit-text-security: disc')],
      sourceWindow,
      classifier,
    );
    expect(reads).toBe(2);
    expect(classifier.isSecret(card)).toBe(true);
  });

  it('skips semantic rescans for provable same-value mutations', () => {
    const { document, window } = parseHTML(
      '<html><body><main class="stable">Article</main></body></html>',
    );
    const target = document.querySelector('main')!;
    let styleReads = 0;
    const mutationHarness: SemanticMutationHarness = { observed: [] };
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(
      port,
      document,
      window,
      'isolated-html',
      undefined,
      () => {
        styleReads += 1;
        return {
          display: 'block',
          visibility: 'visible',
          getPropertyValue: () => 'none',
        } as unknown as CSSStyleDeclaration;
      },
      undefined,
      mutationHarness,
    );
    port.emit(createSemanticSourceStart(
      'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));
    const initial = port.messages[0]!;
    port.emit(createSemanticSourceAck(
      identity,
      initial.policyFingerprint,
      initial.sequence,
    ));
    styleReads = 0;

    mutationHarness.callback?.([{
      type: 'attributes',
      target,
      attributeName: 'class',
      attributeNamespace: null,
      oldValue: 'stable',
    } as unknown as MutationRecord], {} as MutationObserver);

    // A class change carries no credential evidence, so the sticky secret
    // ledger reads no style for it (D125); the full semantic scan would read
    // more.
    expect(styleReads).toBe(0);
    expect(port.messages).toHaveLength(1);
    session.dispose();
  });

  it('suppresses replacement batches when source churn leaves proofs unchanged', () => {
    const { document, window } = parseHTML(
      '<html><body><main class="stable">Article</main></body></html>',
    );
    const target = document.querySelector('main')!;
    const mutationHarness: SemanticMutationHarness = { observed: [] };
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(
      port, document, window, 'isolated-html', undefined, undefined, undefined,
      mutationHarness,
    );
    port.emit(createSemanticSourceStart(
      'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));
    const initial = port.messages[0]!;
    port.emit(createSemanticSourceAck(
      identity, initial.policyFingerprint, initial.sequence,
    ));

    target.className = 'framework-maintenance-tick';
    mutationHarness.callback?.([{
      type: 'attributes',
      target,
      attributeName: 'class',
      attributeNamespace: null,
      oldValue: 'stable',
    } as unknown as MutationRecord], {} as MutationObserver);

    expect(port.messages).toHaveLength(1);
    session.dispose();
  });

  it('ignores presentation events outside disclosure neighborhoods', () => {
    const { document, window } = parseHTML(
      '<html><body><button id="trigger" aria-expanded="false" ' +
      'aria-controls="panel">Menu</button><div id="panel" hidden>Items</div>' +
      '<div id="unrelated">Article</div></body></html>',
    );
    let styleReads = 0;
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(
      port,
      document,
      window,
      'isolated-html',
      undefined,
      ((element: Element) => {
        styleReads += 1;
        return {
          display: element.hasAttribute('hidden') ? 'none' : 'block',
          visibility: 'visible',
          getPropertyValue: () => 'none',
        } as unknown as CSSStyleDeclaration;
      }) as Window['getComputedStyle'],
    );
    port.emit(createSemanticSourceStart(
      'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));
    const initial = port.messages[0]!;
    port.emit(createSemanticSourceAck(
      identity,
      initial.policyFingerprint,
      initial.sequence,
    ));
    styleReads = 0;

    document.querySelector('#unrelated')!.dispatchEvent(
      new window.Event('pointerover', { bubbles: true, composed: true }),
    );
    expect(styleReads).toBe(0);

    document.querySelector('#trigger')!.dispatchEvent(
      new window.Event('pointerover', { bubbles: true, composed: true }),
    );
    expect(styleReads).toBeGreaterThan(0);
    session.dispose();
  });

  it('reads text only from a validated disclosure, including its closed state', () => {
    const { document, window } = parseHTML(
      '<html><body><button aria-expanded="false" aria-controls="menu">Menu</button><div id="menu" hidden>Account notices</div><div id="other">Not controlled</div></body></html>',
    );
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(port, document, window);
    port.emit(createSemanticSourceStart(
      'isolated-html',
      identity,
      { ...FULL_VISIBLE_REPLICA_READ_SCOPE, controlSemantics: false },
    ));
    const texts = port.messages[0]!.records.map((record) => record.text);
    expect(texts).toContain('Account notices');
    expect(texts).not.toContain('Not controlled');
    const firstProof = port.messages[0]!.proofs.find(
      (proof) => proof.kind === 'disclosure-state',
    );
    expect(firstProof).toEqual(expect.objectContaining({
      kind: 'disclosure-state',
      triggerNodeId: nodeId(document.querySelector('button')!),
      panelNodeId: nodeId(document.querySelector('#menu')!),
      popupRole: 'region',
      expanded: false,
      revision: 1,
    }));
    const trigger = document.querySelector('button')!;
    const panel = document.querySelector('#menu')!;
    trigger.setAttribute('aria-expanded', 'true');
    panel.removeAttribute('hidden');
    port.emit(createSemanticSourceAck(
      identity,
      port.messages[0]!.policyFingerprint,
      port.messages[0]!.sequence,
    ));
    session.refresh();
    expect(port.messages[1]!.proofs).toContainEqual(expect.objectContaining({
      kind: 'disclosure-state',
      relationId: firstProof?.kind === 'disclosure-state'
        ? firstProof.relationId
        : '',
      expanded: true,
      revision: 2,
    }));
    session.dispose();
  });

  it('infers one bounded non-ARIA navigation menu and admits its hidden text', () => {
    const { document, window } = parseHTML(`<html><body><nav>
      <div id="wrapper"><a id="trigger" href="/library">Resources</a>
        <div id="panel" class="collapsed"><a href="/school">Startup School</a></div>
      </div></nav></body></html>`);
    installPaintedTabFixture(document, window as unknown as Window);
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(
      port,
      document,
      window,
      'isolated-html',
      undefined,
      structuralMenuStyle((element) =>
        element.classList.contains('collapsed') ? 'display' : undefined),
    );
    port.emit(createSemanticSourceStart(
      'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));

    const batch = port.messages[0]!;
    expect(batch.proofs).toContainEqual(expect.objectContaining({
      kind: 'structural-menu',
      containerNodeId: nodeId(document.querySelector('#wrapper')!),
      triggerNodeId: nodeId(document.querySelector('#trigger')!),
      panelNodeId: nodeId(document.querySelector('#panel')!),
      popupRole: 'menu',
      expanded: false,
      gate: 'disclosureContent',
    }));
    expect(batch.records).toContainEqual(expect.objectContaining({
      text: 'Startup School',
      gate: 'disclosureContent',
      presentation: 'text',
    }));
    expect(batch.proofs.some((proof) => proof.kind === 'disclosure-state'))
      .toBe(false);
    session.dispose();
  });

  it('infers a navigation menu whose panel holds more text than one record may (D134)', () => {
    // A large site menu: 150 links, 5,000 characters and more in all.
    const links = Array.from({ length: 150 }, (_, index) =>
      `<a href="/section-${index}">Section ${index} of the product catalogue</a>`).join('');
    const { document, window } = parseHTML(`<html><body><nav>
      <div id="wrapper"><a id="trigger" href="/library">Resources</a>
        <div id="panel" class="collapsed">${links}</div>
      </div></nav></body></html>`);
    expect(document.querySelector('#panel')!.textContent!.length).toBeGreaterThan(5_000);
    installPaintedTabFixture(document, window as unknown as Window);
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(
      port,
      document,
      window,
      'isolated-html',
      undefined,
      structuralMenuStyle((element) =>
        element.classList.contains('collapsed') ? 'display' : undefined),
    );
    port.emit(createSemanticSourceStart(
      'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));

    const batch = port.messages[0]!;
    expect(batch.proofs).toContainEqual(expect.objectContaining({
      kind: 'structural-menu',
      triggerNodeId: nodeId(document.querySelector('#trigger')!),
      panelNodeId: nodeId(document.querySelector('#panel')!),
      expanded: false,
    }));
    const menuText = batch.records.filter((record) =>
      record.gate === 'disclosureContent').map((record) => record.text);
    expect(menuText).toHaveLength(150);
    expect(menuText).toContain('Section 149 of the product catalogue');
    session.dispose();
  });

  it('takes a large hidden block beside a link for a menu, whatever it holds (D134, D219)', () => {
    const prose = 'The council met on the quay and voted on the registers of the town hall. '
      .repeat(80);
    const few = '<a href="/more">Read more</a>';
    const links = (count: number) => Array.from({ length: count }, (_, index) =>
      `<a href="/section-${index}">Section ${index} of the product catalogue</a>`).join('');
    const offered = (panel: string) => {
      const { document, window } = parseHTML(`<html><body><ul>
        <li id="wrapper"><a id="trigger" href="/story">Headline</a>
          <div id="panel" class="collapsed">${panel}</div>
        </li></ul></body></html>`);
      installPaintedTabFixture(document, window as unknown as Window);
      const port = new FakeSemanticPort(
        createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
      );
      const session = createSession(
        port,
        document,
        window,
        'isolated-html',
        undefined,
        structuralMenuStyle((element) =>
          element.classList.contains('collapsed') ? 'display' : undefined),
      );
      port.emit(createSemanticSourceStart(
        'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
      ));
      const batch = port.messages[0]!;
      const result = {
        menu: batch.proofs.some((proof) => proof.kind === 'structural-menu'),
        hiddenText: batch.records.filter((record) => record.gate === 'disclosureContent').length,
      };
      session.dispose();
      return result;
    };
    // An article's text hidden beside its headline: 6,000 characters of
    // prose and one link. No menu from D134; the owner's D218 offers it
    // (D219). A text longer than one record still travels as none.
    expect(prose.length).toBeGreaterThan(5_000);
    expect(offered(`<p>${prose}</p>${few}`)).toEqual({ menu: true, hiddenText: 1 });
    expect(offered(`<p>${prose.slice(0, 600)}</p>${few}`)).toEqual({ menu: true, hiddenText: 2 });
    expect(offered(links(150)).menu).toBe(true);
    expect(offered(`<p>${prose}</p>${links(40)}`).menu).toBe(true);
  });

  // D179: a menu's panel is walked to 8,192 nodes on both sides, as its
  // text costs once now that a batch carries what changed. Past them it is
  // offered cut (D219, the owner's D218).
  it('offers a site menu of 400 or 1,500 links, and one past 8,192 nodes cut there (D179, D219)', () => {
    const offered = (count: number) => {
      const items = Array.from({ length: count }, (_, index) =>
        `<li><a href="/s-${index}">Section ${index}</a></li>`).join('');
      const { document, window } = parseHTML(`<html><body><nav>
        <div id="wrapper"><a id="trigger" href="/library">Resources</a>
          <ul id="panel" class="collapsed">${items}</ul>
        </div></nav></body></html>`);
      installPaintedTabFixture(document, window as unknown as Window);
      const port = new FakeSemanticPort(
        createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
      );
      const session = createSession(
        port, document, window, 'isolated-html', undefined,
        structuralMenuStyle((element) =>
          element.classList.contains('collapsed') ? 'display' : undefined),
      );
      port.emit(createSemanticSourceStart(
        'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
      ));
      const batch = port.messages[0]!;
      session.dispose();
      const menuText = batch.records.filter((record) => record.gate === 'disclosureContent');
      const texts = menuText.filter((record) => !record.untranslated)
        .map((record) => record.text);
      const original = menuText.filter((record) => record.untranslated)
        .map((record) => record.text);
      const menu = batch.proofs.find((proof) => proof.kind === 'structural-menu');
      return {
        menu: menu !== undefined,
        cut: menu?.kind === 'structural-menu' && menu.cut === true,
        text: texts.length,
        last: texts.at(-1),
        ...(original.length > 0
          ? { original: original.length, lastOriginal: original.at(-1) }
          : {}),
      };
    };
    // 400 links in a list are 1,201 nodes; 1,024 was the bound.
    expect(offered(400)).toEqual({ menu: true, cut: false, text: 400, last: 'Section 399' });
    expect(offered(1_500)).toEqual({ menu: true, cut: false, text: 1_500, last: 'Section 1499' });
    // 2,800 links are 8,401 nodes: refused before D219; now the first 8,192
    // in the order the page draws them are offered (the list, 2,730 items
    // of three nodes, and the next item's own element). The rest of the
    // text is sent last as the page has it, never translated (D223): the
    // mirror withholds hidden text, and those rows were blank.
    expect(offered(2_800)).toEqual({
      menu: true, cut: true, text: 2_730, last: 'Section 2729',
      original: 70, lastOriginal: 'Section 2799',
    });
  });

  describe('what is slotted into a collapsed panel of a component (D179)', () => {
    /** A host whose open root holds `markup`, its children slotted by name. */
    const slotInto = (host: Element, markup: string): ShadowRoot => {
      const root = host.attachShadow({ mode: 'open' });
      root.innerHTML = markup;
      const slots = [...root.querySelectorAll('slot')];
      const slotOf = (child: Node) => {
        const name = child.nodeType === 1
          ? (child as Element).getAttribute('slot') ?? ''
          : '';
        return slots.find((slot) => (slot.getAttribute('name') ?? '') === name) ?? null;
      };
      for (const child of host.childNodes) {
        Object.defineProperty(child, 'assignedSlot', {
          configurable: true, value: slotOf(child),
        });
      }
      for (const slot of slots) {
        Object.defineProperty(slot, 'assignedNodes', {
          configurable: true,
          value: () => [...host.childNodes].filter((child) => slotOf(child) === slot),
        });
      }
      return root;
    };
    const DISCLOSURE = '<button id="more" aria-expanded="false" aria-controls="panel">More</button>' +
      '<div id="panel" hidden><slot></slot></div>';
    const read = (page: string, markup: string) => {
      const { document, window } = parseHTML(`<html><body>${page}</body></html>`);
      const root = slotInto(document.querySelector('#host')!, markup);
      const port = new FakeSemanticPort(
        createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
      );
      const session = createSession(port, document, window);
      port.emit(createSemanticSourceStart(
        'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
      ));
      const batch = port.messages[0]!;
      session.dispose();
      return { batch, document, root };
    };

    it('offers slotted text as the collapsed panel\'s own', () => {
      const { batch, root } = read(
        '<x-disclosure id="host"><p>Slotted words</p>light <b>words</b></x-disclosure>' +
          '<p>Page words</p>',
        DISCLOSURE,
      );
      expect(batch.proofs).toContainEqual(expect.objectContaining({
        kind: 'disclosure-state',
        triggerNodeId: nodeId(root.querySelector('#more')!),
        panelNodeId: nodeId(root.querySelector('#panel')!),
        expanded: false,
      }));
      expect(batch.records.filter((record) => record.gate === 'disclosureContent')
        .map((record) => record.text)).toEqual(['Slotted words', 'light', 'words']);
    });

    it('refuses a panel a field or a secret is slotted into, and sends none of it', () => {
      for (const slotted of [
        '<input value="typed draft">',
        '<input type="password" value="hunter22">',
        '<div contenteditable="true">edited draft</div>',
      ]) {
        const { batch } = read(
          `<x-disclosure id="host"><p>Slotted words</p>${slotted}</x-disclosure>`,
          DISCLOSURE,
        );
        expect(batch.proofs.some((proof) => proof.kind === 'disclosure-state')).toBe(false);
        expect(batch.records.some((record) => record.gate === 'disclosureContent'))
          .toBe(false);
        const sent = JSON.stringify(batch);
        for (const secret of ['Slotted words', 'typed draft', 'hunter22', 'edited draft']) {
          expect(sent).not.toContain(secret);
        }
      }
    });

    it('refuses a panel whose slot cannot be read', () => {
      const { document, window } = parseHTML(
        '<html><body><x-disclosure id="host"><p>Slotted words</p></x-disclosure></body></html>',
      );
      const root = slotInto(document.querySelector('#host')!, DISCLOSURE);
      Object.defineProperty(root.querySelector('slot')!, 'assignedNodes', {
        configurable: true,
        value: () => {
          throw new Error('unreadable');
        },
      });
      const port = new FakeSemanticPort(
        createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
      );
      const session = createSession(port, document, window);
      port.emit(createSemanticSourceStart(
        'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
      ));
      expect(port.messages[0]!.proofs.some((proof) => proof.kind === 'disclosure-state'))
        .toBe(false);
      expect(JSON.stringify(port.messages[0])).not.toContain('Slotted words');
      session.dispose();
    });

    it('offers a component\'s menu whose items are slotted', () => {
      const { document, window } = parseHTML(
        '<html><body><x-menu id="host">' +
          Array.from({ length: 3 }, (_, index) =>
            `<a href="/item-${index}">Slotted item ${index}</a>`).join('') +
          '</x-menu></body></html>',
      );
      const root = slotInto(
        document.querySelector('#host')!,
        '<nav><div id="wrapper"><a id="trigger" href="/menu">Products</a>' +
          '<div id="panel" class="collapsed"><slot></slot></div></div></nav>',
      );
      installPaintedTabFixture(document, window as unknown as Window);
      for (const element of [...root.querySelectorAll('*')]) {
        Object.defineProperty(element, 'getClientRects', {
          configurable: true, value: () => paintedRectList(),
        });
      }
      const port = new FakeSemanticPort(
        createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
      );
      const session = createSession(
        port, document, window, 'isolated-html', undefined,
        structuralMenuStyle((element) =>
          element.classList.contains('collapsed') ? 'display' : undefined),
      );
      port.emit(createSemanticSourceStart(
        'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
      ));
      const batch = port.messages[0]!;
      expect(batch.proofs).toContainEqual(expect.objectContaining({
        kind: 'structural-menu',
        panelNodeId: nodeId(root.querySelector('#panel')!),
        expanded: false,
      }));
      expect(batch.records.filter((record) => record.gate === 'disclosureContent')
        .map((record) => record.text))
        .toEqual(['Slotted item 0', 'Slotted item 1', 'Slotted item 2']);
      session.dispose();
    });
  });

  it('infers a navigation menu whose trigger carries its own plain aria-expanded', () => {
    // freee's header: the button carries aria-expanded and aria-haspopup but
    // no aria-controls, and its menu is the sibling the page script opens.
    const markup = (expanded: string) => `<html><body><nav>
      <div id="wrapper"><button id="trigger" aria-expanded="${expanded}"
        aria-haspopup="menu">Products</button>
        <div id="panel" class="collapsed"><a href="/books">Accounting</a></div>
      </div></nav></body></html>`;
    for (const [expanded, proven] of [['false', true], ['maybe', false]] as const) {
      const { document, window } = parseHTML(markup(expanded));
      installPaintedTabFixture(document, window as unknown as Window);
      const port = new FakeSemanticPort(
        createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
      );
      const session = createSession(
        port,
        document,
        window,
        'isolated-html',
        undefined,
        structuralMenuStyle((element) =>
          element.classList.contains('collapsed') ? 'display' : undefined),
      );
      port.emit(createSemanticSourceStart(
        'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
      ));
      expect(port.messages[0]!.proofs.some((proof) =>
        proof.kind === 'structural-menu' &&
        proof.triggerNodeId === nodeId(document.querySelector('#trigger')!)))
        .toBe(proven);
      session.dispose();
    }
  });

  it.each([
    [
      'a header list item whose heading is an anchor without href (CSS :hover)',
      `<header><ul><li id="wrapper"><a id="trigger">Transfers</a>
        <ul id="panel" class="collapsed"><li><a>One-off transfer</a></li></ul>
      </li></ul></header>`,
      'visibility',
    ],
    [
      'a navigation list item whose heading is a span (a scripted mega menu)',
      `<nav><ul><li id="wrapper"><span id="trigger">Deposits</span>
        <div id="panel" class="collapsed"><a href="/yen">One-off transfer</a></div>
      </li></ul></nav>`,
      'display',
    ],
    [
      'a list item outside navigation',
      `<main><ul><li id="wrapper"><span id="trigger">More</span>
        <ul id="panel" class="collapsed"><li><a href="/faq">One-off transfer</a></li></ul>
      </li></ul></main>`,
      'opacity',
    ],
  ] as const)('infers a hover menu in %s (D82)', (_, body, collapse) => {
    const { document, window } = parseHTML(`<html><body>${body}</body></html>`);
    installPaintedTabFixture(document, window as unknown as Window);
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(
      port,
      document,
      window,
      'isolated-html',
      undefined,
      structuralMenuStyle((element) =>
        element.classList.contains('collapsed') ? collapse : undefined),
    );
    port.emit(createSemanticSourceStart(
      'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));

    expect(port.messages[0]!.proofs).toContainEqual(expect.objectContaining({
      kind: 'structural-menu',
      containerNodeId: nodeId(document.querySelector('#wrapper')!),
      triggerNodeId: nodeId(document.querySelector('#trigger')!),
      panelNodeId: nodeId(document.querySelector('#panel')!),
      expanded: false,
    }));
    expect(port.messages[0]!.records).toContainEqual(expect.objectContaining({
      text: 'One-off transfer',
      gate: 'disclosureContent',
    }));
    session.dispose();
  });

  it.each([
    [
      'a plain wrapper outside navigation, a header or a list',
      `<main><div id="wrapper"><span id="trigger">Note</span>
        <div id="panel" class="collapsed">Details</div></div></main>`,
    ],
    [
      'a wrapper around a real button (the button is the trigger)',
      `<nav><ul><li id="wrapper"><div id="trigger"><button>Products</button></div>
        <div id="panel" class="collapsed"><a href="/books">Accounting</a></div>
      </li></ul></nav>`,
    ],
    [
      'a hidden mobile-only link beside the heading (freee)',
      `<nav><div id="wrapper"><span id="trigger">Tax advisers</span>
        <a id="panel" class="collapsed" href="/tax">Tax advisers</a></div></nav>`,
    ],
  ] as const)('does not infer a menu from %s (D82)', (_, body) => {
    const { document, window } = parseHTML(`<html><body>${body}</body></html>`);
    installPaintedTabFixture(document, window as unknown as Window);
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(
      port,
      document,
      window,
      'isolated-html',
      undefined,
      structuralMenuStyle((element) =>
        element.classList.contains('collapsed') ? 'display' : undefined),
    );
    port.emit(createSemanticSourceStart(
      'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));

    expect(port.messages[0]!.proofs.some((proof) =>
      proof.kind === 'structural-menu' &&
      proof.triggerNodeId === nodeId(document.querySelector('#trigger')!)))
      .toBe(false);
    session.dispose();
  });

  it.each([
    [
      'a link, an arrow button and a list',
      `<nav><ul><li id="wrapper"><a id="trigger" href="/shop">Shop</a>
        <button id="arrow" aria-label="Open submenu"></button>
        <ul id="panel" class="collapsed"><li><a href="/a">Alpha</a></li></ul>
      </li></ul></nav>`,
    ],
    [
      'a panel with a search box',
      `<nav><ul><li id="wrapper"><a id="trigger" href="/shop">Shop</a>
        <div id="panel" class="collapsed"><input type="search" placeholder="Search">
          <a href="/a">Alpha</a></div>
      </li></ul></nav>`,
    ],
    [
      'a panel with a dropdown',
      `<nav><ul><li id="wrapper"><a id="trigger" href="/shop">Shop</a>
        <div id="panel" class="collapsed"><a href="/a">Alpha</a>
          <select><option>English</option></select></div>
      </li></ul></nav>`,
    ],
    [
      'a button and a list outside navigation, a header or a list',
      `<main><div id="wrapper"><button id="trigger">Row actions</button>
        <ul id="panel" class="collapsed"><li><a href="/a">Alpha</a></li></ul>
      </div></main>`,
    ],
  ] as const)('infers a menu from %s (D132)', (_, body) => {
    const { document, window } = parseHTML(`<html><body>${body}</body></html>`);
    installPaintedTabFixture(document, window as unknown as Window);
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(
      port,
      document,
      window,
      'isolated-html',
      undefined,
      structuralMenuStyle((element) =>
        element.classList.contains('collapsed') ? 'display' : undefined),
    );
    port.emit(createSemanticSourceStart(
      'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));
    const batch = port.messages[0]!;
    // One proof, naming the first trigger; the shape says the rest.
    expect(batch.proofs.filter((proof) => proof.kind === 'structural-menu'))
      .toEqual([expect.objectContaining({
        containerNodeId: nodeId(document.querySelector('#wrapper')!),
        triggerNodeId: nodeId(document.querySelector('#trigger')!),
        panelNodeId: nodeId(document.querySelector('#panel')!),
      })]);
    const menuText = batch.records.filter((record) =>
      record.gate === 'disclosureContent').map((record) => record.text);
    expect(menuText).toEqual(['Alpha']);
    // An option's text is its label, never menu text.
    expect(batch.records.filter((record) => record.presentation === 'text')
      .map((record) => record.text)).not.toContain('English');
    session.dispose();
  });

  it('reads the labels of a dropdown in a menu\'s collapsed panel, and of none hidden elsewhere', () => {
    // The mirror may open the panel for the reader, and drew no dropdown in
    // it: its options had no labels until the page itself showed the menu.
    const prose = 'The council met on the quay and voted on the registers of the town hall. '
      .repeat(80);
    const page = (scope: typeof FULL_VISIBLE_REPLICA_READ_SCOPE) => {
      const { document, window } = parseHTML(`<html><body><form>
        <nav><ul><li id="wrapper"><a id="trigger" href="/shop">Shop</a>
          <div id="panel" class="collapsed"><a href="/a">Alpha</a>
            <select id="pick"><option id="en">English</option>
              <option id="ja" selected>Japanese</option><option hidden>Gone</option></select>
            <div class="collapsed"><select><option>Buried</option></select></div>
          </div></li></ul></nav>
        <div class="collapsed"><select><option>Elsewhere</option></select></div>
        <div><a href="/story">Headline</a>
          <div class="collapsed"><p>${prose}</p><select><option>Unread</option></select></div>
        </div></form></body></html>`);
      installPaintedTabFixture(document, window as unknown as Window);
      // In Chrome nothing under `display: none` has a box.
      for (const element of document.querySelectorAll('.collapsed *')) {
        Object.defineProperty(element, 'getClientRects', {
          configurable: true,
          value: () => Object.assign([], { item: () => null }) as DOMRectList,
        });
      }
      const pick = document.querySelector<HTMLSelectElement>('#pick')!;
      const ja = document.querySelector<HTMLOptionElement>('#ja')!;
      Object.defineProperties(pick, {
        selectedOptions: { configurable: true, value: [ja] },
        multiple: { configurable: true, value: false },
      });
      const style = structuralMenuStyle((element) =>
        element.classList.contains('collapsed') ? 'display' : undefined);
      // The label rules ask the page's own window and name `Node`.
      Object.defineProperty(window, 'getComputedStyle', {
        configurable: true,
        value: style,
      });
      const globalNode = Object.getOwnPropertyDescriptor(globalThis, 'Node');
      Object.defineProperty(globalThis, 'Node', {
        configurable: true,
        writable: true,
        value: (window as unknown as { Node: typeof Node }).Node,
      });
      const port = new FakeSemanticPort(
        createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
      );
      const session = createSession(
        port, document, window, 'isolated-html', undefined, style,
      );
      let batch: SemanticSourceBatch;
      try {
        port.emit(createSemanticSourceStart('isolated-html', identity, scope));
        batch = port.messages[0]!;
      } finally {
        session.dispose();
        if (globalNode) Object.defineProperty(globalThis, 'Node', globalNode);
        else delete (globalThis as { Node?: unknown }).Node;
      }
      return {
        menus: batch.proofs.filter((proof) => proof.kind === 'structural-menu').length,
        labels: batch.records.filter((record) => record.presentation === 'label' &&
          record.tagName === 'option').map((record) => record.text),
        selected: batch.proofs.flatMap((proof) => proof.kind === 'select-state' &&
          proof.nodeId === nodeId(pick) ? [proof.selectedOptionNodeIds] : []),
        selection: batch.records.filter((record) =>
          record.presentation === 'selection').map((record) => record.text),
        ja: nodeId(ja),
      };
    };
    const full = page(FULL_VISIBLE_REPLICA_READ_SCOPE);
    expect(full.menus).toBe(1);
    // Not the option the page hides, the dropdown in a block that stays
    // hidden, the one in a hidden block that is no menu, nor the one beside
    // an article's hidden text outside a list or navigation (no menu since
    // D219 offers a block of prose beside a link in a list).
    expect(full.labels).toEqual(['English', 'Japanese']);
    expect(full.selected).toEqual([[full.ja]]);
    expect(full.selection).toEqual(['Japanese']);
    // Standard reads labels and menus, and no choice.
    const standard = page(STANDARD_REPLICA_READ_SCOPE);
    expect(standard.labels).toEqual(['English', 'Japanese']);
    expect(standard.selected).toEqual([]);
    expect(standard.selection).toEqual([]);
    // Where no menu is offered, nothing in its panel is read.
    const noMenus = page({ ...FULL_VISIBLE_REPLICA_READ_SCOPE, disclosureContent: false });
    expect(noMenus).toMatchObject({ menus: 0, labels: [], selected: [], selection: [] });
    expect(page(PAGE_ONLY_REPLICA_READ_SCOPE))
      .toMatchObject({ menus: 0, labels: [], selected: [], selection: [] });
  });

  it('reads a dropdown by the page\'s own rule again once the page shows the panel', () => {
    // Collapsed, the panel is read as the mirror opens it, and the mirror
    // shows what a fade hides in it. Shown by the page, it is the page that
    // says what is hidden.
    const { document, window } = parseHTML(`<html><body><form>
      <nav><ul><li id="wrapper"><a id="trigger" href="/shop">Shop</a>
        <div id="panel"><a href="/a">Alpha</a>
          <select id="plain"><option>Plain</option></select>
          <div id="veiled"><select><option>Veiled</option></select></div>
          <select id="own"><option>Own</option></select>
        </div></li></ul></nav></form></body></html>`);
    installPaintedTabFixture(document, window as unknown as Window);
    const panel = document.querySelector('#panel')!;
    // A block that fades in once the menu is open, and a dropdown the page
    // hides by a `visibility` of its own.
    const veiled = document.querySelector('#veiled')!;
    const own = document.querySelector('#own')!;
    let collapsed = true;
    for (const select of document.querySelectorAll('select')) {
      Object.defineProperties(select, {
        // In Chrome nothing under `display: none` has a box.
        getClientRects: {
          configurable: true,
          value: () => collapsed
            ? Object.assign([], { item: () => null }) as DOMRectList
            : paintedRectList(),
        },
        getBoundingClientRect: {
          configurable: true,
          value: () => ({ left: 0, top: 0, right: 320, bottom: 40, width: 320, height: 40 }),
        },
        selectedOptions: { configurable: true, value: [] },
        multiple: { configurable: true, value: false },
      });
    }
    const base = structuralMenuStyle((element) =>
      element === panel && collapsed
        ? 'display'
        : element === veiled || element === own ? 'visibility' : undefined);
    // What the mirror's own answer for a dropdown reads besides.
    const style = ((element: Element) => ({
      ...base(element),
      position: 'static', overflow: 'visible', width: 'auto', height: 'auto',
      left: 'auto', top: 'auto', transform: 'none', clip: 'auto', clipPath: 'none',
    })) as unknown as Window['getComputedStyle'];
    Object.defineProperty(window, 'getComputedStyle', { configurable: true, value: style });
    const globalNode = Object.getOwnPropertyDescriptor(globalThis, 'Node');
    Object.defineProperty(globalThis, 'Node', {
      configurable: true,
      writable: true,
      value: (window as unknown as { Node: typeof Node }).Node,
    });
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(port, document, window, 'isolated-html', undefined, style);
    const labels = (batch: SemanticSourceBatch) => batch.records.filter((record) =>
      record.presentation === 'label' && record.tagName === 'option')
      .map((record) => record.text);
    try {
      port.emit(createSemanticSourceStart(
        'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
      ));
      const first = port.messages[0]!;
      expect(first.proofs).toContainEqual(expect.objectContaining({
        kind: 'structural-menu', expanded: false,
      }));
      // The dropdown the page hides by its own rule is unread from the
      // start: the mirror does not draw it in the menu it opens.
      expect(labels(first)).toEqual(['Plain', 'Veiled']);

      collapsed = false;
      port.emit(createSemanticSourceAck(
        identity, first.policyFingerprint, first.sequence,
      ));
      session.refresh();
      const second = port.messages[1]!;
      expect(second.proofs).toContainEqual(expect.objectContaining({
        kind: 'structural-menu', expanded: true,
      }));
      expect(labels(second)).toEqual(['Plain']);
    } finally {
      session.dispose();
      if (globalNode) Object.defineProperty(globalThis, 'Node', globalNode);
      else delete (globalThis as { Node?: unknown }).Node;
    }
  });

  it.each([
    [
      'a credential field in the panel',
      `<nav><ul><li id="wrapper"><a id="trigger" href="/in">Sign in</a>
        <div id="panel" class="collapsed"><input type="password">
          <a href="/a">Alpha</a></div>
      </li></ul></nav>`,
    ],
    [
      'a button beside a block outside navigation (an accordion, a dialog)',
      `<main><div id="wrapper"><button id="trigger">Section</button>
        <div id="panel" class="collapsed"><a href="/a">Alpha</a></div>
      </div></main>`,
    ],
    [
      'a link, an arrow button and a list outside navigation',
      `<main><div id="wrapper"><a id="trigger" href="/shop">Shop</a>
        <button id="arrow">v</button>
        <ul id="panel" class="collapsed"><li><a href="/a">Alpha</a></li></ul>
      </div></main>`,
    ],
    [
      'three triggers',
      `<nav><ul><li id="wrapper"><a id="trigger" href="/shop">Shop</a>
        <button>v</button><button>w</button>
        <ul id="panel" class="collapsed"><li><a href="/a">Alpha</a></li></ul>
      </li></ul></nav>`,
    ],
  ] as const)('does not infer a menu from %s (D132)', (_, body) => {
    const { document, window } = parseHTML(`<html><body>${body}</body></html>`);
    installPaintedTabFixture(document, window as unknown as Window);
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(
      port,
      document,
      window,
      'isolated-html',
      undefined,
      structuralMenuStyle((element) =>
        element.classList.contains('collapsed') ? 'display' : undefined),
    );
    port.emit(createSemanticSourceStart(
      'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));
    expect(port.messages[0]!.proofs.some((proof) =>
      proof.kind === 'structural-menu')).toBe(false);
    expect(port.messages[0]!.records.map((record) => record.text))
      .not.toContain('Alpha');
    session.dispose();
  });

  it('reports a hover menu open while the source page shows it (D82)', () => {
    // A CSS :hover menu changes no DOM on the page; only the painted state of
    // its panel tells the replica to show it.
    const { document, window } = parseHTML(`<html><body><header><ul>
      <li id="wrapper"><a id="trigger">Transfers</a>
        <ul id="panel"><li><a>One-off transfer</a></li></ul></li>
      </ul></header></body></html>`);
    installPaintedTabFixture(document, window as unknown as Window);
    const panel = document.querySelector('#panel')!;
    let hovered = false;
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(
      port,
      document,
      window,
      'isolated-html',
      undefined,
      structuralMenuStyle((element) =>
        element === panel && !hovered ? 'visibility' : undefined),
    );
    port.emit(createSemanticSourceStart(
      'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));
    const first = port.messages[0]!.proofs.find(
      (proof) => proof.kind === 'structural-menu',
    );
    expect(first).toEqual(expect.objectContaining({ expanded: false }));

    hovered = true;
    port.emit(createSemanticSourceAck(
      identity,
      port.messages[0]!.policyFingerprint,
      port.messages[0]!.sequence,
    ));
    session.refresh();
    expect(port.messages[1]!.proofs).toContainEqual(expect.objectContaining({
      kind: 'structural-menu',
      relationId: first?.kind === 'structural-menu' ? first.relationId : '',
      expanded: true,
    }));
    session.dispose();
  });

  it('reads a menu again when its fade-out ends (D132)', () => {
    // The page closes a menu that fades out: when that change is read the
    // panel is still painted, and nothing in the DOM changes once the
    // transition is over. The mirror kept the menu open.
    const { document, window } = parseHTML(`<html><body><main>
      <div id="wrapper"><button id="trigger">Row actions</button>
        <ul id="panel"><li><a href="/a">Alpha</a></li></ul></div>
      </main></body></html>`);
    installPaintedTabFixture(document, window as unknown as Window);
    const panel = document.querySelector('#panel')!;
    let painted = false;
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(
      port,
      document,
      window,
      'isolated-html',
      undefined,
      structuralMenuStyle((element) =>
        element === panel && !painted ? 'visibility' : undefined),
    );
    const acknowledge = (): void => {
      const last = port.messages.at(-1)!;
      port.emit(createSemanticSourceAck(
        identity, last.policyFingerprint, last.sequence,
      ));
    };
    const expanded = (): boolean | undefined => {
      const proof = port.messages.at(-1)!.proofs.find((candidate) =>
        candidate.kind === 'structural-menu');
      return proof?.kind === 'structural-menu' ? proof.expanded : undefined;
    };
    port.emit(createSemanticSourceStart(
      'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));
    expect(expanded()).toBe(false);

    painted = true;
    acknowledge();
    session.refresh();
    expect(expanded()).toBe(true);

    // The class that closes it is gone; the panel is still fading.
    acknowledge();
    session.refresh();
    expect(port.messages).toHaveLength(2);
    painted = false;
    panel.dispatchEvent(new (window as unknown as Window & typeof globalThis)
      .Event('transitionend', { bubbles: true }));
    expect(port.messages).toHaveLength(3);
    expect(expanded()).toBe(false);

    // A transition that ends elsewhere on the page reads nothing.
    acknowledge();
    document.querySelector('main')!.dispatchEvent(
      new (window as unknown as Window & typeof globalThis)
        .Event('transitionend', { bubbles: true }),
    );
    expect(port.messages).toHaveLength(3);
    session.dispose();
  });

  it('sends no disabled-state proof for a plain link and sends it after menu proofs', () => {
    const { document, window } = parseHTML(`<html><body>
      <a id="link" href="/about">About</a><button id="button">Go</button>
      <nav><div id="wrapper"><button id="trigger">Products</button>
        <div id="panel" class="collapsed"><a href="/books">Accounting</a></div>
      </div></nav></body></html>`);
    installPaintedTabFixture(document, window as unknown as Window);
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(
      port,
      document,
      window,
      'isolated-html',
      undefined,
      structuralMenuStyle((element) =>
        element.classList.contains('collapsed') ? 'display' : undefined),
    );
    port.emit(createSemanticSourceStart(
      'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));

    const proofs = port.messages[0]!.proofs;
    const controlStates = proofs.filter((proof) => proof.kind === 'control-state');
    expect(controlStates.map((proof) =>
      proof.kind === 'control-state' ? proof.nodeId : 0)).not.toContain(
      nodeId(document.querySelector('#link')!),
    );
    expect(controlStates.map((proof) =>
      proof.kind === 'control-state' ? proof.nodeId : 0)).toContain(
      nodeId(document.querySelector('#button')!),
    );
    const menuIndex = proofs.findIndex((proof) => proof.kind === 'structural-menu');
    expect(menuIndex).toBeGreaterThanOrEqual(0);
    expect(menuIndex).toBeLessThan(
      proofs.findIndex((proof) => proof.kind === 'control-state'),
    );
    session.dispose();
  });

  it('produces batches the receiver accepts on a page with links, a select and a menu', () => {
    // Before D62 every plain link carried a disabled-state proof the receiver
    // refuses, and one refused proof drops the whole batch: no option labels,
    // menus or tab states reached the replica on a real page.
    const markup = (stripped: boolean) => `<html><body>
      <a id="link" href="/about">About</a><button id="button">Go</button>
      <select id="lang"><option>English</option><option>Deutsch</option></select>
      <select id="stated"${stripped ? '' : ' role="combobox"'}><option>Français</option></select>
      <select id="widget" role="button"><option>Withheld</option></select>
      <nav><div id="wrapper"><button id="trigger"${stripped
        ? ''
        : ' aria-expanded="false" aria-haspopup="menu"'}>Products</button>
        <div id="panel" class="collapsed"><a href="/books">Accounting</a></div>
      </div></nav></body></html>`;
    const source = parseHTML(markup(false));
    // The replica is the sanitized page: private ARIA state is stripped.
    const replica = parseHTML(markup(true));
    installPaintedTabFixture(source.document, source.window as unknown as Window);
    const style = structuralMenuStyle((element) =>
      element.classList.contains('collapsed') ? 'display' : undefined);
    // Option labels are read through the page's own window and need a box.
    const pageStyle = Object.getOwnPropertyDescriptor(
      source.window,
      'getComputedStyle',
    );
    const globalNode = Object.getOwnPropertyDescriptor(globalThis, 'Node');
    Object.defineProperty(globalThis, 'Node', {
      configurable: true,
      writable: true,
      value: (source.window as unknown as { Node: typeof Node }).Node,
    });
    Object.defineProperty(source.window, 'getComputedStyle', {
      configurable: true,
      value: style,
    });
    for (const id of ['#lang', '#stated', '#widget']) {
      Object.defineProperty(source.document.querySelector(id), 'getBoundingClientRect', {
        configurable: true,
        value: () => ({ left: 0, top: 0, right: 120, bottom: 24, width: 120, height: 24 }),
      });
    }
    const mirrored = new Map<number, Node>();
    const pair = (from: Node, to: Node): void => {
      mirrored.set(nodeId(from), to);
      const fromChildren = [...from.childNodes];
      const toChildren = [...to.childNodes];
      fromChildren.forEach((child, index) => {
        if (toChildren[index]) pair(child, toChildren[index]!);
      });
    };
    pair(source.document.documentElement, replica.document.documentElement);
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(
      port,
      source.document,
      source.window,
      'isolated-html',
      undefined,
      style,
    );
    port.emit(createSemanticSourceStart(
      'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));
    const receiver = new SemanticSourceReceiver({
      document: identity,
      replicaDocument: replica.document as unknown as Document,
      resolveNode: (id) => mirrored.get(id),
    });

    try {
      expect(receiver.applyBatch(port.messages[0]!)).toBeDefined();
      // A select that states its own implicit `combobox` role reads like a
      // plain one (D98); any other activation role still withholds labels.
      expect([...replica.document.querySelectorAll('option')].map((option) =>
        option.getAttribute('label'))).toEqual(['English', 'Deutsch', 'Français', null]);
    } finally {
      session.dispose();
      if (pageStyle) {
        Object.defineProperty(source.window, 'getComputedStyle', pageStyle);
      } else {
        delete (source.window as { getComputedStyle?: unknown }).getComputedStyle;
      }
      if (globalNode) Object.defineProperty(globalThis, 'Node', globalNode);
      else delete (globalThis as { Node?: unknown }).Node;
    }
  });

  it.each(['content-visibility', 'opacity'] as const)(
    'infers a structural menu collapsed with %s',
    (collapse) => {
      const { document, window } = parseHTML(`<html><body><nav>
        <div id="wrapper"><button id="trigger">Resources</button>
          <div id="panel"><a href="/school">Startup School</a></div>
        </div></nav></body></html>`);
      installPaintedTabFixture(document, window as unknown as Window);
      const panel = document.querySelector('#panel')!;
      const port = new FakeSemanticPort(
        createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
      );
      const session = createSession(
        port,
        document,
        window,
        'isolated-html',
        undefined,
        structuralMenuStyle((element) => element === panel ? collapse : undefined),
      );

      port.emit(createSemanticSourceStart(
        'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
      ));
      expect(port.messages[0]!.proofs).toContainEqual(expect.objectContaining({
        kind: 'structural-menu',
        panelNodeId: nodeId(panel),
      }));
      session.dispose();
    },
  );

  it.each([
    ['faded out', 'opacity'],
    ['of no size and clipping', 'clip'],
  ] as const)(
    'rejects a structural menu beneath a flat-tree ancestor that is %s',
    (_name, how) => {
      const { document, window } = parseHTML(`<html><body><section id="outer"><nav>
        <div id="wrapper"><button id="trigger">Resources</button>
          <div id="panel"><a href="/school">Startup School</a></div>
        </div></nav></section></body></html>`);
      installPaintedTabFixture(document, window as unknown as Window);
      const outer = document.querySelector('#outer')!;
      const panel = document.querySelector('#panel')!;
      if (how === 'clip') {
        Object.defineProperty(outer, 'getClientRects', {
          configurable: true,
          value: () => Object.assign([], { item: () => null }) as DOMRectList,
        });
      }
      const style = structuralMenuStyle((element) =>
        element === panel
          ? 'display'
          : element === outer && how === 'opacity' ? 'opacity' : undefined);
      const port = new FakeSemanticPort(
        createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
      );
      const session = createSession(
        port,
        document,
        window,
        'isolated-html',
        undefined,
        ((element: Element) => {
          const computed = style(element);
          if (element !== outer || how !== 'clip') return computed;
          return {
            ...computed,
            overflowX: 'hidden',
            overflowY: 'hidden',
            getPropertyValue: (name: string) =>
              name === 'overflow-x' || name === 'overflow-y'
                ? 'hidden'
                : computed.getPropertyValue(name),
          };
        }) as Window['getComputedStyle'],
      );

      port.emit(createSemanticSourceStart(
        'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
      ));
      expect(port.messages[0]!.proofs.some((proof) =>
        proof.kind === 'structural-menu')).toBe(false);
      expect(port.messages[0]!.records.map((record) => record.text))
        .not.toContain('Startup School');
      session.dispose();
    },
  );

  it('offers a structural menu inside an ancestor of no height that clips nothing (D135)', () => {
    // A header of no height whose menu bar hangs out of it is drawn, and so
    // is the bar. The box-less ancestor used to count as not painted, and
    // nothing inside one was ever proven painted.
    const { document, window } = parseHTML(`<html><body><section id="outer"><nav>
      <div id="wrapper"><button id="trigger">Resources</button>
        <div id="panel"><a href="/school">Startup School</a></div>
      </div></nav></section></body></html>`);
    installPaintedTabFixture(document, window as unknown as Window);
    const outer = document.querySelector('#outer')!;
    const panel = document.querySelector('#panel')!;
    Object.defineProperty(outer, 'getClientRects', {
      configurable: true,
      value: () => Object.assign([], { item: () => null }) as DOMRectList,
    });
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(
      port,
      document,
      window,
      'isolated-html',
      undefined,
      structuralMenuStyle((element) => element === panel ? 'display' : undefined),
    );

    port.emit(createSemanticSourceStart(
      'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));
    expect(port.messages[0]!.proofs).toContainEqual(expect.objectContaining({
      kind: 'structural-menu',
      panelNodeId: nodeId(panel),
    }));
    session.dispose();
  });

  describe('a site menu whose panel sits inside a wrapper', () => {
    /**
     * Reads a page once. `collapsed` elements are `display: none`, `boxless`
     * ones have no rectangle (as a block of no height has none in Chrome),
     * `clipping` ones clip their overflow.
     */
    const read = (
      markup: string,
      shape: {
        readonly collapsed?: string;
        readonly boxless?: string;
        readonly clipping?: string;
        /** Placed out of the flow (`position: absolute`); `#panel` unless said. */
        readonly positioned?: string;
        /** The same by `position: fixed`. */
        readonly fixed?: string;
      } = {},
    ) => {
      const { document, window } = parseHTML(`<html><body>${markup}</body></html>`);
      installPaintedTabFixture(document, window as unknown as Window);
      const matching = (selector: string | undefined) =>
        new Set<Element>(selector ? [...document.querySelectorAll(selector)] : []);
      const collapsed = matching(shape.collapsed ?? '#panel');
      const clipping = matching(shape.clipping);
      const positioned = matching(shape.positioned ?? '#panel');
      const fixed = matching(shape.fixed);
      for (const element of matching(shape.boxless)) {
        Object.defineProperty(element, 'getClientRects', {
          configurable: true,
          value: () => Object.assign([], { item: () => null }) as DOMRectList,
        });
      }
      const style = structuralMenuStyle((element) =>
        collapsed.has(element) ? 'display' : undefined);
      const port = new FakeSemanticPort(
        createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
      );
      const session = createSession(
        port,
        document,
        window,
        'isolated-html',
        undefined,
        ((element: Element) => {
          const computed = {
            ...style(element),
            position: fixed.has(element)
              ? 'fixed'
              : positioned.has(element) ? 'absolute' : 'static',
          };
          if (!clipping.has(element)) return computed;
          return {
            ...computed,
            overflowX: 'hidden',
            overflowY: 'hidden',
            getPropertyValue: (name: string) =>
              name === 'overflow-x' || name === 'overflow-y'
                ? 'hidden'
                : computed.getPropertyValue(name),
          };
        }) as Window['getComputedStyle'],
      );
      port.emit(createSemanticSourceStart(
        'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
      ));
      const batch = port.messages[0]!;
      const menus = batch.proofs.filter((proof) => proof.kind === 'structural-menu');
      const idOf = (wanted: number | undefined) => wanted === undefined
        ? undefined
        : [...document.querySelectorAll('[id]')].find((element) =>
            nodeId(element) === wanted)?.id;
      return {
        document,
        session,
        port,
        collapsed,
        menus: menus.map((menu) => menu.kind === 'structural-menu'
          ? [idOf(menu.containerNodeId), idOf(menu.triggerNodeId), idOf(menu.panelNodeId)].join(' ')
          : ''),
        hiddenText: batch.records.filter((record) =>
          record.gate === 'disclosureContent').map((record) => record.text),
      };
    };
    const item = (held: string) => `<nav><ul><li id="item">
      <a id="trigger" href="/products">Products</a>${held}</li></ul></nav>`;
    const list = '<ul id="panel"><li><a href="/alpha">Alpha</a></li><li><a href="/beta">Beta</a></li></ul>';

    it('offers it in a wrapper of no height', () => {
      // A header's `position: relative; height: 0` block around an absolutely
      // placed list: the wrapper has no box to prove painted, and the panel
      // was looked for among the item's own children only.
      const page = read(item(`<div id="wrap">\n${list}</div>`), { boxless: '#wrap' });
      expect(page.menus).toEqual(['item trigger panel']);
      expect(page.hiddenText).toEqual(['Alpha', 'Beta']);
      expect(page.port.messages[0]!.proofs).toContainEqual(expect.objectContaining({
        kind: 'structural-menu', expanded: false, gate: 'disclosureContent',
      }));
      page.session.dispose();
    });

    it('looks through one wrapper, and only one that takes no room', () => {
      // A wrapper with a box is a card's body or a section: what it hides
      // is no menu's panel. Nor is a block that would open in the flow of
      // its wrapper (an answer under a question), nor what sits two
      // wrappers down.
      const boxed = read(item(`<div id="wrap">${list}</div>`));
      expect(boxed.menus).toEqual([]);
      expect(boxed.hiddenText).toEqual([]);
      boxed.session.dispose();
      const inFlow = read(
        item(`<div id="wrap">${list}</div>`),
        { boxless: '#wrap', positioned: '#none' },
      );
      expect(inFlow.menus).toEqual([]);
      expect(inFlow.hiddenText).toEqual([]);
      inFlow.session.dispose();
      // A panel fixed to the window is out of the flow too.
      const pinned = read(
        item(`<div id="wrap">${list}</div>`),
        { boxless: '#wrap', positioned: '#none', fixed: '#panel' },
      );
      expect(pinned.menus).toEqual(['item trigger panel']);
      pinned.session.dispose();
      // The item's own child needs no position: a list that opens in the
      // flow under its link is a menu, as it always was.
      const direct = read(item(list), { positioned: '#none' });
      expect(direct.menus).toEqual(['item trigger panel']);
      direct.session.dispose();
      const deep = read(
        item(`<div id="wrap"><div id="inner">${list}</div></div>`),
        { boxless: '#wrap, #inner' },
      );
      expect(deep.menus).toEqual([]);
      expect(deep.hiddenText).toEqual([]);
      deep.session.dispose();
    });

    it('offers no menu for a panel that its wrapper component does not slot', () => {
      // A light child of a component whose root has no slot for it is drawn
      // nowhere, and Chrome 138 computes `display: none` for it.
      const page = (slotted: boolean, shut = false) => {
        const { document, window } = parseHTML(`<html><body>${
          item(`<x-wrap id="wrap">${list}</x-wrap>`)
        }</body></html>`);
        installPaintedTabFixture(document, window as unknown as Window);
        const wrap = document.querySelector('#wrap')!;
        const panel = document.querySelector('#panel')!;
        const root = wrap.attachShadow({ mode: 'open' });
        root.innerHTML = slotted
          ? '<div id="around"><slot></slot></div>'
          : '<p>Nothing slotted</p>';
        const around = root.querySelector('#around');
        const empty = () => Object.assign([], { item: () => null }) as DOMRectList;
        for (const element of [wrap, ...root.querySelectorAll('*')]) {
          Object.defineProperty(element, 'getClientRects', { configurable: true, value: empty });
        }
        if (slotted) {
          Object.defineProperty(panel, 'assignedSlot', {
            configurable: true,
            value: root.querySelector('slot'),
          });
        }
        const port = new FakeSemanticPort(
          createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
        );
        // `shut`: the root keeps its slot in a box that is itself hidden.
        const style = structuralMenuStyle((element) =>
          element === panel || (shut && element === around) ? 'display' : undefined);
        const session = createSession(
          port, document, window, 'isolated-html', undefined,
          ((element: Element) => ({
            ...style(element),
            position: element === panel ? 'absolute' : 'static',
          })) as unknown as Window['getComputedStyle'],
        );
        port.emit(createSemanticSourceStart(
          'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
        ));
        const batch = port.messages[0]!;
        session.dispose();
        return {
          menus: batch.proofs.filter((proof) => proof.kind === 'structural-menu').length,
          hiddenText: batch.records.filter((record) =>
            record.gate === 'disclosureContent').map((record) => record.text),
        };
      };
      expect(page(false)).toEqual({ menus: 0, hiddenText: [] });
      expect(page(true)).toEqual({ menus: 1, hiddenText: ['Alpha', 'Beta'] });
      // Slotted into a box of the root that is hidden: the box hides it,
      // not its own style, and nothing the mirror opens would show it.
      expect(page(true, true)).toEqual({ menus: 0, hiddenText: [] });
    });

    it('asks the same of a panel in a closed root that assigns its slots by script', () => {
      // Where a script fills the slots a panel has the slot the script gave
      // it, whatever its `slot` attribute says, and none where the script
      // gave it none: the rendered parent is read as the mirror reads it.
      const page = (assigned: boolean) => {
        const { document, window } = parseHTML(`<html><body>${
          item(`<x-wrap id="wrap">${list}</x-wrap>`)
        }</body></html>`);
        installPaintedTabFixture(document, window as unknown as Window);
        const wrap = document.querySelector('#wrap')!;
        const panel = document.querySelector('#panel')!;
        panel.setAttribute('slot', 'no-such-slot');
        const reader = closedRootReader();
        installSourceShadowRootReader(document as unknown as Document, reader.read);
        const root = reader.attach(
          wrap,
          '<div id="around"><slot id="filled"></slot></div><slot id="other"></slot>',
        );
        Object.defineProperty(root, 'slotAssignment', { configurable: true, value: 'manual' });
        const filled = root.querySelector('#filled')!;
        Object.defineProperty(filled, 'assignedNodes', {
          configurable: true,
          value: () => assigned ? [panel] : [],
        });
        Object.defineProperty(root.querySelector('#other')!, 'assignedNodes', {
          configurable: true,
          value: () => [],
        });
        // Chrome reads null for a node slotted into a closed root.
        Object.defineProperty(panel, 'assignedSlot', { configurable: true, value: null });
        const empty = () => Object.assign([], { item: () => null }) as DOMRectList;
        for (const element of [wrap, ...root.querySelectorAll('*')]) {
          Object.defineProperty(element, 'getClientRects', { configurable: true, value: empty });
        }
        const port = new FakeSemanticPort(
          createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
        );
        const style = structuralMenuStyle((element) =>
          element === panel ? 'display' : undefined);
        const session = createSession(
          port, document, window, 'isolated-html', undefined,
          ((element: Element) => ({
            ...style(element),
            position: element === panel ? 'absolute' : 'static',
          })) as unknown as Window['getComputedStyle'],
        );
        port.emit(createSemanticSourceStart(
          'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
        ));
        const batch = port.messages[0]!;
        session.dispose();
        return {
          menus: batch.proofs.filter((proof) => proof.kind === 'structural-menu').length,
          hiddenText: batch.records.filter((record) =>
            record.gate === 'disclosureContent').map((record) => record.text),
        };
      };
      expect(page(true)).toEqual({ menus: 1, hiddenText: ['Alpha', 'Beta'] });
      expect(page(false)).toEqual({ menus: 0, hiddenText: [] });
    });

    it('takes the outermost collapsed element for the panel', () => {
      // A hidden block around one list is the panel itself, as it was: what
      // it wraps is not looked at once it is found collapsed.
      const page = read(item(`<div id="panel"><ul id="inner"><li><a href="/alpha">Alpha</a></li></ul></div>`));
      expect(page.menus).toEqual(['item trigger panel']);
      page.session.dispose();
      const both = read(
        item(`<div id="panel"><ul id="inner"><li><a href="/alpha">Alpha</a></li></ul></div>`),
        { collapsed: '#panel, #inner' },
      );
      expect(both.menus).toEqual(['item trigger panel']);
      both.session.dispose();
    });

    it('offers none where the wrapper clips, holds something else, or nothing collapsed', () => {
      const none = (held: string, shape: Parameters<typeof read>[1] = {}) => {
        const page = read(item(held), shape);
        const result = { menus: page.menus, hiddenText: page.hiddenText };
        page.session.dispose();
        return result;
      };
      const refused = { menus: [], hiddenText: [] };
      // A block of no height that clips: the page can never show the list.
      expect(none(`<div id="wrap">${list}</div>`, { boxless: '#wrap', clipping: '#wrap' }))
        .toEqual(refused);
      // Text or a second element beside the list: not a wrapper.
      expect(none(`<div id="wrap">Sale ${list}</div>`, { boxless: '#wrap' }))
        .toEqual(refused);
      expect(none(`<div id="wrap"><span></span>${list}</div>`, { boxless: '#wrap' }))
        .toEqual(refused);
      // Nothing hidden anywhere: no menu.
      expect(none(`<div id="wrap">${list}</div>`, { boxless: '#wrap', collapsed: '#none' }))
        .toEqual(refused);
      // A hidden link in a wrapper is the page's mobile copy, not a panel.
      expect(none(
        '<div id="wrap"><a id="panel" href="/m">Mobile</a></div>',
        { boxless: '#wrap' },
      )).toEqual(refused);
      // A wrapper that something above hides is not shown itself.
      expect(none(
        `<div id="wrap">${list}</div>`,
        { boxless: '#wrap', collapsed: '#panel, nav' },
      )).toEqual(refused);
    });

    it('makes no menu of what is none as the item\'s own child', () => {
      // What a wrapper holds is judged as the item's own child is. The
      // wrapper adds demands of its own (no box, a panel out of the flow)
      // and takes none away: each of these is refused both ways. (Much text
      // that is not links is offered since D219.)
      const outside = (held: string) => `<div id="item">
        <a id="trigger" href="/products">Products</a>${held}</div>`;
      const besideButton = (held: string) => `<div id="item">
        <button id="trigger" type="button">More</button>${held}</div>`;
      const shapes: readonly (readonly [string, (held: string) => string, string])[] = [
        ['a hidden link (the mobile copy of a link)', item,
          '<a id="panel" href="/m">Mobile</a>'],
        ['a password field', item,
          '<div id="panel"><a href="/in">Sign in</a><input type="password" name="p"></div>'],
        ['a list beside a link outside navigation', outside, list],
        ['a block beside a button outside navigation', besideButton,
          '<div id="panel"><a href="/alpha">Alpha</a> <a href="/beta">Beta</a></div>'],
      ];
      for (const [name, around, panel] of shapes) {
        const direct = read(around(panel));
        expect(direct.menus, `${name}, the item's own child`).toEqual([]);
        direct.session.dispose();
        const wrapped = read(around(`<div id="wrap">${panel}</div>`), { boxless: '#wrap' });
        expect(wrapped.menus, `${name}, in a wrapper`).toEqual([]);
        expect(wrapped.hiddenText, `${name}, in a wrapper`).toEqual([]);
        wrapped.session.dispose();
      }
      // The control: the same list in navigation is a menu both ways, and a
      // list beside a button anywhere.
      for (const [around, held] of [
        [item, list],
        [item, `<div id="wrap">${list}</div>`],
        [besideButton, list],
        [besideButton, `<div id="wrap">${list}</div>`],
      ] as const) {
        const page = read(around(held), { boxless: '#wrap' });
        expect(page.menus, held).toEqual(['item trigger panel']);
        page.session.dispose();
      }
    });

    it('offers a menu for a large block of prose inside a wrapper (D219)', () => {
      // Refused since D134; the owner's D218 offers it.
      const prose = 'The council met on the quay and voted on the registers of the town hall. '
        .repeat(80);
      const page = read(item(
        `<div id="wrap"><div id="panel"><p>${prose}</p><a href="/more">Read more</a></div></div>`,
      ), { boxless: '#wrap' });
      expect(page.menus).toEqual(['item trigger panel']);
      page.session.dispose();
    });

    it('offers a menu whose own item has no box, and none where that item clips', () => {
      // A list item whose link floats has no height; its menu hangs out of it.
      const floated = read(item(list), { boxless: '#item' });
      expect(floated.menus).toEqual(['item trigger panel']);
      floated.session.dispose();
      const clipped = read(item(list), { boxless: '#item', clipping: '#item' });
      expect(clipped.menus).toEqual([]);
      expect(clipped.hiddenText).toEqual([]);
      clipped.session.dispose();
    });

    it('keeps the menu while the page itself shows the panel in its wrapper', () => {
      // The wrapper holds no link, so painted it could pass for a second
      // trigger: what holds the panel stays what holds it.
      const page = read(item(
        '<div id="wrap"><div id="panel"><span>Alpha</span></div></div>',
      ), { boxless: '#wrap' });
      expect(page.menus).toEqual(['item trigger panel']);
      const first = page.port.messages[0]!;
      const proof = first.proofs.find((candidate) => candidate.kind === 'structural-menu');
      // A real hover on the page: the panel is displayed, the wrapper has a box.
      page.collapsed.clear();
      Object.defineProperty(page.document.querySelector('#wrap')!, 'getClientRects', {
        configurable: true,
        value: () => paintedRectList(),
      });
      page.port.emit(createSemanticSourceAck(
        identity, first.policyFingerprint, first.sequence,
      ));
      page.session.refresh();
      expect(page.port.messages[1]!.proofs).toContainEqual(expect.objectContaining({
        kind: 'structural-menu',
        relationId: proof?.kind === 'structural-menu' ? proof.relationId : '',
        expanded: true,
      }));
      page.session.dispose();
    });

    it('offers a button beside a wrapped list anywhere, and no block beside a button', () => {
      const wrapped = read(
        `<div id="item"><button id="trigger">Actions</button><div id="wrap">${list}</div></div>`,
        { boxless: '#wrap' },
      );
      expect(wrapped.menus).toEqual(['item trigger panel']);
      wrapped.session.dispose();
      // A hidden block that wraps a list is the panel itself, and a block
      // beside a button is no menu outside navigation, as before.
      const block = read(
        `<div id="item"><button id="trigger">Section</button><div id="panel">${list.replace('id="panel"', '')}</div></div>`,
      );
      expect(block.menus).toEqual([]);
      expect(block.hiddenText).toEqual([]);
      block.session.dispose();
    });
  });

  it('knows a menu the page has open again when a new session reads the page', () => {
    // The mirror is built again while the pointer rests on a hover menu in
    // the tab: the session that reads the page anew sees a link beside a
    // shown block, which alone is no menu. The menus read so far are kept
    // for the document, and shared by every session on it.
    const { document, window } = parseHTML(`<html><body><nav><ul>
      <li id="item"><a id="trigger" href="/platform">Platform</a>
        <ul id="panel"><li><a href="/alpha">Alpha</a></li></ul></li>
      </ul></nav></body></html>`);
    installPaintedTabFixture(document, window as unknown as Window);
    const panel = document.querySelector('#panel')!;
    let collapsed = true;
    const style = structuralMenuStyle((element) =>
      element === panel && collapsed ? 'display' : undefined);
    const start = (structuralMenus?: WeakMap<Element, {
      readonly trigger: Element;
      readonly panel: Element;
    }>) => {
      const port = new FakeSemanticPort(
        createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
      );
      const session = new SemanticSourceSession({
        port,
        document: document as unknown as Document,
        window: { ...(window as object), getComputedStyle: style } as unknown as Window,
        bridge: 'isolated-html',
        getNodeId: (node) => nodeId(node),
        createMutationObserver: () => ({ observe: () => undefined, disconnect: () => undefined }),
        schedule: (callback) => callback(),
        ...(structuralMenus ? { structuralMenus } : {}),
      });
      port.emit(createSemanticSourceStart(
        'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
      ));
      const menus = port.messages[0]!.proofs.flatMap((proof) =>
        proof.kind === 'structural-menu' ? [proof.expanded] : []);
      session.dispose();
      return menus;
    };
    const kept = new WeakMap<Element, { readonly trigger: Element; readonly panel: Element }>();
    expect(start(kept)).toEqual([false]);
    // The page shows the panel (a hover in the tab), and the mirror is built again.
    collapsed = false;
    expect(start(kept)).toEqual([true]);
    // A session that was told of no menu takes the shown block for none.
    expect(start()).toEqual([]);
  });

  it('sends text without a letter or a digit as the page has it (D132)', () => {
    // It was dropped here to keep it from the translator, and the label went
    // with it: an option reading `$` was a blank row. The receiver keeps it
    // from the translator now.
    const { document, window } = parseHTML(
      '<html><body><input id="amount" type="text" placeholder="★★★">' +
      '<input id="go" type="submit"><input id="blank" type="text"></body></html>',
    );
    document.querySelector<HTMLInputElement>('#amount')!.value = '$';
    document.querySelector<HTMLInputElement>('#go')!.value = '>>';
    document.querySelector<HTMLInputElement>('#blank')!.value = '   ';
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(port, document, window);
    port.emit(createSemanticSourceStart(
      'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));
    expect(port.messages[0]!.records.map(({ presentation, text }) =>
      [presentation, text])).toEqual([
      ['value', '$'], ['placeholder', '★★★'], ['label', '>>'],
    ]);
    session.dispose();
  });

  it('sends the hint of an email or username field under the gate its value travels by (D238)', () => {
    const { document, window } = parseHTML(
      '<html><body><input id="mail" type="email" placeholder="Email or phone">' +
      '<input id="user" type="text" autocomplete="username" placeholder="Username">' +
      '<input id="pass" type="password" placeholder="Password"></body></html>',
    );
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(port, document, window);
    port.emit(createSemanticSourceStart(
      'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));
    expect(port.messages[0]!.records.map(({ gate, category, presentation, text }) =>
      [gate, category, presentation, text])).toEqual([
      ['personalDataValues', 'personal', 'placeholder', 'Email or phone'],
      ['personalDataValues', 'personal', 'placeholder', 'Username'],
    ]);
    session.dispose();

    // Without personal values, neither the value nor the hint is read.
    const narrow = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const narrowSession = createSession(narrow, document, window);
    narrow.emit(createSemanticSourceStart('isolated-html', identity, {
      ...FULL_VISIBLE_REPLICA_READ_SCOPE,
      personalDataValues: false,
    }));
    expect(narrow.messages[0]!.records).toEqual([]);
    narrowSession.dispose();
  });

  it('states the page\'s own aria-expanded and its open popovers, apart from its menus (D132)', () => {
    // Page CSS such as `button[aria-expanded="true"] + ul` shows a dropdown,
    // and the Popover API opens one without changing any attribute. Neither
    // was in the mirror.
    const { document, window } = parseHTML(`<html><body>
      <section><button id="toggle" aria-expanded="true">More</button>
        <div>More text</div><p>Third child</p></section>
      <div id="odd" aria-expanded="mixed">Odd</div>
      <div id="pop" popover="auto">Popover text</div>
      <div id="shut" popover="auto">Closed popover</div>
      <nav><div id="wrapper">
        <button id="trigger" aria-expanded="false">Resources</button><div id="panel">
          <a href="/school">Startup School</a></div></div></nav>
      </body></html>`);
    installPaintedTabFixture(document, window as unknown as Window);
    const panel = document.querySelector('#panel')!;
    const pop = document.querySelector('#pop')!;
    let popoverOpen = true;
    const matches = pop.matches.bind(pop);
    Object.defineProperty(pop, 'matches', {
      value: (selector: string) =>
        selector === ':popover-open' ? popoverOpen : matches(selector),
    });
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(
      port,
      document,
      window,
      'isolated-html',
      undefined,
      structuralMenuStyle((element) => element === panel ? 'display' : undefined),
    );
    port.emit(createSemanticSourceStart(
      'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));
    const first = port.messages[0]!;
    // The menu's trigger carries its open state in the menu's own proof.
    expect(first.proofs.filter((proof) =>
      proof.kind === 'aria-state' && proof.state === 'expanded')).toEqual([
      expect.objectContaining({
        nodeId: nodeId(document.querySelector('#toggle')!),
        gate: 'controlSemantics',
        value: 'true',
      }),
    ]);
    expect(first.proofs.some((proof) => proof.kind === 'structural-menu'))
      .toBe(true);
    expect(first.proofs.filter((proof) => proof.kind === 'popover-open'))
      .toEqual([expect.objectContaining({
        nodeId: nodeId(pop),
        gate: 'controlSemantics',
      })]);

    // The page closes the popover: only the `toggle` event says so.
    popoverOpen = false;
    port.emit(createSemanticSourceAck(
      identity, first.policyFingerprint, first.sequence,
    ));
    // In Chrome the event does not bubble and the capturing listener still
    // hears it; linkedom delivers to that listener only what bubbles.
    pop.dispatchEvent(new (window as unknown as Window & typeof globalThis)
      .Event('toggle', { bubbles: true }));
    expect(port.messages).toHaveLength(2);
    expect(port.messages[1]!.proofs.some((proof) =>
      proof.kind === 'popover-open')).toBe(false);
    session.dispose();
  });

  it('lists open popovers in the order the page opened them (D132)', () => {
    // The later one is drawn over the earlier; only the `toggle` events say
    // which that is.
    const { document, window } = parseHTML(`<html><body>
      <div id="first" popover="manual">First in the document</div>
      <div id="second" popover="manual">Second in the document</div></body></html>`);
    const open = new Set<Element>();
    for (const popover of document.querySelectorAll('[popover]')) {
      const matches = popover.matches.bind(popover);
      Object.defineProperty(popover, 'matches', {
        value: (selector: string) =>
          selector === ':popover-open' ? open.has(popover) : matches(selector),
      });
    }
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(port, document, window);
    port.emit(createSemanticSourceStart(
      'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));
    const toggle = (id: string): void => {
      const popover = document.querySelector(`#${id}`)!;
      if (open.has(popover)) open.delete(popover); else open.add(popover);
      popover.dispatchEvent(new (window as unknown as Window & typeof globalThis)
        .Event('toggle', { bubbles: true }));
    };
    const order = (): number[] => port.messages.at(-1)!.proofs
      .filter((proof) => proof.kind === 'popover-open')
      .map((proof) => 'nodeId' in proof ? proof.nodeId : 0);
    const acknowledge = (): void => {
      const last = port.messages.at(-1)!;
      port.emit(createSemanticSourceAck(
        identity, last.policyFingerprint, last.sequence,
      ));
    };
    const first = nodeId(document.querySelector('#first')!);
    const second = nodeId(document.querySelector('#second')!);

    // Both open before the page is read again (the first batch is still on
    // its way): one read finds both, and lists them in the page's order, not
    // the document's.
    toggle('second');
    toggle('first');
    expect(order()).toEqual([]);
    acknowledge();
    expect(order()).toEqual([second, first]);
    // Closed and opened again, `second` is now the later one.
    acknowledge();
    toggle('second');
    expect(order()).toEqual([first]);
    acknowledge();
    toggle('second');
    expect(order()).toEqual([first, second]);
    session.dispose();
  });

  it('reads no expanded state or popover in Page-only scope (D132)', () => {
    const { document, window } = parseHTML(`<html><body>
      <button aria-expanded="true">More</button>
      <div id="pop" popover="auto">Popover text</div></body></html>`);
    const pop = document.querySelector('#pop')!;
    Object.defineProperty(pop, 'matches', { value: () => true });
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(port, document, window);
    port.emit(createSemanticSourceStart(
      'isolated-html', identity, PAGE_ONLY_REPLICA_READ_SCOPE,
    ));
    expect(port.messages.flatMap((message) => message.proofs)).toEqual([]);
    session.dispose();
  });

  it('reads menu text before control labels, and editable text last (D132)', () => {
    // Menu text was read last. On a page whose options and named controls
    // filled the batch no menu had text, and a menu without text is not
    // offered.
    const { document, window } = parseHTML(`<html><body>
      <div contenteditable="true">Editable note</div>
      <button id="stable" title="Stable control"></button>
      <nav><div id="wrapper">
        <button id="trigger">Resources</button><div id="panel">
          <a href="/school">Startup School</a></div></div></nav>
      </body></html>`);
    installPaintedTabFixture(document, window as unknown as Window);
    const panel = document.querySelector('#panel')!;
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(
      port,
      document,
      window,
      'isolated-html',
      undefined,
      structuralMenuStyle((element) => element === panel ? 'display' : undefined),
    );

    port.emit(createSemanticSourceStart(
      'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));
    const batch = port.messages[0]!;
    expect(batch.records.map((record) => record.text)).toEqual([
      'Startup School', 'Stable control', 'Editable note',
    ]);
    expect(batch.proofs.some((proof) => proof.kind === 'structural-menu'))
      .toBe(true);
    expect(batch.proofs).toContainEqual(expect.objectContaining({
      kind: 'control-state',
      nodeId: nodeId(document.querySelector('#stable')!),
    }));
    session.dispose();
  });

  it('holds what the counted bytes of one message allow, not a count (D132)', () => {
    // 1,024 labels was the limit: the dropdowns further down a page with
    // more were blank.
    expect(MAX_SEMANTIC_SOURCE_RECORDS).toBe(65_536);
    const options = Array.from(
      { length: 3_000 },
      (_, index) => `<option${index === 7 ? ' disabled' : ''}>Choice ${index}</option>`,
    ).join('');
    const { document, window } = parseHTML(
      `<html><body><select id="many">${options}</select></body></html>`,
    );
    const style = structuralMenuStyle(() => undefined);
    // Option labels are read through the page's own window and need a box.
    const globalNode = Object.getOwnPropertyDescriptor(globalThis, 'Node');
    Object.defineProperty(globalThis, 'Node', {
      configurable: true,
      writable: true,
      value: (window as unknown as { Node: typeof Node }).Node,
    });
    Object.defineProperty(window, 'getComputedStyle', {
      configurable: true,
      value: style,
    });
    const select = document.querySelector('#many')!;
    Object.defineProperty(select, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ left: 0, top: 0, right: 120, bottom: 24, width: 120, height: 24 }),
    });
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(
      port, document, window, 'isolated-html', undefined, style,
    );
    try {
      port.emit(createSemanticSourceStart(
        'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
      ));
      const batch = port.messages[0]!;
      const labels = batch.records
        .filter((record) => record.tagName === 'option')
        .map((record) => record.text);
      expect(labels).toHaveLength(3_000);
      expect(labels.at(-1)).toBe('Choice 2999');
      // An enabled option needs no proof of it, and a page can hold
      // thousands: only the dropdown and its one disabled option are stated.
      expect(batch.proofs.filter((proof) => proof.kind === 'control-state'))
        .toEqual([
          expect.objectContaining({ nodeId: nodeId(select), disabled: false }),
          expect.objectContaining({
            nodeId: nodeId(select.querySelectorAll('option')[7]!),
            disabled: true,
          }),
        ]);
    } finally {
      session.dispose();
      delete (window as { getComputedStyle?: unknown }).getComputedStyle;
      if (globalNode) Object.defineProperty(globalThis, 'Node', globalNode);
      else delete (globalThis as { Node?: unknown }).Node;
    }
  });

  it('emits inline tab state without reading hidden panels and revisions follow A-B-A', () => {
    const { document, window } = parseHTML(`
      <html><body><div role="tablist">
        <div id="tab-a" role="tab" aria-selected="true" aria-expanded="true"
          aria-controls="panel-a">A</div>
        <div id="tab-b" role="tab" aria-selected="false" aria-expanded="false"
          aria-controls="panel-b">B</div>
      </div>
      <section id="panel-a" role="tabpanel" aria-hidden="false">Active news</section>
      <section id="panel-b" role="tabpanel" aria-hidden="true" hidden>Inactive news</section>
      </body></html>
    `);
    installPaintedTabFixture(document, window as unknown as Window);
    const inactiveText = document.querySelector('#panel-b')!.firstChild!;
    Object.defineProperty(inactiveText, 'nodeValue', {
      configurable: true,
      get: () => {
        throw new Error('inactive tab text must stay unread');
      },
    });
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(
      port,
      document,
      window,
      'isolated-html',
      undefined,
      tabFixtureComputedStyle,
    );
    port.emit(createSemanticSourceStart(
      'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));

    const tabProofs = port.messages[0]!.proofs.filter(
      (proof) => proof.kind === 'tab-state',
    );
    expect(tabProofs).toHaveLength(2);
    expect(tabProofs.map((proof) => proof.kind === 'tab-state' && proof.selected))
      .toEqual(expect.arrayContaining([true, false]));
    expect(port.messages[0]!.proofs.some(
      (proof) => proof.kind === 'disclosure-state',
    )).toBe(false);
    expect(port.messages[0]!.records.some(
      ({ gate }) => gate === 'disclosureContent',
    )).toBe(false);

    port.emit(createSemanticSourceAck(
      identity,
      port.messages[0]!.policyFingerprint,
      port.messages[0]!.sequence,
    ));
    selectTab(document, 'b');
    session.refresh();
    expect(port.messages[1]!.proofs.filter(
      (proof) => proof.kind === 'tab-state',
    )).toEqual(expect.arrayContaining([
      expect.objectContaining({ selected: false, revision: 2 }),
      expect.objectContaining({ selected: true, revision: 2 }),
    ]));

    port.emit(createSemanticSourceAck(
      identity,
      port.messages[1]!.policyFingerprint,
      port.messages[1]!.sequence,
    ));
    selectTab(document, 'a');
    session.refresh();
    expect(port.messages[2]!.proofs.filter(
      (proof) => proof.kind === 'tab-state',
    )).toEqual(expect.arrayContaining([
      expect.objectContaining({ selected: true, revision: 3 }),
      expect.objectContaining({ selected: false, revision: 3 }),
    ]));
    session.dispose();
  });

  it('keeps visible tab text and optional tab state on independent gates', () => {
    const { document, window } = parseHTML(`
      <html><body><div role="tab" aria-selected="true" aria-controls="panel">A</div>
      <section id="panel" role="tabpanel">Visible news</section></body></html>
    `);
    installPaintedTabFixture(document, window as unknown as Window);
    const controlOnly = {
      controlSemantics: true,
      controlImages: false,
      disclosureContent: false,
      formValues: false,
      personalDataValues: false,
      editableContent: false,
    } as const;
    const controlPort = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const controlSession = createSession(
      controlPort, document, window, 'isolated-html', undefined,
      tabFixtureComputedStyle,
    );
    controlPort.emit(createSemanticSourceStart(
      'isolated-html', identity, controlOnly,
    ));
    expect(controlPort.messages[0]!.proofs.some(
      (proof) => proof.kind === 'tab-state',
    )).toBe(true);
    expect(controlPort.messages[0]!.records).toEqual([]);
    controlSession.dispose();

    const disclosureOnly = {
      ...controlOnly,
      controlSemantics: false,
      disclosureContent: true,
    } as const;
    const disclosurePort = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const disclosureSession = createSession(
      disclosurePort, document, window, 'isolated-html', undefined,
      tabFixtureComputedStyle,
    );
    disclosurePort.emit(createSemanticSourceStart(
      'isolated-html', identity, disclosureOnly,
    ));
    expect(disclosurePort.messages[0]!.proofs.some(
      (proof) => proof.kind === 'tab-state',
    )).toBe(false);
    expect(disclosurePort.messages[0]!.records).toEqual([]);
    disclosureSession.dispose();
  });

  it('emits toggle, current-item, indicator and input range state through typed ARIA proofs', () => {
    const { document, window } = parseHTML(
      '<html><body><nav><a id="here" href="/here" aria-current="page">Here</a>' +
      '<a id="there" href="/there">There</a></nav>' +
      '<button id="bold" aria-pressed="true">Bold</button>' +
      '<ol><li id="step" aria-current="Step">Step two</li></ol>' +
      '<div id="upload" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="42">Uploading</div>' +
      '<div id="volume" role="slider" aria-valuemin="0" aria-valuemax="10" aria-valuenow="7" aria-valuetext="seven">Volume</div>' +
      '<div id="toggle" role="button" aria-pressed="mixed">Mixed</div>' +
      '</body></html>',
    );
    const here = document.querySelector<HTMLElement>('#here')!;
    const there = document.querySelector<HTMLElement>('#there')!;
    const bold = document.querySelector<HTMLElement>('#bold')!;
    const step = document.querySelector<HTMLElement>('#step')!;
    const upload = document.querySelector<HTMLElement>('#upload')!;
    const volume = document.querySelector<HTMLElement>('#volume')!;
    const toggle = document.querySelector<HTMLElement>('#toggle')!;
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(port, document, window);
    port.emit(createSemanticSourceStart(
      'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));
    const ariaProofs = (index: number) => port.messages[index]!.proofs
      .filter((proof) => proof.kind === 'aria-state')
      .map((proof) => proof.kind === 'aria-state'
        ? [proof.nodeId, proof.gate, proof.state, proof.value, proof.revision]
        : [])
      .sort((left, right) => Number(left[0]) - Number(right[0]));
    expect(ariaProofs(0)).toEqual([
      [nodeId(here), 'controlSemantics', 'current', 'page', 1],
      [nodeId(bold), 'formValues', 'pressed', 'true', 1],
      [nodeId(step), 'controlSemantics', 'current', 'step', 1],
      [nodeId(upload), 'controlSemantics', 'valuenow', '42', 1],
      [nodeId(volume), 'formValues', 'valueinput', '7', 1],
      [nodeId(toggle), 'formValues', 'pressed', 'mixed', 1],
    ]);
    // The slider's numeric aria-valuenow travels under formValues, but its
    // free-text aria-valuetext ("seven") is never carried.
    expect(JSON.stringify(port.messages[0])).not.toContain('seven');
    expect(port.messages[0]!.proofs.some((proof) =>
      proof.kind === 'aria-state' && proof.nodeId === nodeId(there),
    )).toBe(false);

    const first = port.messages[0]!;
    port.emit(createSemanticSourceAck(
      identity, first.policyFingerprint, first.sequence,
    ));
    bold.setAttribute('aria-pressed', 'false');
    upload.setAttribute('aria-valuenow', '1e3');
    session.refresh();
    expect(ariaProofs(1)).toEqual([
      [nodeId(here), 'controlSemantics', 'current', 'page', 1],
      [nodeId(bold), 'formValues', 'pressed', 'false', 2],
      [nodeId(step), 'controlSemantics', 'current', 'step', 1],
      [nodeId(volume), 'formValues', 'valueinput', '7', 1],
      [nodeId(toggle), 'formValues', 'pressed', 'mixed', 1],
    ]);
    session.dispose();

    const structurePort = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const structureSession = createSession(structurePort, document, window);
    structurePort.emit(createSemanticSourceStart('isolated-html', identity, {
      ...FULL_VISIBLE_REPLICA_READ_SCOPE,
      formValues: false,
      personalDataValues: false,
    }));
    expect(structurePort.messages[0]!.proofs
      .filter((proof) => proof.kind === 'aria-state')
      .map((proof) => proof.kind === 'aria-state' ? proof.state : '')
      .sort()).toEqual(['current', 'current']);
    structureSession.dispose();
  });

  it('carries native range and number values under the form-value gate', () => {
    const { document, window } = parseHTML(
      '<html><body>' +
      '<input id="volume" type="range" min="0" max="10" value="5">' +
      '<input id="count" type="number" value="42">' +
      '</body></html>',
    );
    const volume = document.querySelector<HTMLInputElement>('#volume')!;
    const count = document.querySelector<HTMLInputElement>('#count')!;
    volume.value = '5';
    count.value = '42';
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(port, document, window);
    port.emit(createSemanticSourceStart(
      'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));
    const valueRecord = (node: object) => port.messages[0]!.records.find(
      (record) => record.nodeId === nodeId(node) &&
        record.presentation === 'value',
    );
    expect(valueRecord(volume)).toMatchObject({
      category: 'ordinary-form', gate: 'formValues', text: '5',
    });
    expect(valueRecord(count)).toMatchObject({
      category: 'ordinary-form', gate: 'formValues', text: '42',
    });
    session.dispose();

    const pageOnlyPort = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const pageOnlySession = createSession(pageOnlyPort, document, window);
    pageOnlyPort.emit(createSemanticSourceStart('isolated-html', identity, {
      ...FULL_VISIBLE_REPLICA_READ_SCOPE,
      formValues: false,
      personalDataValues: false,
    }));
    expect(pageOnlyPort.messages[0]!.records.some(
      (record) => record.presentation === 'value',
    )).toBe(false);
    pageOnlySession.dispose();
  });

  it('carries aria-labelledby and aria-describedby as native-id relationships', () => {
    const { document, window } = parseHTML(
      '<html><body>' +
      '<h2 id="title">Billing</h2>' +
      '<p id="desc">Your billing address</p>' +
      '<input id="pw" type="password">' +
      '<div id="region" role="group" aria-labelledby="title" aria-describedby="desc">Fields</div>' +
      '<div id="mixed" role="group" aria-labelledby="title pw">More</div>' +
      '<div id="dangling" role="group" aria-labelledby="missing">Nope</div>' +
      '</body></html>',
    );
    const title = document.querySelector<HTMLElement>('#title')!;
    const desc = document.querySelector<HTMLElement>('#desc')!;
    const region = document.querySelector<HTMLElement>('#region')!;
    const mixed = document.querySelector<HTMLElement>('#mixed')!;
    const dangling = document.querySelector<HTMLElement>('#dangling')!;
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(port, document, window);
    port.emit(createSemanticSourceStart(
      'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));
    const relationships = port.messages[0]!.proofs
      .filter((proof) => proof.kind === 'aria-relationship')
      .map((proof) => proof.kind === 'aria-relationship'
        ? [proof.nodeId, proof.gate, proof.relation, [...proof.targetNodeIds]]
        : []);
    expect(relationships).toEqual(expect.arrayContaining([
      [nodeId(region), 'controlSemantics', 'labelledby', [nodeId(title)]],
      [nodeId(region), 'controlSemantics', 'describedby', [nodeId(desc)]],
      // The secret password reference is dropped; the public heading survives.
      [nodeId(mixed), 'controlSemantics', 'labelledby', [nodeId(title)]],
    ]));
    // A dangling reference produces no relationship proof, and no source id
    // string ever travels.
    expect(relationships.some((entry) => entry[0] === nodeId(dangling)))
      .toBe(false);
    expect(JSON.stringify(port.messages[0])).not.toContain('title');
    expect(JSON.stringify(port.messages[0])).not.toContain('missing');
    session.dispose();

    const pageOnly = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const pageOnlySession = createSession(pageOnly, document, window);
    pageOnly.emit(createSemanticSourceStart('isolated-html', identity, {
      ...FULL_VISIBLE_REPLICA_READ_SCOPE,
      controlSemantics: false,
    }));
    expect(pageOnly.messages[0]!.proofs.some(
      (proof) => proof.kind === 'aria-relationship',
    )).toBe(false);
    pageOnlySession.dispose();
  });

  it('emits revisioned native select and choice state only through typed proofs', () => {
    const { document, window } = parseHTML(
      '<html><body><select id="choice" multiple><option id="one" selected>One</option><option id="two">Two</option></select><input id="toggle" type="checkbox"><div id="aria" role="checkbox" aria-checked="mixed" aria-disabled="true">ARIA choice</div></body></html>',
    );
    const select = document.querySelector<HTMLSelectElement>('#choice')!;
    const one = document.querySelector<HTMLOptionElement>('#one')!;
    const two = document.querySelector<HTMLOptionElement>('#two')!;
    const toggle = document.querySelector<HTMLInputElement>('#toggle')!;
    const aria = document.querySelector<HTMLElement>('#aria')!;
    let selected = [one];
    let disabled = false;
    let checked = true;
    Object.defineProperties(select, {
      selectedOptions: { configurable: true, get: () => selected },
      multiple: { configurable: true, get: () => true },
      disabled: { configurable: true, get: () => disabled },
    });
    Object.defineProperties(toggle, {
      checked: { configurable: true, get: () => checked },
      indeterminate: { configurable: true, get: () => false },
      disabled: { configurable: true, get: () => false },
    });
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(port, document, window);
    port.emit(createSemanticSourceStart(
      'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));

    expect(port.messages[0]!.proofs).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'select-state',
        nodeId: nodeId(select),
        selectedOptionNodeIds: [nodeId(one)],
        multiple: true,
        pickerOpen: false,
        revision: 1,
      }),
      expect.objectContaining({
        kind: 'choice-state',
        nodeId: nodeId(toggle),
        checked: true,
        indeterminate: false,
        revision: 1,
      }),
      expect.objectContaining({
        kind: 'control-state',
        nodeId: nodeId(select),
        disabled: false,
        revision: 1,
      }),
      expect.objectContaining({
        kind: 'control-state',
        nodeId: nodeId(toggle),
        disabled: false,
        revision: 1,
      }),
      expect.objectContaining({
        kind: 'control-state',
        nodeId: nodeId(aria),
        disabled: true,
        revision: 1,
      }),
      expect.objectContaining({
        kind: 'aria-state',
        nodeId: nodeId(aria),
        state: 'checked',
        value: 'mixed',
        revision: 1,
      }),
    ]));

    selected = [two];
    disabled = true;
    checked = false;
    const first = port.messages[0]!;
    port.emit(createSemanticSourceAck(
      identity, first.policyFingerprint, first.sequence,
    ));
    session.refresh();
    expect(port.messages[1]!.proofs).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'select-state',
        selectedOptionNodeIds: [nodeId(two)],
        revision: 2,
      }),
      expect.objectContaining({
        kind: 'choice-state', checked: false, revision: 2,
      }),
      expect.objectContaining({
        kind: 'control-state', nodeId: nodeId(select), disabled: true,
        revision: 2,
      }),
    ]));
    session.dispose();
  });

  it('advances a semantic identity after it leaves and reenters a live SPA', () => {
    const { document, window } = parseHTML(
      '<html><body><input id="draft" type="text" value="Current draft"></body></html>',
    );
    const input = document.querySelector<HTMLInputElement>('#draft')!;
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(port, document, window);
    port.emit(createSemanticSourceStart(
      'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));
    const initial = port.messages[0]!;
    const initialValue = initial.records.find(
      (record) => record.nodeId === nodeId(input) &&
        record.presentation === 'value',
    );
    expect(initialValue?.nodeRevision).toBe(1);

    port.emit(createSemanticSourceAck(
      identity,
      initial.policyFingerprint,
      initial.sequence,
    ));
    input.remove();
    session.refresh();
    const removed = port.messages[1]!;
    expect(removed.records.some((record) => record.nodeId === nodeId(input)))
      .toBe(false);

    port.emit(createSemanticSourceAck(
      identity,
      removed.policyFingerprint,
      removed.sequence,
    ));
    document.body.append(input);
    session.refresh();
    const reenteredValue = port.messages[2]!.records.find(
      (record) => record.nodeId === nodeId(input) &&
        record.presentation === 'value',
    );
    expect(reenteredValue?.nodeRevision).toBe(3);
    session.dispose();
  });

  it('does not aggregate selected option labels with secret descendants', () => {
    const { document, window } = parseHTML(`
      <html><body><select id="choice" multiple>
        <option id="otp" selected><span autocomplete="one-time-code">otp secret</span></option>
        <option id="masked" selected><span class="masked">masked secret</span></option>
      </select></body></html>
    `);
    const select = document.querySelector<HTMLSelectElement>('#choice')!;
    const options = [...document.querySelectorAll<HTMLOptionElement>('option')];
    let aggregateReads = 0;
    for (const option of options) {
      Object.defineProperty(option, 'label', {
        configurable: true,
        get: () => {
          aggregateReads += 1;
          throw new Error('option.label must remain unread');
        },
      });
    }
    Object.defineProperties(select, {
      selectedOptions: { configurable: true, get: () => options },
      multiple: { configurable: true, get: () => true },
    });
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(
      port,
      document,
      window,
      'isolated-html',
      undefined,
      (element) => ({
        display: 'block',
        visibility: 'visible',
        getPropertyValue: (name: string) =>
          name === '-webkit-text-security' && element.classList.contains('masked')
            ? 'disc'
            : 'none',
      }) as unknown as CSSStyleDeclaration,
    );
    port.emit(createSemanticSourceStart(
      'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));

    expect(port.messages[0]!.records.some(
      ({ nodeId: id }) => options.some((option) => nodeId(option) === id),
    )).toBe(false);
    expect(port.messages[0]!.proofs.some(
      (proof) => proof.kind === 'select-state' && proof.nodeId === nodeId(select),
    )).toBe(false);
    expect(aggregateReads).toBe(0);
    session.dispose();
  });

  it('withholds slotted form evidence below a secret shadow wrapper', () => {
    const { document, window } = parseHTML(
      '<html><body><div id="host"><input id="draft" type="text"></div></body></html>',
    );
    const host = document.querySelector('#host')!;
    const draft = document.querySelector<HTMLInputElement>('#draft')!;
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = '<section autocomplete="webauthn"><slot></slot></section>';
    const slot = shadow.querySelector('slot')!;
    Object.defineProperty(draft, 'assignedSlot', {
      configurable: true,
      value: slot,
    });
    let valueReads = 0;
    Object.defineProperty(draft, 'value', {
      configurable: true,
      get: () => {
        valueReads += 1;
        return 'must-not-read';
      },
    });
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(port, document, window);
    port.emit(createSemanticSourceStart(
      'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));

    expect(port.messages[0]!.records.some(
      ({ nodeId: id }) => id === nodeId(draft),
    )).toBe(false);
    expect(valueReads).toBe(0);
    session.dispose();
  });

  it('withholds directly slotted editable Text before reading nodeValue', () => {
    const canary = 'direct-slot-editable-secret';
    const { document, window } = parseHTML(
      '<html><body><div id="host" contenteditable="true"></div><div id="public" contenteditable="true"></div></body></html>',
    );
    const host = document.querySelector('#host')!;
    const text = document.createTextNode(canary);
    host.append(text);
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML =
      '<section autocomplete="one-time-code"><slot></slot></section>';
    Object.defineProperty(text, 'assignedSlot', {
      configurable: true,
      value: shadow.querySelector('slot'),
    });
    let textReads = 0;
    Object.defineProperty(text, 'nodeValue', {
      configurable: true,
      get: () => {
        textReads += 1;
        return canary;
      },
    });
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(port, document, window);

    port.emit(createSemanticSourceStart(
      'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));

    expect(port.messages[0]!.records.some(
      ({ nodeId: recordNodeId }) => recordNodeId === nodeId(text),
    )).toBe(false);
    expect(JSON.stringify(port.messages[0])).not.toContain(canary);
    expect(textReads).toBe(0);

    const first = port.messages[0]!;
    port.emit(createSemanticSourceAck(
      identity,
      first.policyFingerprint,
      first.sequence,
    ));
    Object.defineProperty(text, 'assignedSlot', {
      configurable: true,
      value: null,
    });
    document.querySelector('#public')!.append(text);
    session.refresh();
    expect(port.messages.at(-1)!.records.some(
      ({ nodeId: recordNodeId }) => recordNodeId === nodeId(text),
    )).toBe(false);
    expect(JSON.stringify(port.messages.at(-1))).not.toContain(canary);
    expect(textReads).toBe(0);
    session.dispose();
  });

  describe('text slotted into an editor of a shadow root', () => {
    /**
     * A component whose root is `rootMarkup`. linkedom assigns no slots, so
     * the test says which slot Chrome would give each child of the host.
     */
    function slottedEditor(
      rootMarkup: string,
      options: { readonly mode?: 'open' | 'closed'; readonly slot?: string } = {},
    ) {
      const { document, window } = parseHTML(
        '<html><body><x-note id="host"><p id="slotted">slotted draft</p>direct draft</x-note>' +
          '<p>plain text</p></body></html>',
      );
      const host = document.querySelector('#host')!;
      const reader = closedRootReader();
      let root: ShadowRoot;
      if (options.mode === 'closed') {
        installSourceShadowRootReader(document as unknown as Document, reader.read);
        root = reader.attach(host, rootMarkup);
      } else {
        root = host.attachShadow({ mode: 'open' }) as unknown as ShadowRoot;
        root.innerHTML = rootMarkup;
      }
      const slotted = document.querySelector('#slotted')!;
      const direct = host.lastChild as Text;
      const give = (slot: Element | null): void => {
        for (const node of [slotted, direct]) {
          Object.defineProperty(node, 'assignedSlot', {
            configurable: true,
            // Chrome reads null for a node slotted into a closed root.
            value: options.mode === 'closed' ? null : slot,
          });
        }
      };
      give(root.querySelector(options.slot ?? 'slot'));
      const port = new FakeSemanticPort(
        createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
      );
      const session = createSession(port, document, window);
      const editorText = (batch = port.messages.at(-1)!) => batch.records
        .filter((record) => record.gate === 'editableContent')
        .map(({ nodeId: id, text, tagName, role, contentEditable, category, presentation }) =>
          ({ id, text, tagName, role, contentEditable, category, presentation }));
      return { document, root, host, slotted, direct, give, port, session, editorText };
    }

    for (const mode of ['open', 'closed'] as const) {
      it(`sends it as editor text from a ${mode} root, and only when editor text is read`, () => {
        const fixture = slottedEditor(
          '<div id="editor" contenteditable="true"><slot></slot></div><p>root text</p>',
          { mode },
        );
        fixture.port.emit(createSemanticSourceStart(
          'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
        ));
        const editor = {
          tagName: 'div', role: '', contentEditable: 'true',
          category: 'editable', presentation: 'text',
        };
        expect(fixture.editorText()).toEqual([
          { id: nodeId(fixture.slotted.firstChild!), text: 'slotted draft', ...editor },
          { id: nodeId(fixture.direct), text: 'direct draft', ...editor },
        ]);
        fixture.session.dispose();

        const standard = slottedEditor(
          '<div id="editor" contenteditable="true"><slot></slot></div><p>root text</p>',
          { mode },
        );
        standard.port.emit(createSemanticSourceStart(
          'isolated-html', identity, STANDARD_REPLICA_READ_SCOPE,
        ));
        expect(JSON.stringify(standard.port.messages)).not.toContain('draft');
        standard.session.dispose();
      });
    }

    // The panel finds the editor from the text upwards and takes the text
    // only where both sides name the same element: the nearest one.
    it('names the nearest editor around the slot, the one the panel finds from the text', () => {
      const fixture = slottedEditor(
        '<section role="textbox"><div contenteditable="true"><slot></slot></div></section>',
      );
      fixture.port.emit(createSemanticSourceStart(
        'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
      ));
      expect(fixture.editorText().map(({ tagName, role }) => [tagName, role]))
        .toEqual([['div', ''], ['div', '']]);
      fixture.session.dispose();
    });

    it('names an editor of the root before one of the page above the host', () => {
      const fixture = slottedEditor(
        '<div contenteditable="true"><slot></slot></div>',
      );
      const outer = fixture.document.createElement('section');
      outer.setAttribute('role', 'textbox');
      fixture.host.before(outer);
      outer.append(fixture.host);
      fixture.port.emit(createSemanticSourceStart(
        'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
      ));
      expect(fixture.editorText().map(({ tagName, role }) => [tagName, role]))
        .toEqual([['div', ''], ['div', '']]);
      fixture.session.dispose();
    });

    it('names an editor of the page that is slotted before the editor around its slot', () => {
      const fixture = slottedEditor('<span role="textbox"><slot></slot></span>');
      fixture.slotted.setAttribute('contenteditable', 'true');
      fixture.port.emit(createSemanticSourceStart(
        'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
      ));
      expect(fixture.editorText().map(({ text, tagName, role }) => [text, tagName, role]))
        .toEqual([
          ['slotted draft', 'p', ''],
          ['direct draft', 'span', 'textbox'],
        ]);
      fixture.session.dispose();
    });

    it('names the editor around the slot before an editor of the page that holds the host', () => {
      const fixture = slottedEditor('<span role="textbox"><slot></slot></span>');
      const outer = fixture.document.createElement('div');
      outer.setAttribute('contenteditable', 'true');
      fixture.host.before(outer);
      outer.append('page draft', fixture.host);
      fixture.port.emit(createSemanticSourceStart(
        'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
      ));
      expect(fixture.editorText().map(({ text, tagName, role }) => [text, tagName, role]))
        .toEqual([
          ['page draft', 'div', ''],
          ['slotted draft', 'span', 'textbox'],
          ['direct draft', 'span', 'textbox'],
        ]);
      fixture.session.dispose();
    });

    it('names the nearest of two editors of the page itself, of whatever tags', () => {
      const { document, window } = parseHTML(
        '<html><body><div contenteditable="true">outer draft' +
          '<p contenteditable="true">inner draft</p></div>' +
          '<span role="textbox"><div contenteditable="true">boxed draft</div></span>' +
          '</body></html>',
      );
      const port = new FakeSemanticPort(
        createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
      );
      const session = createSession(port, document, window);
      port.emit(createSemanticSourceStart(
        'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
      ));
      expect(port.messages[0]!.records
        .filter((record) => record.gate === 'editableContent')
        .map(({ text, tagName }) => [text, tagName]))
        .toEqual([
          ['outer draft', 'div'],
          ['inner draft', 'p'],
          ['boxed draft', 'div'],
        ]);
      session.dispose();
    });

    it('leaves alone what is slotted beside an editor of the root, not into it', () => {
      const fixture = slottedEditor(
        '<div contenteditable="true"><slot name="edited"></slot></div><div><slot id="plain"></slot></div>',
        { slot: '#plain' },
      );
      fixture.port.emit(createSemanticSourceStart(
        'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
      ));
      expect(fixture.editorText()).toEqual([]);
      fixture.session.dispose();
    });

    it('takes a child that no slot takes for what its host is', () => {
      const fixture = slottedEditor(
        '<div contenteditable="true"><slot name="edited"></slot></div>',
      );
      fixture.give(null);
      fixture.port.emit(createSemanticSourceStart(
        'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
      ));
      expect(fixture.editorText()).toEqual([]);
      fixture.session.dispose();
    });

    it('looks at the boxes around a slot once for all that the slot holds', () => {
      const fixture = slottedEditor(
        '<div id="editor" contenteditable="true"><slot></slot></div>',
      );
      const slot = fixture.root.querySelector('slot')!;
      for (let index = 0; index < 60; index += 1) {
        const more = fixture.document.createElement('p');
        more.textContent = `draft ${index}`;
        Object.defineProperty(more, 'assignedSlot', { configurable: true, value: slot });
        fixture.host.append(more);
      }
      const editor = fixture.root.querySelector('#editor')!;
      let reads = 0;
      Object.defineProperty(slot, 'parentElement', {
        configurable: true,
        get: () => {
          reads += 1;
          return editor;
        },
      });
      fixture.port.emit(createSemanticSourceStart(
        'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
      ));
      expect(fixture.editorText()).toHaveLength(62);
      expect(reads).toBeLessThan(10);
      fixture.session.dispose();
    });

    it('hears a script give a slot other nodes, in a root that assigns by script only', () => {
      for (const manual of [true, false]) {
        const fixture = slottedEditor(
          '<div contenteditable="true"><slot id="edited"></slot></div><div><slot id="plain"></slot></div>',
          { slot: '#plain' },
        );
        if (manual) {
          Object.defineProperty(fixture.root, 'slotAssignment', {
            configurable: true,
            value: 'manual',
          });
        }
        fixture.port.emit(createSemanticSourceStart(
          'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
        ));
        const first = fixture.port.messages[0]!;
        expect(fixture.editorText(first)).toEqual([]);
        fixture.port.emit(createSemanticSourceAck(
          identity, first.policyFingerprint, first.sequence,
        ));

        const edited = fixture.root.querySelector('#edited')!;
        fixture.give(edited);
        edited.dispatchEvent(new (fixture.document.defaultView as unknown as {
          Event: typeof Event;
        }).Event('slotchange', { bubbles: true }));
        // Where the browser assigns by name every change is a mutation, and
        // the slot's own event is not listened for.
        expect(fixture.port.messages).toHaveLength(manual ? 2 : 1);
        if (manual) {
          expect(fixture.editorText().map(({ text }) => text))
            .toEqual(['slotted draft', 'direct draft']);
        }
        const removed = vi.spyOn(fixture.root, 'removeEventListener');
        fixture.session.dispose();
        expect(removed.mock.calls.some(([type]) => type === 'slotchange')).toBe(true);
      }
    });
  });

  describe('editor text that the tab does not show', () => {
    /**
     * `page` with a shadow root for each selector of `roots`. linkedom lays
     * nothing out and assigns no slots, so the test says what Chrome would:
     * a child of a host goes to the slot of its `slot` name, and a box is
     * not displayed, or not visible, where its `style` says so (a dialog
     * that is not open is not displayed either).
     */
    function editors(page: string, roots: Readonly<Record<string, string>> = {}) {
      const { document, window } = parseHTML(`<html><body>${page}</body></html>`);
      const give = (host: Element): void => {
        const root = host.shadowRoot!;
        for (const child of host.childNodes) {
          const name = child.nodeType === 1
            ? (child as Element).getAttribute('slot') ?? ''
            : '';
          Object.defineProperty(child, 'assignedSlot', {
            configurable: true,
            value: [...root.querySelectorAll('slot')].find(
              (slot) => (slot.getAttribute('name') ?? '') === name,
            ) ?? null,
          });
        }
      };
      for (const [selector, markup] of Object.entries(roots)) {
        const host = document.querySelector(selector)!;
        host.attachShadow({ mode: 'open' }).innerHTML = markup;
        give(host);
      }
      const drawnIn = (node: Node): Element | null =>
        (node as Node & { assignedSlot?: Element | null }).assignedSlot ??
        node.parentElement ??
        ((node.getRootNode() as Partial<ShadowRoot>).host ?? null);
      const declared = (element: Element, property: string): string | undefined =>
        new RegExp(`(?:^|[;\\s])${property}:\\s*([a-z]+)`, 'u')
          .exec(element.getAttribute('style') ?? '')?.[1];
      const styleReads = new Map<Element, number>();
      Object.defineProperty(window, 'getComputedStyle', {
        configurable: true,
        value: (element: Element) => {
          styleReads.set(element, (styleReads.get(element) ?? 0) + 1);
          let visibility = 'visible';
          for (let box: Element | null = element; box; box = drawnIn(box)) {
            const own = declared(box, 'visibility');
            if (!own) continue;
            visibility = own;
            break;
          }
          return {
            display: declared(element, 'display') ??
              (element.localName === 'dialog' && !element.hasAttribute('open')
                ? 'none'
                : element.localName === 'slot' ? 'contents' : 'block'),
            visibility,
            getPropertyValue: (name: string) => name === 'content-visibility'
              ? declared(element, 'content-visibility') ?? 'visible'
              : '',
          };
        },
      });
      const port = new FakeSemanticPort(
        createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
      );
      const mutations: SemanticMutationHarness = { observed: [] };
      // The session's timers, and what it listens for on the window.
      const timers: Array<() => void> = [];
      const windowListeners = new Map<string, () => void>();
      const session = createSession(
        port,
        document,
        {
          ...(window as object),
          addEventListener: (type: string, listener: () => void) =>
            windowListeners.set(type, listener),
          removeEventListener: (type: string) => windowListeners.delete(type),
        },
        'isolated-html', undefined, undefined, timers, mutations,
      );
      const start = (scope = FULL_VISIBLE_REPLICA_READ_SCOPE): readonly string[] => {
        port.emit(createSemanticSourceStart('isolated-html', identity, scope));
        return port.messages.at(-1)!.records
          .filter((record) => record.gate === 'editableContent')
          .map(({ text }) => text ?? '');
      };
      /** The scan that follows a change of `target`'s `style` attribute. */
      const restyle = (target: Element, style: string | null): void => {
        const last = port.messages.at(-1)!;
        port.emit(createSemanticSourceAck(identity, last.policyFingerprint, last.sequence));
        const oldValue = target.getAttribute('style');
        if (style === null) target.removeAttribute('style');
        else target.setAttribute('style', style);
        mutations.callback?.([{
          type: 'attributes', target, attributeName: 'style', oldValue,
        } as unknown as MutationRecord], {} as MutationObserver);
      };
      /** A change of `target`'s `style` attribute that no record tells of. */
      const restyleSilently = (target: Element, style: string | null): void => {
        const last = port.messages.at(-1)!;
        port.emit(createSemanticSourceAck(identity, last.policyFingerprint, last.sequence));
        if (style === null) target.removeAttribute('style');
        else target.setAttribute('style', style);
      };
      /** The timers set since `from`, run in turn; how many there were. */
      const runTimersSince = (from: number): number => {
        const set = timers.splice(from);
        for (const timer of set) timer();
        return set.length;
      };
      return {
        document, port, session, start, restyle, restyleSilently, styleReads,
        timers, windowListeners, runTimersSince,
      };
    }

    const NOTE = '<x-note id="note"><p>slotted draft</p>direct draft</x-note>';
    const EDITOR = '<div contenteditable="true"><slot></slot></div>';

    it('sends what is slotted into an editor that is shown', () => {
      const fixture = editors(`<dialog open>${NOTE}</dialog>`, { '#note': EDITOR });
      expect(fixture.start()).toEqual(['slotted draft', 'direct draft']);
      fixture.session.dispose();
    });

    it('asks what is hidden where editor text alone is read', () => {
      const scope = {
        ...PAGE_ONLY_REPLICA_READ_SCOPE,
        editableContent: true,
      };
      const shown = editors(`<dialog open>${NOTE}</dialog>`, { '#note': EDITOR });
      expect(shown.start(scope)).toEqual(['slotted draft', 'direct draft']);
      shown.session.dispose();
      const hidden = editors(`<dialog>${NOTE}</dialog>`, { '#note': EDITOR });
      expect(hidden.start(scope)).toEqual([]);
      hidden.session.dispose();
    });

    for (const [shape, page, roots] of [
      [
        'an editor component inside a dialog that is not open',
        `<dialog>${NOTE}</dialog>`,
        { '#note': EDITOR },
      ],
      [
        'an editor component inside a box of the page that is not displayed',
        `<div style="display: none"><section>${NOTE}</section></div>`,
        { '#note': EDITOR },
      ],
      [
        'a box that is not displayed inside the editor of the root',
        NOTE,
        {
          '#note': '<div contenteditable="true"><span style="display: none"><slot></slot></span></div>',
        },
      ],
      [
        'the editor of the root inside a box that is not displayed',
        NOTE,
        {
          '#note': '<div style="display: none"><div contenteditable="true"><slot></slot></div></div>',
        },
      ],
      [
        'an editor of one component drawn in a box of another that is not displayed',
        `<x-frame id="frame">${NOTE}</x-frame>`,
        {
          '#frame': '<div style="display: none"><slot></slot></div>',
          '#note': EDITOR,
        },
      ],
      [
        'a box of one component that is not displayed, drawn in the editor of another',
        `<x-frame id="frame">${NOTE}</x-frame>`,
        {
          '#frame': EDITOR,
          '#note': '<div style="display: none"><slot></slot></div>',
        },
      ],
      [
        'a box declared hidden inside a box with the role of a text box',
        NOTE,
        { '#note': '<div role="textbox"><span hidden><slot></slot></span></div>' },
      ],
      [
        'a slot that is itself not displayed',
        NOTE,
        {
          '#note': '<div contenteditable="true"><slot style="display: none"></slot></div>',
        },
      ],
      [
        'an editor that is not visible',
        NOTE,
        {
          '#note': '<div contenteditable="true" style="visibility: hidden"><slot></slot></div>',
        },
      ],
      [
        'an editor of the page itself inside a dialog that is not open',
        '<dialog><div contenteditable="true"><p>slotted draft</p>direct draft</div></dialog>',
        {},
      ],
      [
        'a box declared hidden inside an editor of the page itself',
        '<div contenteditable="true"><span hidden><p>slotted draft</p>direct draft</span></div>',
        {},
      ],
      [
        'an editor of the page itself that is not visible',
        '<div contenteditable="true" style="visibility: hidden"><p>slotted draft</p>direct draft</div>',
        {},
      ],
      // Chrome 158 draws none of these (D187).
      [
        'an editor inside a closed details',
        '<details><summary>More</summary><div contenteditable="true"><p>slotted draft</p>direct draft</div></details>',
        {},
      ],
      [
        'an editor that is a closed details\'s own content',
        '<details contenteditable="true"><p>slotted draft</p>direct draft</details>',
        {},
      ],
      [
        'an editor inside a box of content-visibility: hidden',
        '<div style="content-visibility: hidden"><div contenteditable="true"><p>slotted draft</p>direct draft</div></div>',
        {},
      ],
      [
        'an editor of content-visibility: hidden',
        '<div contenteditable="true" style="content-visibility: hidden"><p>slotted draft</p>direct draft</div>',
        {},
      ],
    ] as const) {
      it(`sends nothing of ${shape}`, () => {
        const fixture = editors(page, roots);
        expect(fixture.start()).toEqual([]);
        expect(JSON.stringify(fixture.port.messages)).not.toContain('draft');
        fixture.session.dispose();
      });
    }

    it('sends the text beside what is hidden, in the same editor', () => {
      const fixture = editors(
        '<div contenteditable="true">shown draft<span hidden>hidden draft</span>' +
          '<span style="display: none"><b>undisplayed draft</b></span>' +
          '<p>second shown draft</p></div>',
      );
      expect(fixture.start()).toEqual(['shown draft', 'second shown draft']);
      fixture.session.dispose();
    });

    it('sends what is made visible again inside an editor that is not visible', () => {
      const fixture = editors(
        '<x-note id="note"><p style="visibility: visible">slotted draft</p>direct draft</x-note>',
        {
          '#note': '<div contenteditable="true" style="visibility: hidden"><slot></slot></div>',
        },
      );
      // Text follows the box it is put into: the paragraph, and the slot.
      expect(fixture.start()).toEqual(['slotted draft']);
      fixture.session.dispose();
    });

    it('asks each box around the text of an editor once a scan, and no box of other text', () => {
      const fixture = editors(
        '<main id="around"><div id="editor" contenteditable="true">' +
          Array.from({ length: 40 }, (_, index) => `<p>draft ${index}</p>`).join('') +
          '</div></main><aside id="other"><p id="plain">plain text</p></aside>',
      );
      const before = new Map(fixture.styleReads);
      expect(fixture.start()).toHaveLength(40);
      const reads = (selector: string): number => {
        const element = fixture.document.querySelector(selector)!;
        return (fixture.styleReads.get(element) ?? 0) - (before.get(element) ?? 0);
      };
      expect(reads('#editor')).toBe(1);
      expect(reads('#editor p')).toBe(1);
      expect(reads('#around')).toBe(1);
      expect(reads('#plain')).toBe(0);
      expect(reads('#other')).toBe(0);
      fixture.session.dispose();
    });

    describe('what a change of presentation alone shows or hides (D145)', () => {
      // A media query when the window is resized (the side panel narrows
      // the tab as it opens): no record tells of it, and the scan followed
      // records, input and toggle. A field shown that way stayed blank
      // until the page next changed, where it had its value before hidden
      // fields were held back; one hidden that way kept its value in the
      // mirror. A resize is followed by a scan; the end of a transition or
      // an animation is not (a scan at each was too dear).
      const FIELD = '<input id="field" type="text" value="narrow value">' +
        '<input type="text" placeholder="narrow placeholder">';
      const values = (fixture: ReturnType<typeof editors>): readonly string[] =>
        fixture.port.messages.at(-1)!.records
          .filter(({ presentation }) =>
            presentation === 'value' || presentation === 'placeholder')
          .map(({ text }) => text ?? '');
      const settle = (
        fixture: ReturnType<typeof editors>,
        event: 'resize' | 'transitionend' | 'animationend' | 'transitioncancel' | 'animationcancel',
        times = 1,
      ): number => {
        const from = fixture.timers.length;
        for (let count = 0; count < times; count += 1) {
          if (event === 'resize') fixture.windowListeners.get('resize')?.();
          else {
            const box = fixture.document.querySelector('#box')!;
            box.dispatchEvent(new (fixture.document.defaultView as unknown as {
              Event: typeof Event;
            }).Event(event, { bubbles: true }));
          }
        }
        return fixture.runTimersSince(from);
      };

      it('reads a field that a resize of the window shows, and takes back one it hides', () => {
        const fixture = editors(
          `<div id="box" style="display: none">${FIELD}</div>` +
            '<div id="wide"><input type="text" value="wide value"></div>',
        );
        const box = fixture.document.querySelector('#box')!;
        const wide = fixture.document.querySelector('#wide')!;
        fixture.start();
        expect(values(fixture)).toEqual(['wide value']);
        // The narrow layout: one box shown, the other hidden, by a rule.
        fixture.restyleSilently(box, null);
        wide.setAttribute('style', 'display: none');
        expect(settle(fixture, 'resize')).toBe(1);
        expect(fixture.port.messages).toHaveLength(2);
        expect(values(fixture)).toEqual(['narrow value', 'narrow placeholder']);
        // And back.
        fixture.restyleSilently(box, 'display: none');
        wide.removeAttribute('style');
        expect(settle(fixture, 'resize')).toBe(1);
        expect(values(fixture)).toEqual(['wide value']);
        fixture.session.dispose();
      });

      it('makes one scan of a burst of resize events', () => {
        const fixture = editors(`<div id="box" style="display: none">${FIELD}</div>`);
        const field = fixture.document.querySelector('#field')!;
        fixture.start();
        fixture.restyleSilently(fixture.document.querySelector('#box')!, null);
        const before = fixture.styleReads.get(field) ?? 0;
        expect(settle(fixture, 'resize', 12)).toBe(1);
        expect((fixture.styleReads.get(field) ?? 0) - before).toBe(1);
        expect(values(fixture)).toEqual(['narrow value', 'narrow placeholder']);
        fixture.session.dispose();
      });

      it('waits until the mirror reader is done with the resize and the page has had its turn', () => {
        // The reader answers a resize with two frames, over as late as
        // 0.45 s after the event on a page of 20,000 elements: a scan any
        // sooner joins them into one pause.
        const fixture = editors(`<div id="box">${FIELD}</div>`);
        fixture.start();
        fixture.windowListeners.get('resize')!();
        expect(timerDelays.get(fixture.timers.at(-1)!)).toBeGreaterThanOrEqual(600);
        fixture.session.dispose();
      });

      for (const event of [
        'transitionend', 'animationend', 'transitioncancel', 'animationcancel',
      ] as const) {
        // D179: the end of a transition or an animation where a field the
        // last scan withheld is hidden from may show it: a scan, through
        // the share of time; an end anywhere else starts none (D145).
        it(`reads a field shown at a ${event} where it was hidden from, and lets none put off the scan a resize started`, () => {
          const fixture = editors(
            `<div id="box" style="display: none">${FIELD}</div>` +
              '<p id="elsewhere"><span id="spinner">words</span></p>',
          );
          fixture.start();
          expect(values(fixture)).toEqual([]);
          fixture.restyleSilently(fixture.document.querySelector('#box')!, null);
          const spinner = fixture.document.querySelector('#spinner')!;
          spinner.dispatchEvent(new (fixture.document.defaultView as unknown as {
            Event: typeof Event;
          }).Event(event, { bubbles: true }));
          expect(fixture.port.messages).toHaveLength(1);
          expect(settle(fixture, event)).toBe(0);
          expect(fixture.port.messages).toHaveLength(2);
          expect(values(fixture)).toEqual(['narrow value', 'narrow placeholder']);
          // Shown now: an end there starts no scan any more.
          const last = fixture.port.messages.at(-1)!;
          fixture.port.emit(createSemanticSourceAck(identity, last.policyFingerprint, last.sequence));
          expect(settle(fixture, event, 3)).toBe(0);
          expect(fixture.port.messages).toHaveLength(2);
          // The wait a resize started is the same timer after such events.
          fixture.windowListeners.get('resize')!();
          const armed = fixture.timers.at(-1)!;
          expect(settle(fixture, event, 3)).toBe(0);
          expect(fixture.timers.at(-1)).toBe(armed);
          fixture.session.dispose();
        });
      }

      it('reads a field a hover rule shows, from the box the hover is on (D179)', () => {
        const fixture = editors(
          `<section id="card"><h2 id="title">Card</h2><div id="box" style="display: none">${FIELD}</div></section>` +
            '<p id="elsewhere">words</p>',
        );
        fixture.start();
        const dispatch = (selector: string, type: string): void => {
          fixture.document.querySelector(selector)!.dispatchEvent(
            new (fixture.document.defaultView as unknown as { Event: typeof Event })
              .Event(type, { bubbles: true }),
          );
        };
        dispatch('#elsewhere', 'pointerover');
        expect(fixture.port.messages).toHaveLength(1);
        // `.card:hover .box { display: block }`: the pointer is on the title.
        fixture.restyleSilently(fixture.document.querySelector('#box')!, null);
        dispatch('#title', 'pointerover');
        expect(fixture.port.messages).toHaveLength(2);
        expect(values(fixture)).toEqual(['narrow value', 'narrow placeholder']);
        fixture.session.dispose();
      });

      it('reads editor text that a fade shows, from the box the fade is on (D179)', () => {
        const fixture = editors(
          '<div id="modal" style="visibility: hidden"><form><label>' +
            '<div contenteditable="true">faded draft</div></label></form></div>',
        );
        expect(fixture.start()).toEqual([]);
        fixture.restyleSilently(fixture.document.querySelector('#modal')!, null);
        fixture.document.querySelector('#modal')!.dispatchEvent(
          new (fixture.document.defaultView as unknown as { Event: typeof Event })
            .Event('transitionend', { bubbles: true }),
        );
        expect(fixture.port.messages.at(-1)!.records.map(({ text }) => text))
          .toEqual(['faded draft']);
        fixture.session.dispose();
      });

      it('scans a while after a rule put into a sheet, where a field was asked about (D179)', () => {
        const fixture = editors(`<div id="box" style="display: none">${FIELD}</div>`);
        fixture.start();
        fixture.restyleSilently(fixture.document.querySelector('#box')!, null);
        const from = fixture.timers.length;
        noteSemanticSourceStyleSheetChange(fixture.document as unknown as Document);
        noteSemanticSourceStyleSheetChange(fixture.document as unknown as Document);
        // The second put off the first: one wait, one scan.
        expect(fixture.timers.length - from).toBe(1);
        expect(timerDelays.get(fixture.timers.at(-1)!)).toBeGreaterThanOrEqual(600);
        expect(fixture.port.messages).toHaveLength(1);
        expect(fixture.runTimersSince(from)).toBe(1);
        expect(values(fixture)).toEqual(['narrow value', 'narrow placeholder']);
        fixture.session.dispose();
        const left = fixture.timers.length;
        noteSemanticSourceStyleSheetChange(fixture.document as unknown as Document);
        expect(fixture.timers.length).toBe(left);
      });

      it('reads editor text that a resize shows', () => {
        const fixture = editors(
          '<div id="box" style="display: none"><div contenteditable="true">narrow draft</div></div>',
        );
        expect(fixture.start()).toEqual([]);
        fixture.restyleSilently(fixture.document.querySelector('#box')!, null);
        expect(settle(fixture, 'resize')).toBe(1);
        expect(fixture.port.messages.at(-1)!.records.map(({ text }) => text))
          .toEqual(['narrow draft']);
        fixture.session.dispose();
      });

      it('starts no scan where the scan before asked about no field and no editor', () => {
        // A page with neither, and a page read without field values.
        const plain = editors('<div id="box"><p>words</p><button>Go</button></div>');
        plain.start();
        expect(settle(plain, 'resize', 3)).toBe(0);
        plain.session.dispose();
        const standard = editors(`<div id="box">${FIELD}</div>`);
        standard.start(STANDARD_REPLICA_READ_SCOPE);
        expect(settle(standard, 'resize', 3)).toBe(0);
        standard.session.dispose();
      });

      it('starts none once the page no longer holds a field', () => {
        const fixture = editors(`<div id="box">${FIELD}</div><p id="other">words</p>`);
        fixture.start();
        expect(settle(fixture, 'resize')).toBe(1);
        // The fields go: the scan that follows asks about nothing.
        fixture.document.querySelector('#box')!.replaceChildren();
        fixture.restyle(fixture.document.querySelector('#other')!, 'color: red');
        expect(values(fixture)).toEqual([]);
        expect(settle(fixture, 'resize', 3)).toBe(0);
        fixture.session.dispose();
      });

      it('takes back a field a transition on its box, or a hover that leaves it, hides (D185)', () => {
        const fixture = editors(
          `<section id="card"><div id="row"><span id="label">Name</span><b id="go">Go</b>${FIELD}</div></section>` +
            '<p id="elsewhere">words</p>',
        );
        fixture.start();
        expect(values(fixture)).toEqual(['narrow value', 'narrow placeholder']);
        const Event = (fixture.document.defaultView as unknown as { Event: typeof globalThis.Event }).Event;
        const dispatch = (selector: string, type: string, related?: string): void => {
          const event = new Event(type, { bubbles: true });
          Object.defineProperty(event, 'relatedTarget', {
            value: related ? fixture.document.querySelector(related) : null,
          });
          fixture.document.querySelector(selector)!.dispatchEvent(event);
        };
        const row = fixture.document.querySelector('#row')!;
        // Moving inside the card, or a transition of what the row holds, hides nothing.
        dispatch('#label', 'pointerout', '#field');
        dispatch('#go', 'transitionend');
        dispatch('#elsewhere', 'transitionend');
        expect(fixture.port.messages).toHaveLength(1);
        // `.card:hover .row { display: block }`: the pointer leaves the card.
        fixture.restyleSilently(row, 'display: none');
        dispatch('#label', 'pointerout', '#elsewhere');
        expect(fixture.port.messages).toHaveLength(2);
        expect(values(fixture).filter((text) => text.startsWith('narrow value'))).toEqual([]);
        // Shown again, then faded out by a transition on its own box.
        fixture.restyle(row, null);
        expect(fixture.port.messages.at(-1)!.records.map(({ text }) => text))
          .toContain('narrow value');
        fixture.restyleSilently(row, 'visibility: hidden');
        dispatch('#row', 'transitionend');
        expect(fixture.port.messages.at(-1)!.records.map(({ text }) => text))
          .not.toContain('narrow value');
        fixture.session.dispose();
      });

      it('starts none at a pointer or a focus event away from what it withheld', () => {
        const fixture = editors(
          `<div id="box" style="display: none">${FIELD}</div><p id="other">words</p>`,
        );
        fixture.start();
        const other = fixture.document.querySelector('#other')!;
        const from = fixture.timers.length;
        for (const type of ['pointerover', 'pointerout', 'focusin', 'focusout']) {
          other.dispatchEvent(new (fixture.document.defaultView as unknown as {
            Event: typeof Event;
          }).Event(type, { bubbles: true }));
        }
        expect(fixture.runTimersSince(from)).toBe(0);
        expect(fixture.port.messages).toHaveLength(1);
        fixture.session.dispose();
      });

      it('sets no timer once the session is over', () => {
        const fixture = editors(`<div id="box">${FIELD}</div>`);
        fixture.start();
        const resize = fixture.windowListeners.get('resize')!;
        resize();
        const armed = fixture.timers.at(-1)!;
        fixture.session.dispose();
        expect(fixture.windowListeners.has('resize')).toBe(false);
        expect(fixture.timers).not.toContain(armed);
        const left = fixture.timers.length;
        resize();
        expect(fixture.timers.length).toBe(left);
      });
    });

    it('sends nothing of an editor whose boxes cannot be read (they count as a secret)', () => {
      const fixture = editors(`<section id="broken">${NOTE}</section>`, { '#note': EDITOR });
      const note = fixture.document.querySelector('#note')!;
      Object.defineProperty(note, 'parentElement', {
        configurable: true,
        get: () => {
          throw new Error('unreadable');
        },
      });
      expect(fixture.start()).toEqual([]);
      fixture.session.dispose();
    });

    describe('and the value of a field that the tab does not show (D145)', () => {
      // Field values asked nothing of the kind: a text area and a text
      // field inside a box that is not displayed travelled, were held in
      // the mirror's fields and went to the translator.
      const FIELDS = '<textarea id="area">area value</textarea>' +
        '<input id="field" type="text" value="field value">' +
        '<input id="empty" type="text" placeholder="placeholder words">' +
        '<input id="mail" type="email" value="person@example.test">';
      const SENT = [
        'area value', 'field value', 'placeholder words', 'person@example.test',
      ];
      /** What the last batch carries of field values and placeholders. */
      const values = (
        fixture: ReturnType<typeof editors>,
        scope = FULL_VISIBLE_REPLICA_READ_SCOPE,
      ): readonly string[] => {
        fixture.start(scope);
        return fixture.port.messages.at(-1)!.records
          .filter(({ presentation }) =>
            presentation === 'value' || presentation === 'placeholder')
          .map(({ text }) => text ?? '');
      };

      it('sends the values of fields that are shown', () => {
        const fixture = editors(`<form>${FIELDS}</form>`);
        expect(values(fixture)).toEqual(SENT);
        fixture.session.dispose();
      });

      for (const [shape, page, roots] of [
        ['a box that is not displayed', `<div style="display: none"><p>${FIELDS}</p></div>`, {}],
        ['a box that is not visible', `<div style="visibility: hidden">${FIELDS}</div>`, {}],
        ['a box that is declared hidden and has no box', `<div hidden>${FIELDS}</div>`, {}],
        ['a dialog that is not open', `<dialog>${FIELDS}</dialog>`, {}],
        // Chrome 158 draws none of these (D187).
        ['a closed details', `<details><summary>More</summary><p>${FIELDS}</p></details>`, {}],
        ['a box of content-visibility: hidden', `<div style="content-visibility: hidden">${FIELDS}</div>`, {}],
        [
          'a box of a root that is not displayed, slotted there',
          `<x-note id="note">${FIELDS}</x-note>`,
          { '#note': '<div style="display: none"><slot></slot></div>' },
        ],
        [
          // Drawn nowhere: the mirror channel withholds it too (D192).
          'a child that its host\'s root gives no slot',
          `<x-note id="note"><div slot="nowhere">${FIELDS}</div></x-note>`,
          { '#note': '<div><slot></slot></div>' },
        ],
      ] as const) {
        it(`sends nothing of fields in ${shape}`, () => {
          const fixture = editors(page, roots);
          expect(values(fixture)).toEqual([]);
          const sent = JSON.stringify(fixture.port.messages);
          for (const text of SENT) expect(sent).not.toContain(text);
          fixture.session.dispose();
        });
      }

      it('sends the fields in a closed details\'s summary, and of an open one (D187)', () => {
        const fixture = editors(
          `<details><summary>${FIELDS}</summary><p>words</p></details>` +
            '<details open><summary>More</summary><input type="text" value="open value"></details>',
        );
        expect(values(fixture)).toEqual([...SENT, 'open value']);
        fixture.session.dispose();
      });

      it('sends nothing of a field that hides itself, and the one beside it', () => {
        const fixture = editors(
          '<input type="text" value="undisplayed value" style="display: none">' +
            '<textarea style="visibility: hidden">invisible value</textarea>' +
            '<input type="text" value="shown value">',
        );
        expect(values(fixture)).toEqual(['shown value']);
        expect(JSON.stringify(fixture.port.messages)).not.toContain('undisplayed value');
        expect(JSON.stringify(fixture.port.messages)).not.toContain('invisible value');
        fixture.session.dispose();
      });

      it('sends a field made visible again inside a box that is not visible', () => {
        const fixture = editors(
          '<div style="visibility: hidden"><input type="text" value="veiled value">' +
            '<input type="text" value="unveiled value" style="visibility: visible"></div>',
        );
        expect(values(fixture)).toEqual(['unveiled value']);
        fixture.session.dispose();
      });

      it('sends the value at the scan after the field is shown, and no more once it is hidden again', () => {
        const fixture = editors(`<div id="box" style="display: none">${FIELDS}</div>`);
        const box = fixture.document.querySelector('#box')!;
        const last = (): readonly string[] => fixture.port.messages.at(-1)!.records
          .filter(({ presentation }) =>
            presentation === 'value' || presentation === 'placeholder')
          .map(({ text }) => text ?? '');
        expect(values(fixture)).toEqual([]);
        fixture.restyle(box, null);
        expect(fixture.port.messages).toHaveLength(2);
        expect(last()).toEqual(SENT);
        fixture.restyle(box, 'display: none');
        expect(fixture.port.messages).toHaveLength(3);
        expect(last()).toEqual([]);
        fixture.session.dispose();
      });

      it('tells no length of a credential field the tab does not show (D179)', () => {
        const fixture = editors(
          '<input id="shown" type="password">' +
          '<div id="box" style="display: none"><input id="pw" type="password">' +
          '<input id="card" type="text" autocomplete="cc-number"></div>',
        );
        const field = (id: string) =>
          fixture.document.querySelector<HTMLInputElement>(`#${id}`)!;
        field('shown').value = 'hunter';
        field('pw').value = 'twelve chars';
        field('card').value = '41111111111111111';
        const lengths = (): number[] => fixture.port.messages.at(-1)!.proofs
          .flatMap((proof) => proof.kind === 'masked-length' ? [proof.length] : []);
        fixture.start();
        expect(lengths()).toEqual([6]);
        // Shown: the dots come with the scan that follows the change.
        fixture.restyle(fixture.document.querySelector('#box')!, null);
        expect(lengths()).toEqual([6, 12, 17]);
        fixture.restyle(fixture.document.querySelector('#box')!, 'visibility: hidden');
        expect(lengths()).toEqual([6]);
        fixture.session.dispose();
      });

      it('asks what is hidden where field values alone are read', () => {
        const scope = { ...PAGE_ONLY_REPLICA_READ_SCOPE, formValues: true };
        const shown = editors(`<form>${FIELDS}</form>`);
        // Without personal data values the e-mail address is not read.
        expect(values(shown, scope)).toEqual(SENT.slice(0, 3));
        shown.session.dispose();
        const hidden = editors(`<div style="display: none">${FIELDS}</div>`);
        expect(values(hidden, scope)).toEqual([]);
        hidden.session.dispose();
      });

      it('still tells whether a radio button the page hides is checked', () => {
        // Tabs made of radio buttons hide the buttons: the mirror shows
        // the panel of the one that is checked.
        const fixture = editors(
          '<input id="pick" type="radio" name="tab" checked style="display: none">' +
            '<input type="text" value="hidden beside it" style="display: none">',
        );
        Object.defineProperties(fixture.document.querySelector('#pick')!, {
          checked: { configurable: true, get: () => true },
          indeterminate: { configurable: true, get: () => false },
        });
        expect(values(fixture)).toEqual([]);
        expect(fixture.port.messages.at(-1)!.proofs).toContainEqual(
          expect.objectContaining({
            kind: 'choice-state',
            nodeId: nodeId(fixture.document.querySelector('#pick')!),
            checked: true,
          }),
        );
        fixture.session.dispose();
      });

      it('asks each box around a field once a scan', () => {
        const fixture = editors(
          '<main id="around"><form id="form">' +
            Array.from({ length: 40 }, (_, index) =>
              `<input type="text" value="value ${index}">`).join('') +
            '</form></main>',
        );
        const before = new Map(fixture.styleReads);
        expect(values(fixture)).toHaveLength(40);
        const reads = (selector: string): number => {
          const element = fixture.document.querySelector(selector)!;
          return (fixture.styleReads.get(element) ?? 0) - (before.get(element) ?? 0);
        };
        expect(reads('#form')).toBe(1);
        expect(reads('#around')).toBe(1);
        fixture.session.dispose();
      });

      it('reads the placeholder of a search box in a menu the mirror may open, and not what was typed there (D145)', () => {
        // The menu is collapsed: the tab shows nothing of it. The mirror may
        // open it for the reader, and its search box then says what the
        // page's says. A field hidden anywhere else sends neither.
        const { document, window } = parseHTML(`<html><body>
          <nav><div id="wrapper">
            <button id="trigger">Resources</button><div id="panel">
              <input id="search" type="search" placeholder="Search the site" value="typed words">
              <a href="/school">Startup School</a></div></div></nav>
          <div id="elsewhere"><input type="text" placeholder="Other words" value="other typed"></div>
          </body></html>`);
        installPaintedTabFixture(document, window as unknown as Window);
        const collapsed = new Set([
          document.querySelector('#panel')!,
          document.querySelector('#elsewhere')!,
        ]);
        const style = structuralMenuStyle(
          (element) => collapsed.has(element) ? 'display' : undefined,
        );
        Object.defineProperty(window, 'getComputedStyle', {
          configurable: true,
          value: style,
        });
        const port = new FakeSemanticPort(
          createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
        );
        const session = createSession(
          port, document, window, 'isolated-html', undefined, style,
        );
        port.emit(createSemanticSourceStart(
          'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
        ));
        const batch = port.messages[0]!;
        expect(batch.proofs.some((proof) => proof.kind === 'structural-menu'))
          .toBe(true);
        expect(batch.records
          .filter(({ presentation }) =>
            presentation === 'value' || presentation === 'placeholder')
          .map(({ presentation, text }) => [presentation, text]))
          .toEqual([['placeholder', 'Search the site']]);
        const sent = JSON.stringify(port.messages);
        expect(sent).not.toContain('typed words');
        expect(sent).not.toContain('Other words');
        expect(sent).not.toContain('other typed');
        session.dispose();
      });
    });
  });

  describe('an editor written as a bare attribute (D145)', () => {
    // `<div contenteditable>` and `contenteditable=""`: the attribute reads
    // as '' either way, which was also the reading of no attribute at all.
    // The editor's text was sent under no profile, and inside a menu or a
    // panel with a control it was read as that menu's own text.
    const scan = (markup: string, scope: typeof FULL_VISIBLE_REPLICA_READ_SCOPE) => {
      const { document, window } = parseHTML(`<html><body>${markup}</body></html>`);
      const port = new FakeSemanticPort(
        createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
      );
      const session = createSession(port, document, window);
      port.emit(createSemanticSourceStart('isolated-html', identity, scope));
      const batch = port.messages.at(-1)!;
      session.dispose();
      return { batch, sent: JSON.stringify(port.messages) };
    };

    for (const written of ['contenteditable', 'contenteditable=""', 'contenteditable="  "']) {
      it(`sends the text of <div ${written}> as editor text under Full visible`, () => {
        const { batch } = scan(
          `<div ${written}>typed draft<p>second draft</p></div>`,
          FULL_VISIBLE_REPLICA_READ_SCOPE,
        );
        expect(batch.records.map(({ text, gate, category, contentEditable }) =>
          [text, gate, category, contentEditable])).toEqual([
          ['typed draft', 'editableContent', 'editable', 'true'],
          ['second draft', 'editableContent', 'editable', 'true'],
        ]);
      });

      it(`sends nothing typed into <div ${written}> under Standard and Page only`, () => {
        for (const scope of [
          STANDARD_REPLICA_READ_SCOPE,
          PAGE_ONLY_REPLICA_READ_SCOPE,
        ]) {
          expect(scan(`<div ${written}>typed draft</div>`, scope).sent)
            .not.toContain('typed draft');
        }
      });
    }

    it('keeps an element that says it is not an editor, and one that says nothing, as page text', () => {
      const { batch } = scan(
        '<div contenteditable="false">plain words</div><div>other words</div>',
        FULL_VISIBLE_REPLICA_READ_SCOPE,
      );
      expect(batch.records.filter(({ gate }) => gate === 'editableContent'))
        .toEqual([]);
    });

    it('does not read what is typed into one as the text of an open panel with a control', () => {
      const markup = (written: string) =>
        '<button aria-expanded="true" aria-controls="panel">More</button>' +
        `<div id="panel"><p>panel words</p><div ${written}>typed draft</div></div>`;
      for (const written of ['contenteditable', 'contenteditable=""', 'contenteditable="true"']) {
        const { batch, sent } = scan(markup(written), STANDARD_REPLICA_READ_SCOPE);
        // A panel that holds an editor is no panel the mirror reads as a
        // whole: nothing of it is menu text, and nothing typed travels.
        expect(sent, written).not.toContain('typed draft');
        expect(batch.proofs.some((proof) => proof.kind === 'disclosure-state'), written)
          .toBe(false);
      }
    });

    it('does not read what is typed into one as the text of a site menu', () => {
      // Nor what is typed into a paragraph of one, as an editor of rich
      // text holds it: that was read as the menu's text for an editor
      // written in any way, where editor text is not read.
      for (const written of ['contenteditable', 'contenteditable=""', 'contenteditable="true"']) {
        const { document, window } = parseHTML(`<html><body>
          <nav><div id="wrapper">
            <button id="trigger">Resources</button><div id="panel">
              <a href="/school">Startup School</a>
              <div ${written}>typed draft<p>typed paragraph <b>in bold</b></p></div></div></div></nav>
          </body></html>`);
        installPaintedTabFixture(document, window as unknown as Window);
        const panel = document.querySelector('#panel')!;
        const port = new FakeSemanticPort(
          createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
        );
        const session = createSession(
          port, document, window, 'isolated-html', undefined,
          structuralMenuStyle((element) => element === panel ? 'display' : undefined),
        );
        port.emit(createSemanticSourceStart(
          'isolated-html', identity, STANDARD_REPLICA_READ_SCOPE,
        ));
        const sent = JSON.stringify(port.messages);
        expect(sent, written).not.toContain('typed draft');
        expect(sent, written).not.toContain('typed paragraph');
        expect(sent, written).not.toContain('in bold');
        // The menu is still offered, with its own text.
        expect(sent, written).toContain('Startup School');
        session.dispose();
      }
    });
  });

  it('separates Standard disabled state from Full current form state', () => {
    const { document, window } = parseHTML(
      '<html><body><select id="choice" disabled><option id="one" selected>One</option></select><input id="toggle" type="checkbox" disabled><div id="aria" role="checkbox" aria-checked="true" aria-disabled="true">Choice</div></body></html>',
    );
    const select = document.querySelector<HTMLSelectElement>('#choice')!;
    const one = document.querySelector<HTMLOptionElement>('#one')!;
    const toggle = document.querySelector<HTMLInputElement>('#toggle')!;
    let formStateReads = 0;
    let presentationStateReads = 0;
    Object.defineProperties(select, {
      selectedOptions: {
        configurable: true,
        get: () => {
          formStateReads += 1;
          return [one];
        },
      },
      multiple: {
        configurable: true,
        get: () => {
          presentationStateReads += 1;
          return false;
        },
      },
      disabled: { configurable: true, get: () => true },
    });
    Object.defineProperties(toggle, {
      checked: {
        configurable: true,
        get: () => {
          formStateReads += 1;
          return true;
        },
      },
      indeterminate: { configurable: true, get: () => false },
      disabled: { configurable: true, get: () => true },
    });
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(port, document, window);
    port.emit(createSemanticSourceStart(
      'isolated-html', identity, STANDARD_REPLICA_READ_SCOPE,
    ));

    expect(port.messages[0]!.proofs.length).toBeGreaterThan(0);
    expect(port.messages[0]!.proofs.every(
      (proof) => proof.kind === 'control-state' ||
        proof.kind === 'select-presentation' ||
        proof.kind === 'disclosure-state',
    )).toBe(true);
    expect(port.messages[0]!.proofs).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'control-state', nodeId: nodeId(select), disabled: true,
      }),
      expect.objectContaining({
        kind: 'control-state', nodeId: nodeId(toggle), disabled: true,
      }),
      expect.objectContaining({
        kind: 'select-presentation', nodeId: nodeId(select), multiple: false,
        size: null,
      }),
    ]));
    expect(formStateReads).toBe(0);
    expect(presentationStateReads).toBe(1);
    session.dispose();
  });

  it('does not read select, choice, or disclosure state in Page-only scope', () => {
    const { document, window } = parseHTML(
      '<html><body><select id="choice"><option>One</option></select><input id="toggle" type="checkbox"><button id="trigger" aria-expanded="false" aria-controls="panel">Open</button><div id="panel" hidden>Private panel</div></body></html>',
    );
    const select = document.querySelector<HTMLSelectElement>('#choice')!;
    const toggle = document.querySelector<HTMLInputElement>('#toggle')!;
    const trigger = document.querySelector<HTMLElement>('#trigger')!;
    let stateReads = 0;
    Object.defineProperty(select, 'selectedOptions', {
      configurable: true,
      get: () => {
        stateReads += 1;
        throw new Error('select state must remain unread');
      },
    });
    Object.defineProperty(toggle, 'checked', {
      configurable: true,
      get: () => {
        stateReads += 1;
        throw new Error('choice state must remain unread');
      },
    });
    Object.defineProperty(toggle, 'disabled', {
      configurable: true,
      get: () => {
        stateReads += 1;
        throw new Error('disabled state must remain unread');
      },
    });
    const originalGetAttribute = trigger.getAttribute.bind(trigger);
    trigger.getAttribute = ((name: string) => {
      if (name === 'aria-expanded' || name === 'aria-controls') {
        stateReads += 1;
        throw new Error('disclosure state must remain unread');
      }
      return originalGetAttribute(name);
    }) as typeof trigger.getAttribute;
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(port, document, window);
    port.emit(createSemanticSourceStart(
      'isolated-html', identity, PAGE_ONLY_REPLICA_READ_SCOPE,
    ));
    expect(port.messages[0]!.proofs).toEqual([]);
    expect(stateReads).toBe(0);
    session.dispose();
  });

  it('does not read editable or disclosure text while both gates are disabled', () => {
    const { document, window } = parseHTML(
      '<html><body><div contenteditable="true">private draft</div><button aria-controls="panel" aria-expanded="false">Open</button><div id="panel" hidden>private panel</div></body></html>',
    );
    let textReads = 0;
    for (const text of [
      document.querySelector('[contenteditable]')!.firstChild!,
      document.querySelector('#panel')!.firstChild!,
    ]) {
      Object.defineProperty(text, 'nodeValue', {
        configurable: true,
        get: () => {
          textReads += 1;
          throw new Error('disabled text gate must remain unread');
        },
      });
    }
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(port, document, window);
    port.emit(createSemanticSourceStart(
      'isolated-html', identity, PAGE_ONLY_REPLICA_READ_SCOPE,
    ));
    expect(port.messages[0]!.records).toEqual([]);
    expect(textReads).toBe(0);
    session.dispose();
  });

  it('fails closed before value or state access when computed style throws', () => {
    const { document, window } = parseHTML(
      '<html><body><input id="draft" type="text"><input id="toggle" type="checkbox"></body></html>',
    );
    const draft = document.querySelector<HTMLInputElement>('#draft')!;
    const toggle = document.querySelector<HTMLInputElement>('#toggle')!;
    let sensitiveReads = 0;
    Object.defineProperty(draft, 'value', {
      configurable: true,
      get: () => {
        sensitiveReads += 1;
        throw new Error('value must remain unread');
      },
    });
    Object.defineProperty(toggle, 'checked', {
      configurable: true,
      get: () => {
        sensitiveReads += 1;
        throw new Error('state must remain unread');
      },
    });
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(
      port,
      document,
      window,
      'isolated-html',
      undefined,
      (element) => {
        if (element === draft || element === toggle) {
          throw new Error('computed style unavailable');
        }
        return {
          display: 'block',
          visibility: 'visible',
          getPropertyValue: () => 'none',
        } as unknown as CSSStyleDeclaration;
      },
    );
    port.emit(createSemanticSourceStart(
      'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));
    expect(port.messages[0]!.records.some(
      ({ nodeId: id }) => id === nodeId(draft) || id === nodeId(toggle),
    )).toBe(false);
    expect(port.messages[0]!.proofs.some(
      (proof) => 'nodeId' in proof &&
        (proof.nodeId === nodeId(draft) || proof.nodeId === nodeId(toggle)),
    )).toBe(false);
    expect(sensitiveReads).toBe(0);
    session.dispose();
  });

  it('carries public labels without touching withheld ordinary or personal values', () => {
    const { document, window } = parseHTML(
      '<html><body><input id="query" type="text" aria-label="Search"><input id="email" type="email" aria-label="Email address"></body></html>',
    );
    for (const control of document.querySelectorAll<HTMLInputElement>('input')) {
      Object.defineProperty(control, 'value', {
        configurable: true,
        get: () => {
          throw new Error('withheld values must not be read');
        },
      });
    }
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(port, document, window);
    port.emit(createSemanticSourceStart('isolated-html', identity, {
      ...FULL_VISIBLE_REPLICA_READ_SCOPE,
      formValues: false,
      personalDataValues: false,
    }));

    expect(port.messages[0]!.records).toEqual(expect.arrayContaining([
      expect.objectContaining({
        category: 'ordinary-form', gate: 'controlSemantics',
        presentation: 'label', text: 'Search',
      }),
      expect.objectContaining({
        category: 'personal', gate: 'controlSemantics',
        presentation: 'label', text: 'Email address',
      }),
    ]));
    expect(port.messages[0]!.records.some(
      ({ presentation }) => presentation === 'value',
    )).toBe(false);
    session.dispose();
  });

  it('shares sticky secret history across reconnects for one bridge document', () => {
    const { document, window } = parseHTML(
      '<html><body><input id="secret" type="password"></body></html>',
    );
    const secret = document.querySelector<HTMLInputElement>('#secret')!;
    let reads = 0;
    Object.defineProperty(secret, 'value', {
      configurable: true,
      get: () => {
        reads += 1;
        return 'credential';
      },
    });
    const classifier = new StickySourceSecretClassifier();
    const firstPort = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const first = createSession(
      firstPort,
      document,
      window,
      'isolated-html',
      classifier,
    );
    firstPort.emit(createSemanticSourceStart(
      'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));
    expect(firstPort.messages[0]!.records).toEqual([]);
    // Only the password's length travels (D91).
    expect(JSON.stringify(firstPort.messages)).not.toContain('credential"');
    expect(firstPort.messages[0]!.proofs).toEqual([
      expect.objectContaining({ kind: 'masked-length', length: 10 }),
    ]);
    const readsWhilePassword = reads;
    first.dispose();

    secret.setAttribute('type', 'text');
    const secondPort = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const second = createSession(
      secondPort,
      document,
      window,
      'isolated-html',
      classifier,
    );
    secondPort.emit(createSemanticSourceStart(
      'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));
    expect(secondPort.messages[0]!.records).toEqual([]);
    expect(secondPort.messages[0]!.proofs).toEqual([]);
    expect(reads).toBe(readsWhilePassword);
    second.dispose();
  });

  it('rejects ambiguous, non-activating, invalid, secret, and oversized disclosures', () => {
    const cases = [
      '<button aria-expanded="false" aria-controls="panel">Menu</button><div id="panel">visible closed leak</div>',
      '<div aria-expanded="false" aria-controls="panel">No controller</div><div id="panel">leak one</div>',
      '<button aria-expanded="false" aria-controls="panel">Menu</button><div id="panel">leak two</div><div id="panel">duplicate</div>',
      '<button aria-expanded="false" aria-haspopup="false" aria-controls="panel">Menu</button><div id="panel">leak three</div>',
      '<button aria-expanded="false" aria-controls="panel">Menu</button><div id="panel"><input type="password">leak four</div>',
      `<button aria-expanded="false" aria-controls="panel">Menu</button><div id="panel">${'<span>x</span>'.repeat(1_025)}</div>`,
    ];
    for (const markup of cases) {
      const { document, window } = parseHTML(`<html><body>${markup}</body></html>`);
      const port = new FakeSemanticPort(
        createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
      );
      const session = createSession(port, document, window);
      port.emit(createSemanticSourceStart(
        'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
      ));
      expect(port.messages[0]!.records.some(
        ({ gate }) => gate === 'disclosureContent',
      )).toBe(false);
      session.dispose();
    }
  });

  it('reads a panel that holds an element saying it is not an editor (A4)', () => {
    const { document, window } = parseHTML(
      '<html><body><button aria-expanded="true" aria-controls="panel">More</button>' +
      '<div id="panel"><div contenteditable="false">plain words</div></div></body></html>',
    );
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(port, document, window);
    port.emit(createSemanticSourceStart(
      'isolated-html', identity, STANDARD_REPLICA_READ_SCOPE,
    ));
    const batch = port.messages[0]!;
    // A rich-text toolbar says `contenteditable="false"` on its buttons; the
    // panel around them is still a panel the mirror may open.
    expect(batch.proofs.some((proof) => proof.kind === 'disclosure-state'))
      .toBe(true);
    expect(batch.records.map(({ text }) => text)).toContain('plain words');
    session.dispose();
  });

  it('reads the page again when a late closed root is found above it (A1)', () => {
    const { document, window } = parseHTML(
      '<html><body>' +
      '<button aria-expanded="false" aria-controls="panel">More</button>' +
      '<div id="panel" hidden>slotted words</div>' +
      '</body></html>',
    );
    const host = document.querySelector('#panel')!;
    const text = host.firstChild!;
    const roots = closedRootReader();
    installSourceShadowRootReader(document, roots.read);
    let assignedSlot: Element | null = null;
    Object.defineProperty(text, 'assignedSlot', {
      configurable: true,
      get: () => assignedSlot,
    });
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(
      port, document, window, 'isolated-html', undefined,
      (element) => ({
        display: element.hasAttribute('hidden') ? 'none' : 'block',
        visibility: 'visible',
        getPropertyValue: (name: string) =>
          name === '-webkit-text-security' &&
            element.getAttribute('data-mask') === '' ? 'disc' : 'none',
      }) as unknown as CSSStyleDeclaration,
    );
    port.emit(createSemanticSourceStart(
      'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));
    const first = port.messages[0]!;
    expect(first.records.map(({ text: value }) => value))
      .toContain('slotted words');
    port.emit(createSemanticSourceAck(
      identity, first.policyFingerprint, first.sequence,
    ));

    // The page wraps the slot in a masking box, in a root Chrome keeps
    // closed. Nothing fires, and the text is public until a reader finds it.
    const root = roots.attach(host, '<div data-mask=""><slot></slot></div>');
    assignedSlot = root.querySelector('slot')!;
    // The base channel's host rotation asks Chrome again about the host.
    expect(probeSourceShadowRoot(host)).toBe(root);

    const second = port.messages[1];
    expect(second).toBeDefined();
    expect(second!.records.map(({ text: value }) => value))
      .not.toContain('slotted words');
    session.dispose();
  });

  it('remembers a same-task credential change the observer has not delivered (A2)', () => {
    const { document, window } = parseHTML(
      '<html><body><main id="page">page words</main></body></html>',
    );
    const page = document.querySelector('#page')!;
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const harness: SemanticMutationHarness = { observed: [], pending: [] };
    const session = createSession(
      port, document, window, 'isolated-html',
      undefined, undefined, undefined, harness,
    );
    port.emit(createSemanticSourceStart(
      'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));
    const first = port.messages[0]!;
    port.emit(createSemanticSourceAck(
      identity, first.policyFingerprint, first.sequence,
    ));

    // One task: the page makes a password field, types a credential into it
    // and shows it as text. The scan is scheduled before the observer's own
    // microtask, and the record that says what the field was is still queued.
    const field = document.createElement('input');
    field.setAttribute('type', 'password');
    field.value = 'hunter22';
    page.append(field);
    field.setAttribute('type', 'text');
    harness.pending!.push(
      {
        type: 'childList',
        target: page,
        addedNodes: [field],
        removedNodes: [],
      } as unknown as MutationRecord,
      {
        type: 'attributes',
        target: field,
        attributeName: 'type',
        oldValue: 'password',
      } as unknown as MutationRecord,
    );
    session.refresh();

    expect(JSON.stringify(port.messages)).not.toContain('hunter22');
    session.dispose();
  });

  it('remembers a mask removed through the field\'s own style object (A2)', () => {
    const { document, window } = parseHTML(
      '<html><body><main id="page">page words</main></body></html>',
    );
    const page = document.querySelector('#page')!;
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const harness: SemanticMutationHarness = { observed: [], pending: [] };
    const session = createSession(
      port, document, window, 'isolated-html',
      undefined, undefined, undefined, harness,
    );
    port.emit(createSemanticSourceStart(
      'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));
    const first = port.messages[0]!;
    port.emit(createSemanticSourceAck(
      identity, first.policyFingerprint, first.sequence,
    ));

    // One task: a masked field is made and unmasked through its style object.
    // The style attribute's record, with the old mask, is not delivered yet.
    const field = document.createElement('input');
    field.setAttribute('type', 'text');
    field.setAttribute('style', '-webkit-text-security:disc');
    field.value = 'hunter22';
    page.append(field);
    field.style.setProperty('-webkit-text-security', 'none');
    harness.pending!.push(
      {
        type: 'childList',
        target: page,
        addedNodes: [field],
        removedNodes: [],
      } as unknown as MutationRecord,
      {
        type: 'attributes',
        target: field,
        attributeName: 'style',
        oldValue: '-webkit-text-security:disc',
      } as unknown as MutationRecord,
    );
    session.refresh();

    expect(JSON.stringify(port.messages)).not.toContain('hunter22');
    session.dispose();
  });

  it('stops watching and listening to a shadow root whose host left the page (A3)', () => {
    const { document, window } = parseHTML(
      '<html><body><div id="host">host words</div></body></html>',
    );
    const host = document.querySelector('#host')!;
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = '<span>inside words</span>';
    const listeners = trackedRootListeners(root);
    const harness: SemanticMutationHarness = { observed: [] };
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(
      port, document, window, 'isolated-html',
      undefined, undefined, undefined, harness,
    );
    port.emit(createSemanticSourceStart(
      'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));
    const first = port.messages[0]!;
    expect(harness.observed).toContain(root);
    expect(listeners.count()).toBeGreaterThan(0);
    port.emit(createSemanticSourceAck(
      identity, first.policyFingerprint, first.sequence,
    ));

    host.remove();
    const observedBefore = harness.observed.length;
    session.refresh();
    // The root is let go instead of kept, with everything in it, for the
    // session's lifetime; the document is watched again, and nothing else.
    expect(harness.observed.slice(observedBefore)).toEqual([document]);
    expect(harness.disconnects).toBe(1);
    expect(listeners.count()).toBe(0);

    // A host put back is met by the next scan and watched again.
    document.body.append(host);
    const reobservedBefore = harness.observed.length;
    session.refresh();
    expect(harness.observed.slice(reobservedBefore)).toContain(root);
    expect(listeners.count()).toBeGreaterThan(0);
    session.dispose();
  });
});

// D179: after a whole first batch, a batch carries only what changed.
describe('semantic batches of what changed', () => {
  const stateOf = (batch: SemanticSourceBatch) => ({
    records: batch.records.map((record) =>
      `${record.recordId}:${record.presentation}:${record.text}`),
    proofs: batch.proofs.map((proof) => semanticSourceProofSignature(proof)),
  });
  const freshState = (document: Document, window: Window) => {
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(port, document, window);
    port.emit(createSemanticSourceStart('isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE));
    session.dispose();
    return stateOf(port.messages[0]!);
  };
  const ack = (port: FakeSemanticPort, protocolVersion?: 2 | 3) => {
    const last = port.messages.at(-1)!;
    port.emit(createSemanticSourceAck(
      identity,
      last.policyFingerprint,
      last.sequence,
      protocolVersion,
    ));
  };

  it('sends one changed label, not the page, and the state it leaves is the page\'s', () => {
    const buttons = Array.from({ length: 30 }, (_, index) =>
      `<button id="b${index}" aria-label="Button ${index}">x</button>`).join('');
    const { document, window } = parseHTML(
      `<html><body>${buttons}<textarea id="draft">typed</textarea></body></html>`,
    );
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(port, document, window);
    port.emit(createSemanticSourceStart('isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE));
    expect(port.posted[0]!.delta).toBeUndefined();
    const whole = port.posted[0]!.records.length;
    expect(whole).toBeGreaterThan(30);

    document.getElementById('b7')!.setAttribute('aria-label', 'Changed');
    session.refresh();
    ack(port);
    const change = port.posted[1]!;
    expect(change.delta).toMatchObject({
      base: 1,
      removedRecordIds: [],
      recordPlacements: [],
      recordCount: whole,
    });
    expect(change.records.map(({ text }) => text)).toEqual(['Changed']);
    expect(change.byteLength * 10).toBeLessThan(port.posted[0]!.byteLength);
    expect(stateOf(port.messages[1]!)).toEqual(freshState(document, window as unknown as Window));

    // One leaves, one comes in the middle, one moves to the end.
    document.getElementById('b3')!.remove();
    const added = document.createElement('button');
    added.setAttribute('aria-label', 'New one');
    document.getElementById('b12')!.before(added);
    document.body.append(document.getElementById('b0')!);
    session.refresh();
    ack(port);
    const moved = port.posted[2]!;
    expect(moved.delta?.removedRecordIds).toHaveLength(1);
    expect(moved.records.map(({ text }) => text)).toEqual(['New one']);
    expect(moved.delta!.recordPlacements.length).toBe(4);
    expect(stateOf(port.messages[2]!)).toEqual(freshState(document, window as unknown as Window));

    // Nothing changed: nothing is sent.
    session.refresh();
    ack(port);
    expect(port.posted).toHaveLength(3);
    session.dispose();
  });

  it('keeps the state a fresh read gives through many random changes', () => {
    let seed = 29;
    const random = (): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed / 2_147_483_648;
    };
    const { document, window } = parseHTML(
      '<html><body><main id="main"></main></body></html>',
    );
    const main = document.getElementById('main')!;
    let made = 0;
    const make = (): Element => {
      made += 1;
      const roll = random();
      if (roll < 0.4) {
        const button = document.createElement('button');
        button.setAttribute('aria-label', `Label ${made}`);
        if (random() < 0.3) button.setAttribute('disabled', '');
        return button;
      }
      if (roll < 0.7) {
        const field = document.createElement('input');
        field.setAttribute('type', 'text');
        field.setAttribute('placeholder', `Field ${made}`);
        return field;
      }
      const choice = document.createElement('input');
      choice.setAttribute('type', 'checkbox');
      return choice;
    };
    for (let index = 0; index < 20; index += 1) main.append(make());
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(port, document, window);
    port.emit(createSemanticSourceStart('isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE));
    ack(port);
    let deltas = 0;
    for (let step = 0; step < 60; step += 1) {
      for (let change = 0; change < 1 + Math.floor(random() * 3); change += 1) {
        const children = [...main.children];
        const pick = children[Math.floor(random() * children.length)];
        const roll = random();
        if (!pick || roll < 0.2) main.append(make());
        else if (roll < 0.35) pick.remove();
        else if (roll < 0.5) main.insertBefore(pick, children[Math.floor(random() * children.length)] ?? null);
        else if (roll < 0.65) pick.before(make());
        else if (pick.localName === 'button') {
          pick.setAttribute('aria-label', `Relabelled ${step}`);
        } else if (pick.getAttribute('type') === 'checkbox') {
          (pick as HTMLInputElement).checked = !(pick as HTMLInputElement).checked;
        } else {
          (pick as HTMLInputElement).value = random() < 0.5 ? '' : `typed ${step}`;
        }
      }
      // Nothing is in flight: a change is posted at once, and then taken.
      const sent = port.posted.length;
      session.refresh();
      if (port.posted.length === sent) continue;
      if (port.posted.at(-1)!.delta) deltas += 1;
      expect(stateOf(port.messages.at(-1)!)).toEqual(
        freshState(document, window as unknown as Window),
      );
      ack(port);
    }
    expect(port.disconnects).toBe(0);
    expect(deltas).toBeGreaterThan(30);
    session.dispose();
  });

  it('answers a panel of version 2 with whole states, and ends on an ACK of another version', () => {
    const { document, window } = parseHTML(
      '<html><body><button id="a" aria-label="One">x</button><button aria-label="Two">y</button></body></html>',
    );
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(port, document, window);
    port.emit(createSemanticSourceStart(
      'isolated-html',
      identity,
      FULL_VISIBLE_REPLICA_READ_SCOPE,
      2,
    ));
    expect(port.posted[0]!.protocolVersion).toBe(2);
    document.getElementById('a')!.setAttribute('aria-label', 'Changed');
    session.refresh();
    ack(port, 2);
    expect(port.posted[1]!.protocolVersion).toBe(2);
    expect(port.posted[1]!.delta).toBeUndefined();
    expect(port.posted[1]!.records.map(({ text }) => text)).toEqual(
      expect.arrayContaining(['Changed', 'Two']),
    );
    document.getElementById('a')!.setAttribute('aria-label', 'Again');
    session.refresh();
    ack(port, 3);
    expect(port.disconnects).toBe(1);
    expect(port.posted).toHaveLength(2);
    session.dispose();
  });
});

describe('what the semantic scan reads as the tab draws it (D187)', () => {
  function scan(markup: string, prepare?: (document: Document) => void) {
    const { document, window } = parseHTML(`<html><body>${markup}</body></html>`);
    prepare?.(document as unknown as Document);
    installPaintedTabFixture(document as unknown as Document, window as unknown as Window);
    // The label rules ask the page's own window (linkedom's windows share
    // what is put on one) and name `Node`.
    const style = (element: Element) => ({
      display: element.hasAttribute('hidden') ? 'none' : 'block',
      visibility: 'visible',
      getPropertyValue: () => '',
    }) as unknown as CSSStyleDeclaration;
    const ownStyle = Object.getOwnPropertyDescriptor(window, 'getComputedStyle');
    Object.defineProperty(window, 'getComputedStyle', { configurable: true, value: style });
    onTestFinished(() => {
      if (ownStyle) Object.defineProperty(window, 'getComputedStyle', ownStyle);
      else Reflect.deleteProperty(window, 'getComputedStyle');
    });
    const globalNode = Object.getOwnPropertyDescriptor(globalThis, 'Node');
    Object.defineProperty(globalThis, 'Node', {
      configurable: true,
      writable: true,
      value: (window as unknown as { Node: typeof Node }).Node,
    });
    onTestFinished(() => {
      if (globalNode) Object.defineProperty(globalThis, 'Node', globalNode);
      else delete (globalThis as { Node?: unknown }).Node;
    });
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(
      port, document, window, 'isolated-html', undefined, style,
    );
    port.emit(createSemanticSourceStart(
      'isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE,
    ));
    onTestFinished(() => session.dispose());
    return { document, message: port.messages[0]! };
  }
  function choose(select: Element, chosen: readonly Element[], multiple: boolean): void {
    Object.defineProperties(select, {
      selectedOptions: { configurable: true, get: () => chosen },
      multiple: { configurable: true, get: () => multiple },
    });
  }

  it('reads the label a closed dropdown draws for a hidden chosen option', () => {
    const { document, message } = scan(`
      <select id="a"><option id="a0" hidden disabled>Choose one</option><option>A1</option></select>
      <select id="b"><optgroup hidden label="g"><option id="b0">Hidden group</option></optgroup><option>B1</option></select>
      <select id="c"><option id="c0" hidden role="textbox">Editor option</option><option>C1</option></select>`,
    (document) => {
      for (const id of ['a', 'b', 'c']) {
        choose(document.querySelector(`#${id}`)!, [document.querySelector(`#${id}0`)!], false);
      }
    });
    const at = (id: string) => document.querySelector(`#${id}`)!;
    const state = (id: string) => message.proofs.find((proof) =>
      proof.kind === 'select-state' && proof.nodeId === nodeId(at(id)));
    const selection = (id: string) => message.records.find((record) =>
      record.nodeId === nodeId(at(id)) && record.presentation === 'selection')?.text;
    expect(state('a')).toMatchObject({ selectedOptionNodeIds: [nodeId(at('a0'))] });
    expect(selection('a')).toBe('Choose one');
    expect(selection('b')).toBe('Hidden group');
    // What makes a label private still does, hidden or not.
    expect(state('c')).toBeUndefined();
    expect(JSON.stringify(message)).not.toContain('Editor option');
  });

  it('marks the rows a list box draws when a chosen option is hidden', () => {
    const { document, message } = scan(`
      <select id="f" multiple><option id="f0" hidden>F hidden</option><option id="f1">F shown</option><option>F other</option></select>`,
    (document) => {
      choose(document.querySelector('#f')!,
        [document.querySelector('#f0')!, document.querySelector('#f1')!], true);
    });
    const at = (id: string) => document.querySelector(`#${id}`)!;
    expect(message.proofs).toContainEqual(expect.objectContaining({
      kind: 'select-state',
      nodeId: nodeId(at('f')),
      selectedOptionNodeIds: [nodeId(at('f1'))],
    }));
    expect(JSON.stringify(message)).not.toContain('F hidden');
  });
});

describe('a record the channel cannot carry (D250)', () => {
  const docx = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

  it.each([
    ['a link to a Word file', `<a href="/r.docx" type="${docx}" title="Report">r</a>`, true],
    ['a role with a line break', '<a href="/x" role="button\n" title="Report">x</a>', true],
    ['a token list with a line break',
      '<button autocomplete="off\n" aria-label="Report">x</button>', true],
    ['an element with an overlong name',
      `<x-${'a'.repeat(70)} role="button" aria-label="Report">x</x-${'a'.repeat(70)}>`, false],
  ])('is sent as it can be, or left out, and the rest goes on: %s', (_, markup, sent) => {
    const { document, window } = parseHTML(
      `<html><body><button aria-label="Save">S</button>${markup}</body></html>`,
    );
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(port, document, window);
    port.emit(createSemanticSourceStart('isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE));
    expect(port.messages).toHaveLength(1);
    const texts = port.messages[0]!.records.map((record) => record.text);
    expect(texts).toContain('Save');
    expect(texts.includes('Report')).toBe(sent);
    session.dispose();
  });

  it('fits what the page read of its stylesheet links into a full batch', () => {
    const { document, window } = parseHTML(
      '<html><head><link rel="stylesheet" href="https://example.test/a.css"></head><body>' +
      Array.from({ length: 1_300 }, (_, index) =>
        `<button aria-label="${`Button ${index} `.padEnd(3_400, 'x')}">b</button>`).join('') +
      '</body></html>',
    );
    const hrefs = Array.from({ length: 8 }, (_, index) =>
      `https://example.test/${String(index).padEnd(2_000, 'x')}.css`);
    Object.defineProperty(document, 'styleSheets', {
      configurable: true,
      value: hrefs.map((href) => ({
        ownerNode: document.querySelector('link'),
        href,
        cssRules: [],
      })),
    });
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(port, document, window);
    port.emit(createSemanticSourceStart('isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE));
    expect(port.posted).toHaveLength(1);
    const batch = port.posted[0]!;
    expect(batch.records.length).toBeGreaterThan(1_000);
    expect(batch.records.length).toBeLessThan(1_300);
    expect(batch.linkedSheets?.hrefs).toEqual(hrefs);
    session.dispose();
  });
});

describe('what the page reads of its stylesheet links (D191)', () => {
  const ack = (port: FakeSemanticPort) => {
    const last = port.messages.at(-1)!;
    port.emit(createSemanticSourceAck(identity, last.policyFingerprint, last.sequence));
  };

  it('sends how far a CORS sheet of another origin reaches, from the page\'s copy', async () => {
    const href = 'https://cdn.example/site.css';
    const { document, window } = parseHTML(
      `<html><head><link rel="stylesheet" href="${href}"></head><body><button>Go</button></body></html>`,
    );
    const sheet = {
      href,
      ownerNode: document.querySelector('link'),
      get cssRules(): never {
        throw new Error('SecurityError');
      },
    };
    Object.defineProperty(document, 'styleSheets', { configurable: true, value: [sheet] });
    const fetched: string[] = [];
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(port, document, {
      ...window,
      performance: { getEntriesByName: () => [{}] },
      fetch: async (url: string, init: RequestInit) => {
        fetched.push(`${url} ${init.cache} ${init.credentials} ${init.mode}`);
        return {
          ok: true,
          headers: { get: () => null },
          text: async () => '.flag.on + nav { -webkit-text-security: disc } p:has(a) { color: red }',
        };
      },
    });
    port.emit(createSemanticSourceStart('isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE));
    // Not read yet: named nowhere, the panel asks everything for it.
    expect(port.posted[0]!.linkedSheets).toEqual({ reach: 'subtree', hrefs: [] });
    ack(port);
    await vi.waitFor(() => expect(port.posted).toHaveLength(2));
    expect(fetched).toEqual([`${href} force-cache omit cors`]);
    expect(port.posted[1]!.linkedSheets).toEqual({ reach: 'siblings', hrefs: [href] });
    // Read once: the next scan sends nothing new.
    session.refresh();
    ack(port);
    expect(port.posted).toHaveLength(2);
    expect(fetched).toHaveLength(1);
    session.dispose();
  });
});

describe('editors a page makes without the attribute (D192)', () => {
  const editorRecords = (port: FakeSemanticPort) =>
    port.posted[0]!.records.filter(({ category }) => category === 'editable');

  it('sends what is typed into one as editor text, with the page\'s mark, under Full visible only', () => {
    for (const scope of [
      FULL_VISIBLE_REPLICA_READ_SCOPE, STANDARD_REPLICA_READ_SCOPE, PAGE_ONLY_REPLICA_READ_SCOPE,
    ]) {
      const { document, window } = parseHTML(
        '<html><body><div id="note"><p>typed words</p></div></body></html>',
      );
      const note = document.querySelector('#note')!;
      // Editable by the page's style (`-webkit-user-modify`), and typed into.
      Object.defineProperty(note, 'isContentEditable', { configurable: true, value: true });
      expect(noteSourceEditingTarget(note)).toBe(note);
      const port = new FakeSemanticPort(
        createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
      );
      const session = createSession(port, document, window);
      port.emit(createSemanticSourceStart('isolated-html', identity, scope));
      if (scope === FULL_VISIBLE_REPLICA_READ_SCOPE) {
        expect(editorRecords(port)).toEqual([expect.objectContaining({
          text: 'typed words',
          tagName: 'div',
          contentEditable: SEMANTIC_PAGE_EDITOR_MARK,
          gate: 'editableContent',
          presentation: 'text',
        })]);
      } else {
        expect(JSON.stringify(port.posted)).not.toContain('typed words');
      }
      session.dispose();
    }
  });

  it('takes the root of a document in design mode for one', () => {
    const { document, window } = parseHTML(
      '<html><body><h1>A letter</h1><p>typed words</p></body></html>',
    );
    Object.defineProperty(document, 'designMode', { configurable: true, value: 'on' });
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(port, document, window);
    port.emit(createSemanticSourceStart('isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE));
    expect(editorRecords(port).map(({ text, tagName, contentEditable }) =>
      [text, tagName, contentEditable])).toEqual([
      ['A letter', 'html', SEMANTIC_PAGE_EDITOR_MARK],
      ['typed words', 'html', SEMANTIC_PAGE_EDITOR_MARK],
    ]);
    session.dispose();
  });
});

describe('a page whose images and forms take the names of its document\'s properties (D207)', () => {
  const PAGE = '<html><head><link rel="stylesheet" href="/site.css"></head><body>' +
    '<button aria-expanded="true" aria-controls="menu">Menu</button>' +
    '<ul id="menu"><li><a href="/a">First</a></li></ul><p>Plain words</p>' +
    '<form><img alt="" id="named"><input value="kept"></form></body></html>';
  const scan = (name?: string) => {
    const { document, window } = parseHTML(PAGE);
    const undo = name
      ? nameOnDocument(document as unknown as Document, name, document.getElementById('named')!)
      : () => {};
    try {
      const port = new FakeSemanticPort(
        createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
      );
      const session = createSession(port, document, window);
      port.emit(createSemanticSourceStart('isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE));
      session.refresh();
      session.dispose();
      const batch = port.posted[0];
      return JSON.stringify([
        batch?.records.map(({ text, tagName, category, gate }) => [text, tagName, category, gate]),
        batch?.linkedSheets,
      ]);
    } catch (error) {
      return String(error);
    } finally {
      undo();
    }
  };

  it('reads the page as it reads one without them', () => {
    const expected = scan();
    expect(expected).toContain('First');
    const differ = DOCUMENT_NAMES.filter((name) => scan(name) !== expected);
    expect(differ).toEqual([]);
  });
});

describe('a scan that reads only what changed (D217)', () => {
  const menus = Array.from({ length: 3 }, (_, index) =>
    `<div class="wrapper"><a href="/m${index}">Menu ${index}</a>` +
    `<div class="collapsed"><a href="/m${index}/a">Item ${index}</a></div></div>`).join('');
  const paragraphs = Array.from({ length: 40 }, (_, index) => `<p>Words ${index}</p>`).join('');
  const PAGE = `<html><body><button id="flip" aria-label="Play A">Play</button>` +
    `<nav>${menus}</nav>${paragraphs}</body></html>`;
  const NO_NAMES = {
    classes: new Set<string>(), ids: new Set<string>(), attributes: new Set<string>(),
    attributeReads: new Set<string>(), pseudoClasses: new Set<string>(),
    pseudoElements: new Set<string>(), hidingClasses: new Set<string>(),
  };

  /** A page, its session started and its first batch acknowledged; reads of style counted by element. */
  const started = (
    styleNames?: () => typeof NO_NAMES | undefined,
    markup = PAGE,
    labelRules = false,
  ) => {
    const { document, window } = parseHTML(markup);
    installPaintedTabFixture(document, window as unknown as Window);
    if (labelRules) {
      // In Chrome nothing under `display: none` has a box.
      for (const element of document.querySelectorAll('.collapsed *')) {
        Object.defineProperty(element, 'getClientRects', {
          configurable: true,
          value: () => Object.assign([], { item: () => null }) as DOMRectList,
        });
      }
    }
    const reads = new Map<Element, number>();
    const securityReads = new Map<Element, number>();
    const base = structuralMenuStyle((element) =>
      element.classList.contains('collapsed') ? 'display' : undefined);
    const style = ((element: Element) => {
      reads.set(element, (reads.get(element) ?? 0) + 1);
      const declaration = base(element);
      const read = declaration.getPropertyValue.bind(declaration);
      return Object.assign(Object.create(declaration) as CSSStyleDeclaration, {
        getPropertyValue: (name: string) => {
          if (name === '-webkit-text-security') {
            securityReads.set(element, (securityReads.get(element) ?? 0) + 1);
          }
          return read(name);
        },
      });
    }) as Window['getComputedStyle'];
    // The label rules ask the page's own window and name `Node` (D219).
    if (labelRules) {
      Object.defineProperty(window, 'getComputedStyle', { configurable: true, value: style });
      const globalNode = Object.getOwnPropertyDescriptor(globalThis, 'Node');
      Object.defineProperty(globalThis, 'Node', {
        configurable: true,
        writable: true,
        value: (window as unknown as { Node: typeof Node }).Node,
      });
      onTestFinished(() => {
        delete (window as unknown as Record<string, unknown>).getComputedStyle;
        if (globalNode) Object.defineProperty(globalThis, 'Node', globalNode);
        else delete (globalThis as { Node?: unknown }).Node;
      });
    }
    const harness: SemanticMutationHarness = { observed: [] };
    const port = new FakeSemanticPort(
      createSemanticSourcePortName(identity.sessionId, 'isolated-html'),
    );
    const session = createSession(
      port, document, window, 'isolated-html', undefined, style, undefined, harness,
      styleNames ? { styleNames } : {},
    );
    port.emit(createSemanticSourceStart('isolated-html', identity, FULL_VISIBLE_REPLICA_READ_SCOPE));
    const first = port.messages.at(-1)!;
    port.emit(createSemanticSourceAck(identity, first.policyFingerprint, first.sequence));
    const flip = document.getElementById('flip')!;
    /** The page changes the button's label, and the observer tells of it. */
    const change = (label: string) => {
      const oldValue = flip.getAttribute('aria-label');
      flip.setAttribute('aria-label', label);
      reads.clear();
      securityReads.clear();
      harness.callback!([{
        type: 'attributes', target: flip, attributeName: 'aria-label',
        attributeNamespace: null, oldValue,
        addedNodes: [] as unknown as NodeList, removedNodes: [] as unknown as NodeList,
        previousSibling: null, nextSibling: null,
      } as MutationRecord], {} as MutationObserver);
    };
    onTestFinished(() => session.dispose());
    return { document, window, port, session, flip, change, reads, securityReads, first };
  };
  const menuProofs = (batch: SemanticSourceBatch) =>
    batch.proofs.filter((proof) => proof.kind === 'structural-menu').length;

  it('classifies again only the element a change is in (D217)', () => {
    const page = started();
    expect(menuProofs(page.first)).toBe(3);
    page.change('Play B');
    const batch = page.port.messages.at(-1)!;
    expect(batch.sequence).toBe(page.first.sequence + 1);
    expect(JSON.stringify(batch)).toContain('Play B');
    // The button is read again, with what is above it; no paragraph, menu
    // or link is asked whether it masks text.
    expect(page.securityReads.get(page.flip) ?? 0).toBeGreaterThan(0);
    const others = [...page.securityReads.keys()].filter((element) =>
      ['p', 'nav', 'div', 'a'].includes(element.localName));
    expect(others.map((element) => element.outerHTML.slice(0, 40))).toEqual([]);
  });

  it('classifies every element again while a sheet of the page may mask text (D217)', () => {
    const page = started();
    const sheets = [{ cssRules: [{ cssText: '.x:hover { -webkit-text-security: disc }' }] }];
    Object.defineProperty(page.document, 'styleSheets', { configurable: true, get: () => sheets });
    onTestFinished(() => {
      delete (page.document as unknown as Record<string, unknown>).styleSheets;
    });
    page.change('Play B');
    const paragraph = page.document.querySelector('p')!;
    expect(page.securityReads.get(paragraph) ?? 0).toBeGreaterThan(0);
  });

  it('keeps the labels of options and the disclosures no change is in (D219)', () => {
    const options = Array.from({ length: 30 }, (_, index) =>
      `<option value="${index}">Choice ${index}</option>`).join('');
    // The dropdown sits in a menu's collapsed panel, where its labels are
    // read for the mirror to open it.
    const markup = `<html><body><button id="flip" aria-label="Play A">Play</button>` +
      '<button id="more" aria-expanded="false" aria-controls="drawer">More</button>' +
      '<div id="drawer" class="collapsed" hidden><a href="/x">Hidden link</a></div>' +
      '<nav><div class="wrapper"><a href="/shop">Shop</a><div class="collapsed">' +
      `<a href="/shop/a">Alpha</a><select id="pick">${options}</select></div></div>` +
      `${menus}</nav></body></html>`;
    const read = (styleNames?: () => typeof NO_NAMES | undefined) => {
      const page = started(styleNames, markup, true);
      expect(page.first.proofs.some((proof) => proof.kind === 'disclosure-state')).toBe(true);
      expect(JSON.stringify(page.first)).toContain('Choice 29');
      page.change('Play B');
      const batch = page.port.messages.at(-1)!;
      expect(JSON.stringify(batch)).toContain('Play B');
      const optionReads = [...page.document.querySelectorAll('option')]
        .reduce((sum, option) => sum + (page.reads.get(option) ?? 0), 0);
      return {
        optionReads,
        drawerReads: page.reads.get(page.document.getElementById('drawer')!) ?? 0,
        moreReads: page.reads.get(page.document.getElementById('more')!) ?? 0,
      };
    };
    const whole = read();
    const kept = read(() => NO_NAMES);
    // Without the census each option's label and the disclosure are read
    // again; with it, what a whole-page pass asks once is all.
    expect(kept.optionReads).toBeLessThan(whole.optionReads);
    expect(kept.drawerReads).toBeLessThan(whole.drawerReads);
    expect(kept.moreReads).toBeLessThan(whole.moreReads);
  });

  it('tells a sheet that may mask text from one that may not (D217)', () => {
    expect(styleSheetTextClassifies('nav li:hover > .sub { display: block }')).toBe(false);
    expect(styleSheetTextClassifies('p::after { content: "-webkit-text-security: disc" }')).toBe(false);
    expect(styleSheetTextClassifies('.md\\:flex { display: flex }')).toBe(false);
    expect(styleSheetTextClassifies('.x:focus { -webkit-text-security: disc }')).toBe(true);
    expect(styleSheetTextClassifies('.x { text-security: square }')).toBe(true);
    expect(styleSheetTextClassifies('.x { -webkit-text-secur\\69ty: disc }')).toBe(true);
    expect(styleSheetTextClassifies('@import url(other.css);')).toBe(true);
    const { document } = parseHTML('<html><body></body></html>');
    const page = document as unknown as Document;
    const sheetsOf = (sheets: unknown[]) => {
      Object.defineProperty(page, 'styleSheets', { configurable: true, get: () => sheets });
    };
    onTestFinished(() => {
      delete (page as unknown as Record<string, unknown>).styleSheets;
    });
    sheetsOf([{ cssRules: [{ cssText: 'p { color: red }' }] }]);
    expect(sourceSheetsMayClassify(page, [], undefined, () => undefined)).toBe(false);
    sheetsOf([{ cssRules: [{ cssText: 'p { -webkit-text-security: disc }' }] }]);
    expect(sourceSheetsMayClassify(page, [], undefined, () => undefined)).toBe(true);
    // A sheet that cannot be read, and that no page copy says, may.
    sheetsOf([{ href: 'https://cdn.example/site.css', get cssRules(): never { throw new Error('cross-origin'); } }]);
    expect(sourceSheetsMayClassify(page, [], undefined, () => undefined)).toBe(true);
    // A shadow root's adopted sheet counts too.
    sheetsOf([]);
    const root = { styleSheets: [], adoptedStyleSheets: [{ cssRules: [{ cssText: 'i { -webkit-text-security: disc }' }] }] };
    expect(sourceSheetsMayClassify(page, [root as unknown as ShadowRoot], undefined, () => undefined)).toBe(true);
  });

  it('keeps the menus it read where no change is, when no rule reads the attribute (D217)', () => {
    const page = started(() => NO_NAMES);
    const wrapper = page.document.querySelector('.wrapper')!;
    page.change('Play B');
    const kept = page.reads.get(wrapper) ?? 0;
    const batch = page.port.messages.at(-1)!;
    expect(JSON.stringify(batch)).toContain('Play B');

    // Without the census every container is read again.
    const unnamed = started();
    unnamed.change('Play B');
    const read = unnamed.reads.get(unnamed.document.querySelector('.wrapper')!) ?? 0;
    // The menu read asks the container, its panel and what is above them;
    // a whole-page pass of the policy asks each element once all the same.
    expect(kept).toBeLessThan(read);
    const total = (reads: Map<Element, number>) =>
      [...reads.values()].reduce((sum, count) => sum + count, 0);
    expect(total(page.reads)).toBeLessThan(total(unnamed.reads) / 2);
  });

  describe('typing into a field (D228)', () => {
    const FIELD_PAGE = PAGE.replace('<nav>', '<label>Search <input id="q" name="q"></label><nav>');
    const type = (page: ReturnType<typeof started>, text: string) => {
      const field = page.document.getElementById('q') as HTMLInputElement;
      field.value = text;
      page.reads.clear();
      page.securityReads.clear();
      const EventClass = (page.window as unknown as { Event: typeof Event }).Event;
      field.dispatchEvent(new EventClass('input', { bubbles: true }));
      return field;
    };
    const total = (reads: Map<Element, number>) =>
      [...reads.values()].reduce((sum, count) => sum + count, 0);

    it('reads the field again and keeps the rest when no rule reads a value', () => {
      const page = started(() => NO_NAMES, FIELD_PAGE);
      const field = type(page, 'hello world');
      const batch = page.port.messages.at(-1)!;
      expect(batch.sequence).toBe(page.first.sequence + 1);
      expect(JSON.stringify(batch)).toContain('hello world');
      expect(menuProofs(batch)).toBe(menuProofs(page.first));
      // Only the field is asked whether it masks text.
      expect(page.securityReads.get(field) ?? 0).toBeGreaterThan(0);
      const others = [...page.securityReads.keys()].filter((element) =>
        ['p', 'nav', 'div', 'a'].includes(element.localName));
      expect(others.map((element) => element.outerHTML.slice(0, 40))).toEqual([]);
    });

    it('reads the menus again where a rule reads a field\'s value', () => {
      const kept = started(() => NO_NAMES, FIELD_PAGE);
      type(kept, 'hello');
      const reading = started(() => ({
        ...NO_NAMES, pseudoClasses: new Set(['placeholder-shown']),
      }), FIELD_PAGE);
      type(reading, 'hello');
      const wrapper = (page: ReturnType<typeof started>) =>
        page.reads.get(page.document.querySelector('.wrapper')!) ?? 0;
      expect(wrapper(kept)).toBeLessThan(wrapper(reading));
      expect(total(kept.reads)).toBeLessThan(total(reading.reads));
      expect(JSON.stringify(reading.port.messages.at(-1))).toContain('hello');
    });

    it('reads everything again for an input event that is not a field\'s', () => {
      const page = started(() => NO_NAMES, FIELD_PAGE);
      page.securityReads.clear();
      const EventClass = (page.window as unknown as { Event: typeof Event }).Event;
      page.flip.dispatchEvent(new EventClass('input', { bubbles: true }));
      const asked = [...page.securityReads.keys()].filter((element) => element.localName === 'p');
      expect(asked.length).toBeGreaterThan(0);
    });
  });
});

const ids = new WeakMap<object, number>();
let nextId = 1;
function nodeId(node: object): number {
  let id = ids.get(node);
  if (!id) {
    id = nextId++;
    ids.set(node, id);
  }
  return id;
}

function createSession(
  port: FakeSemanticPort,
  sourceDocument: unknown,
  sourceWindow: unknown,
  bridge: 'isolated-html' = 'isolated-html',
  secretClassifier?: StickySourceSecretClassifier,
  getComputedStyle?: Window['getComputedStyle'],
  timers?: Array<() => void>,
  mutationHarness?: SemanticMutationHarness,
  extra: Partial<ConstructorParameters<typeof SemanticSourceSession>[0]> = {},
): SemanticSourceSession {
  return new SemanticSourceSession({
    ...extra,
    port,
    document: sourceDocument as Document,
    window: {
      ...(sourceWindow as object),
      getComputedStyle: getComputedStyle ?? ((element: Element) => ({
          display: element.hasAttribute('hidden') ? 'none' : 'block',
          visibility: 'visible',
          getPropertyValue: () => 'none',
        }) as unknown as CSSStyleDeclaration),
    } as unknown as Window,
    bridge,
    ...(secretClassifier ? { secretClassifier } : {}),
    getNodeId: (node) => nodeId(node),
    createMutationObserver: (callback) => {
      if (mutationHarness) mutationHarness.callback = callback;
      return {
        observe: (target) => mutationHarness?.observed.push(target),
        disconnect: () => {
          if (mutationHarness) {
            mutationHarness.disconnects = (mutationHarness.disconnects ?? 0) + 1;
          }
        },
        takeRecords: () => mutationHarness?.pending?.splice(0) ?? [],
      };
    },
    schedule: (callback) => callback(),
    setTimer: (callback, delayMs) => {
      timerDelays.set(callback, delayMs);
      if (timers) timers.push(callback);
      return callback;
    },
    clearTimer: (timer) => {
      if (!timers) return;
      const index = timers.indexOf(timer as () => void);
      if (index >= 0) timers.splice(index, 1);
    },
  });
}

/** How long each timer a session set was to wait. */
const timerDelays = new WeakMap<() => void, number>();

interface SemanticMutationHarness {
  readonly observed: Node[];
  callback?: MutationCallback;
  /** Records the observer holds until its own microtask (A2). */
  pending?: MutationRecord[];
  /** How many times the session let go of every observed root (A3). */
  disconnects?: number;
}

/** How many listeners a root holds, through its own two methods. */
function trackedRootListeners(root: ShadowRoot): { count: () => number } {
  const listeners = new Set<unknown>();
  const add = root.addEventListener.bind(root);
  const remove = root.removeEventListener.bind(root);
  Object.defineProperties(root, {
    addEventListener: {
      configurable: true,
      value: (
        type: string,
        listener: EventListenerOrEventListenerObject,
        options?: boolean | AddEventListenerOptions,
      ) => {
        listeners.add(listener);
        add(type, listener, options);
      },
    },
    removeEventListener: {
      configurable: true,
      value: (
        type: string,
        listener: EventListenerOrEventListenerObject,
        options?: boolean | EventListenerOptions,
      ) => {
        listeners.delete(listener);
        remove(type, listener, options);
      },
    },
  });
  return { count: () => listeners.size };
}

function installPaintedTabFixture(
  document: Document,
  _window: Window,
): void {
  for (const element of [...document.querySelectorAll('*')]) {
    Object.defineProperty(element, 'getClientRects', {
      configurable: true,
      value: () => paintedRectList(),
    });
  }
}

function paintedRectList(): DOMRectList {
  const rect = {
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: 320,
    bottom: 40,
    width: 320,
    height: 40,
    toJSON: () => ({}),
  } as DOMRect;
  return Object.assign([rect], {
    item: (index: number) => index === 0 ? rect : null,
  }) as unknown as DOMRectList;
}

function structuralMenuStyle(
  collapseFor: (
    element: Element,
  ) => 'display' | 'content-visibility' | 'opacity' | 'visibility' | undefined,
): Window['getComputedStyle'] {
  return ((element: Element) => {
    const collapse = collapseFor(element);
    return {
      display: collapse === 'display' ? 'none' : 'block',
      visibility: collapse === 'visibility' ? 'hidden' : 'visible',
      opacity: collapse === 'opacity' ? '0' : '1',
      overflowX: 'visible',
      overflowY: 'visible',
      getPropertyValue: (name: string) => {
        if (name === '-webkit-text-security') return 'none';
        if (name === 'content-visibility') {
          return collapse === 'content-visibility' ? 'hidden' : 'visible';
        }
        if (name === 'clip') return 'auto';
        if (name === 'clip-path') return 'none';
        if (name === 'overflow-x' || name === 'overflow-y') return 'visible';
        return '';
      },
    } as unknown as CSSStyleDeclaration;
  }) as Window['getComputedStyle'];
}

const tabFixtureComputedStyle = ((element: Element) => {
  const hidden = element.hasAttribute('hidden') ||
    element.getAttribute('aria-hidden')?.trim().toLowerCase() === 'true';
  return {
    display: hidden ? 'none' : 'block',
    visibility: 'visible',
    opacity: '1',
    getPropertyValue: (name: string) => {
      if (name === '-webkit-text-security') return 'none';
      if (name === 'content-visibility') return 'visible';
      if (name === 'clip') return 'auto';
      if (name === 'clip-path') return 'none';
      return '';
    },
  } as unknown as CSSStyleDeclaration;
}) as Window['getComputedStyle'];

function selectTab(document: Document, selected: 'a' | 'b'): void {
  for (const name of ['a', 'b'] as const) {
    const active = name === selected;
    const trigger = document.querySelector(`#tab-${name}`)!;
    const panel = document.querySelector(`#panel-${name}`)!;
    trigger.setAttribute('aria-selected', active ? 'true' : 'false');
    trigger.setAttribute('aria-expanded', active ? 'true' : 'false');
    panel.setAttribute('aria-hidden', active ? 'false' : 'true');
    if (active) panel.removeAttribute('hidden');
    else panel.setAttribute('hidden', '');
  }
}

class FakeSemanticPort implements SemanticSourcePort {
  /** Each batch as the page's whole state after it (D179). */
  readonly messages: SemanticSourceBatch[] = [];
  /** The batches as posted: a whole state, or what changed (D179). */
  readonly posted: SemanticSourceBatch[] = [];
  readonly #messageListeners = new Set<(message: unknown) => void>();
  readonly #disconnectListeners = new Set<() => void>();
  readonly onMessage = {
    addListener: (listener: (message: unknown) => void) =>
      this.#messageListeners.add(listener),
    removeListener: (listener: (message: unknown) => void) =>
      this.#messageListeners.delete(listener),
  };
  readonly onDisconnect = {
    addListener: (listener: () => void) => this.#disconnectListeners.add(listener),
    removeListener: (listener: () => void) =>
      this.#disconnectListeners.delete(listener),
  };
  disconnects = 0;

  constructor(readonly name: string) {}

  postMessage(message: SemanticSourceBatch): void {
    this.posted.push(message);
    this.messages.push(wholeSemanticBatch(this.messages.at(-1), message));
  }

  disconnect(): void {
    this.disconnects += 1;
  }

  emit(message: unknown): void {
    for (const listener of [...this.#messageListeners]) listener(message);
  }
}
