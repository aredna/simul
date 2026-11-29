import {
  sourceCall,
  sourceChildNodeList,
  sourceLocalName,
  sourceNodeType,
  sourceProperty,
} from './source-node-accessors';
import {
  MAX_SEMANTIC_SOURCE_BATCH_BYTES,
  MAX_SEMANTIC_SOURCE_NODE_IDENTITIES,
  MAX_SEMANTIC_SOURCE_PROOFS,
  MAX_SEMANTIC_SOURCE_RECORDS,
  MAX_SEMANTIC_SOURCE_TEXT,
  MAX_SEMANTIC_SELECT_SIZE,
  MAX_SEMANTIC_SELECTED_OPTION_NODE_IDS,
  MAX_SEMANTIC_MASKED_LENGTH,
  SEMANTIC_PAGE_EDITOR_MARK,
  SEMANTIC_SOURCE_PROTOCOL_VERSION,
  createSemanticSourceBatch,
  semanticSourceOrderPlacements,
  readSemanticSourceControllerMessage,
  readSemanticSourcePortIdentity,
  readSemanticSourceProof,
  readSemanticSourceRecord,
  semanticDisclosureRelationId,
  semanticStructuralMenuRelationId,
  semanticTabRelationId,
  semanticSourceProofIdentity,
  semanticSourceProofSignature,
  semanticSourceRecordId,
  semanticSourceBatchByteLength,
  type SemanticSourceBatch,
  type SemanticSourceBatchDelta,
  type SemanticSourceBridgeId,
  type SemanticSourceProtocolVersion,
  type SemanticDisclosurePopupRole,
  type SemanticSourceGate,
  type SemanticSourcePortIdentity,
  type SemanticSourcePresentation,
  type SemanticSourceProof,
  type SemanticSourceRecord,
  isSemanticAriaStateValue,
  semanticAriaStateAttribute,
  semanticAriaStateGate,
  type SemanticAriaState,
  type SemanticAriaRelation,
  MAX_SEMANTIC_ARIA_RELATIONSHIP_TARGETS,
} from './semantic-source-protocol';
import {
  readPageLinkedSheets,
  sourceSheetsMayClassify,
  type PageLinkedSheets,
} from './style-sheet-reach';
import {
  readCrossOriginSheetFromPageCache,
  sourceFieldValueChangeMayRestyle,
  sourceTextChangeMayRestyle,
  sourceVisibilityMutationMaySkip,
  type SourceCrossOriginSheetReader,
  type SourceStyleNames,
} from './source-style-names';
import {
  SOURCE_SECRET_CLASSIFIER_VERSION,
  StickySourceSecretClassifier,
  isMaskedCredentialInput,
  replicaReadScopeAdmits,
  sourceContentEditableFact,
  sourceDocumentSecretClassifier,
  type SourceClassificationFacts,
  type SourceEvidenceCategory,
} from './source-secret-classifier';
import {
  beginSourceControlledContentPolicy,
  beginSourceSelectLabelWalk,
  createSourceSecretAncestorMemo,
  hasSourceCredentialSecretAncestor,
  isSourceSelectLabelElementPublic,
  readSourceClosedSelectChosenLabel,
  readSourceFlatTreeElementPath,
  readSourceFlatTreeParentElement,
  readSourceSelectLabel,
  sourceControlledContentIndexChange,
  sourceControlledContentIndexedShadowRoots,
  sourceControlledContentMutationsMayChange,
  sourceElementPathHoldsPaint,
  sourceElementPathIsPainted,
  sourceElementPathShowsWithoutBox,
  type SourceControlledContentPolicy,
  type SourceControlledContentReuse,
  type SourceSecretAncestorMemo,
  type SourceSelectLabelWalk,
} from './source-privacy-policy';
import {
  isSourceSelectHiddenByItself,
  readSourceHiddenRegionState,
  readSourceSkippedContentState,
  sourceControlledTextIsWithheld,
  sourceElementIsEditorWithoutAttribute,
  sourceNodeIsUnslotted,
  type SourceSkippedContentState,
} from './html-mirror-sanitizer';
import type { ReplicaReadScope } from './read-scope-policy';
import {
  createSliceClock,
  type PassShareLedger,
  type SliceClock,
} from '../browser-scheduling';
import type { ReplicaSourceDocumentIdentity } from './source-identity';
import { sourceMutationMayChangeCurrentValue } from './source-mutation-filter';
import { acknowledgePortDisconnect } from '../port-disconnect';
import {
  askAboutSourceShadowRootsAbove,
  beginSourceShadowRootWalk,
  isSourceShadowRoot,
  listenForSourceShadowRoots,
  readSourceAssignedSlot,
  readSourceShadowRoot,
} from './source-shadow-root';
import {
  MAX_STRUCTURAL_MENU_TRIGGERS,
  hasStructuralMenuContext,
  isPlainStructuralMenuTrigger,
  isStructuralMenuPanelElement,
  mayBeStructuralButtonMenu,
  structuralMenuOpening,
  structuralMenuPanelCandidates,
} from './structural-menu-shape';

interface MessageEventPort {
  addListener(listener: (message: unknown) => void): void;
  removeListener(listener: (message: unknown) => void): void;
}

interface DisconnectEventPort {
  addListener(listener: () => void): void;
  removeListener(listener: () => void): void;
}

export interface SemanticSourcePort {
  readonly name: string;
  readonly onMessage: MessageEventPort;
  readonly onDisconnect: DisconnectEventPort;
  postMessage(message: SemanticSourceBatch): void;
  disconnect(): void;
}

export interface SemanticSourceSessionEnvironment {
  readonly port: SemanticSourcePort;
  readonly document: Document;
  readonly window: Window;
  /**
   * Reads a cross-origin stylesheet's text, for how far its rules reach
   * (D191): `readCrossOriginSheetFromPageCache` by default.
   */
  readonly readCrossOriginStyleSheet?: SourceCrossOriginSheetReader;
  readonly bridge: SemanticSourceBridgeId;
  readonly getNodeId: (node: Node) => number | undefined;
  /** Shared by every reconnect for this bridge's source-document lifetime. */
  readonly secretClassifier?: StickySourceSecretClassifier;
  /**
   * The injection-time scan for that classifier. The first read waits for
   * it, and starts in the task of the start message when it is done (D163).
   */
  readonly secretScan?: SourceDocumentSecretScan;
  /**
   * The site menus read so far, by container: shared the same way, so that
   * a menu the page has open is still known for one when the mirror is
   * built again and a new session reads the page.
   */
  readonly structuralMenus?: WeakMap<Element, {
    readonly trigger: Element;
    readonly panel: Element;
  }>;
  readonly createMutationObserver?: (
    callback: MutationCallback,
  ) => Pick<MutationObserver, 'observe' | 'disconnect'> & {
    /**
     * The records queued but not delivered yet. A scan can run before the
     * observer's own microtask (A2); a stand-in may leave this out.
     */
    readonly takeRecords?: () => MutationRecord[];
  };
  readonly schedule?: (callback: () => void) => void;
  /**
   * The clock of the scan's slices and of its busy time (D164). Without it
   * a scan is read in one task, as before slices; the bridge passes
   * `performance.now`.
   */
  readonly now?: () => number;
  /** Gives the page a turn between slices: `scheduler.yield()` by default. */
  readonly yieldToMain?: () => Promise<void>;
  /**
   * A slice's budget: the bridge passes `LIVE_SLICE_BUDGET_MS`; without it,
   * `DEFAULT_SLICE_BUDGET_MS`.
   */
  readonly sliceBudgetMs?: number;
  /** Units between two looks at the slice clock: `SCAN_CLOCK_EVERY` unless a test says. */
  readonly sliceClockEvery?: number;
  /**
   * The page's share of time for whole-page passes, shared with the
   * comparison of what the page paints (D164). Without it a scan never
   * waits for its turn.
   */
  readonly passShare?: PassShareLedger;
  readonly setTimer?: (callback: () => void, delayMs: number) => unknown;
  readonly clearTimer?: (timer: unknown) => void;
  readonly onDispose?: () => void;
  /**
   * The names the page's sheets mention, from the page reader's census
   * (D201, D217): undefined while they are not all known. With it, a change
   * no rule reads (an `aria-label` the sheets never name) leaves what the
   * last scan found of the menus for every container it is not in or
   * around. Without it every change counts, as before.
   */
  readonly styleNames?: () => SourceStyleNames | undefined;
}

/**
 * What the page changed since the last scan whose batch was posted, or
 * found unchanged (D217). `all` asks every element again: a change heard
 * as an event, not a record, or more roots than are kept. `paint` asks
 * every container's menu again: a record that may change what any rule
 * matches. `roots` are what each record names, the host at the top of its
 * shadow trees for a node inside one: an element whose attributes changed,
 * the elements a change put in; with `touched`, the parents of changed
 * text, they are what a menu around them is read again for.
 */
interface SemanticChangeJournal {
  all: boolean;
  paint: boolean;
  readonly roots: Set<Node>;
  readonly touched: Set<Node>;
}

/** Roots a journal keeps; past it every element is read again (D217). */
const MAX_SEMANTIC_CHANGE_ROOTS = 1_024;

function freshSemanticChangeJournal(all: boolean): SemanticChangeJournal {
  return { all, paint: all, roots: new Set(), touched: new Set() };
}

/** What one container's menu read gave, kept for the next scan (D217). */
interface KeptStructuralMenuRead {
  readonly write: { readonly trigger: Element; readonly panel: Element } | undefined;
  readonly menu: ValidatedStructuralMenu | undefined;
}

interface ElementClassification {
  readonly category: SourceEvidenceCategory;
  readonly facts: SourceClassificationFacts;
}

interface RevisionState {
  readonly signature: string;
  readonly revision: number;
}

interface SemanticSourceScan {
  readonly records: readonly SemanticSourceRecord[];
  readonly proofs: readonly SemanticSourceProof[];
}

/**
 * What a finished scan read, held until its batch is posted (D164): the
 * revisions, the candidates and the menus it found are the session's only
 * once the batch goes out, so a scan that is let go leaves no trace.
 */
interface StagedSemanticSourceScan {
  /** Nothing was read (no scope or no page): only `askedWhatIsShown` counts. */
  readonly empty?: boolean;
  readonly records: readonly SemanticSourceRecord[];
  /** The node of each record, in the same order. */
  readonly recordNodes: readonly Node[];
  readonly proofs: readonly SemanticSourceProof[];
  /** Whether each record's revision is new in this scan, in the same order. */
  readonly recordChanged: readonly boolean[];
  readonly recordRevisions: ReadonlyMap<number, RevisionState>;
  readonly proofRevisions: ReadonlyMap<string, RevisionState>;
  /** The nodes the scan named by their bridge id, to seal the batch with. */
  readonly nodesById: ReadonlyMap<number, Node>;
  readonly askedWhatIsShown: boolean;
  readonly structuralMenuWrites: ReadonlyMap<Element, {
    readonly trigger: Element;
    readonly panel: Element;
  } | undefined>;
  /** What each container's menu read gave, every container read (D217). */
  readonly structuralMenuReads?: ReadonlyMap<Element, KeptStructuralMenuRead>;
  readonly pollCandidates: readonly Element[] | undefined;
  readonly pollFingerprints: WeakMap<Element, string>;
  readonly presentationCandidates: WeakSet<Element>;
  /**
   * Where a field or an editor the scan withheld as hidden may be shown by
   * a change of presentation alone (D179): the box at which the hidden
   * region starts and the two boxes around it.
   */
  readonly shownAgainCandidates: WeakSet<Element>;
  /**
   * The box of each field or editor text the scan sent as shown, and the
   * two around it (D185): what hides it with no change of the DOM, a hover
   * that ends or a transition that ends there, is read.
   */
  readonly hiddenAgainCandidates: WeakSet<Element>;
}

/** Why a scan's steps stop before they are done. */
type SemanticScanPause = 'turn' | 'restart';

/** One read of the page, from its first step; a restart begins another. */
interface SemanticScanAttempt {
  steps: Generator<SemanticScanPause, StagedSemanticSourceScan, void>;
  /** Units of work in the current slice; a slice always does one. */
  units: number;
  /** Panels the label walk of each slice reveals (see `reveal`). */
  revealPanels: readonly Element[] | undefined;
  /** Caches of one slice, emptied when the next begins. */
  readonly sliceCaches: Array<{ clear(): void }>;
  readonly nodesById: Map<number, Node>;
  /**
   * From the start of the policy's build to its last use: the records that
   * come meanwhile are kept, to check it against.
   */
  watchingPolicy: boolean;
  /** The policy of controlled content once built, while a later step asks it. */
  policy: SourceControlledContentPolicy | undefined;
  /** How far the run's records were checked against the policy. */
  policyCheckedTo: number;
  /**
   * Whether the walk began with no sheet that may mask text and nothing new
   * in the ledger (D217): the seal then asks only what changed since.
   */
  classificationsKept: boolean;
}

/**
 * A scan that runs, over its slices and restarts (D164). One at a time;
 * dispose or a newer generation stops it before it posts.
 */
interface SemanticScanRun {
  readonly generation: number;
  clock: SliceClock;
  attempt: SemanticScanAttempt;
  /** Mutation records that came while the policy was watched, to check it against. */
  records: MutationRecord[];
  recordsOverflow: boolean;
  restarts: number;
  /** The page was read again once for a root found above a changed node (D125). */
  rootRestarted: boolean;
  /** The work of the run's slices, without the turns between them. */
  busyMs: number;
  /** The page had a turn during the run: the batch is sealed before it goes. */
  yielded: boolean;
}

/**
 * What the panel holds once it has applied the last batch posted: the ids
 * of its records and proofs in the page's order, with their revisions
 * (D179). The next batch carries only what differs from it.
 */
interface PostedSemanticSourceState {
  readonly recordOrder: readonly number[];
  readonly recordRevisions: ReadonlyMap<number, number>;
  readonly proofOrder: readonly string[];
  readonly proofRevisions: ReadonlyMap<string, number>;
}

interface ValidatedDisclosure {
  readonly trigger: Element;
  readonly panel: Element;
  readonly expanded: boolean;
  readonly popupRole: SemanticDisclosurePopupRole;
}

/** What a trigger's disclosure read gave, kept for the next scan (D219). */
interface KeptDisclosureRead {
  readonly panel: Element | undefined;
  readonly disclosure: ValidatedDisclosure | undefined;
}

interface ValidatedStructuralMenu {
  readonly container: Element;
  /** The first trigger, which the proof names. */
  readonly trigger: Element;
  /** Every trigger: the first, and an arrow button beside it if there is one. */
  readonly triggers: readonly Element[];
  readonly panel: Element;
  readonly expanded: boolean;
  /**
   * The nodes of a panel offered cut (D219, the owner's D218): the first
   * 8,192 of its walk in the order the page draws them. Text past them is
   * sent last, as the page has it and never translated (D223). None for a
   * whole panel.
   */
  readonly cut?: ReadonlySet<Node>;
}

interface ValidatedTab {
  readonly trigger: Element;
  readonly panel: Element;
  readonly selected: boolean;
}

interface SelectStateSnapshot {
  readonly classification: ElementClassification;
  readonly optionElements: readonly HTMLOptionElement[];
  readonly optionLabels: readonly string[];
  readonly optionNodeIds: readonly number[];
  readonly multiple: boolean;
  readonly pickerOpen: boolean;
}

type SemanticSourceProofDraft =
  | Omit<Extract<SemanticSourceProof, { kind: 'select-state' }>, 'revision'>
  | Omit<Extract<SemanticSourceProof, { kind: 'select-presentation' }>, 'revision'>
  | Omit<Extract<SemanticSourceProof, { kind: 'tab-state' }>, 'revision'>
  | Omit<Extract<SemanticSourceProof, { kind: 'disclosure-state' }>, 'revision'>
  | Omit<Extract<SemanticSourceProof, { kind: 'structural-menu' }>, 'revision'>
  | Omit<Extract<SemanticSourceProof, { kind: 'choice-state' }>, 'revision'>
  | Omit<Extract<SemanticSourceProof, { kind: 'masked-length' }>, 'revision'>
  | Omit<Extract<SemanticSourceProof, { kind: 'control-state' }>, 'revision'>
  | Omit<Extract<SemanticSourceProof, { kind: 'aria-state' }>, 'revision'>
  | Omit<Extract<SemanticSourceProof, { kind: 'aria-relationship' }>, 'revision'>
  | Omit<Extract<SemanticSourceProof, { kind: 'popover-open' }>, 'revision'>;

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
const MAX_SEMANTIC_DISCLOSURE_SUBTREE_NODES = 1_024;
/**
 * A menu's panel is walked further (D179): a site menu of 400 links, or of
 * 200 links that each hold an icon and two spans, is over 1,024 nodes. Its
 * text costs only once now, since a batch carries what changed. A panel
 * past it is offered cut there (D219, the owner's D218).
 */
const MAX_SEMANTIC_MENU_PANEL_NODES = 8_192;
const SEMANTIC_CONTROL_POLL_INTERVAL_MS = 500;
/** How many units of the scan go by between two looks at the slice clock (D164). */
const SCAN_CLOCK_EVERY = 16;
const MAX_SEMANTIC_CONTROL_POLL_CANDIDATES = 1_024;
/** How many places a scan keeps where withheld fields are hidden from (D179). */
const MAX_SEMANTIC_SHOWN_AGAIN_STARTS = 256;
/** How far up a run of `visibility: hidden` is followed (D179). */
const MAX_SEMANTIC_SHOWN_AGAIN_DEPTH = 32;
const SEMANTIC_SELECT_ACTIVATION_EVENTS = Object.freeze([
  'pointerdown',
  'click',
  'keydown',
] as const);
// `beforetoggle` is heard for the order popovers open in: it comes while the
// page's own call is still running, before anything else can read the page.
const SEMANTIC_DOM_CHANGE_EVENTS = Object.freeze([
  'beforeinput', 'input', 'change', 'beforetoggle', 'toggle',
] as const);
/** The events of a person typing (D230). */
const TYPING_EVENTS: ReadonlySet<string> = new Set(['beforeinput', 'input']);
/** The events that change one field's value or choice (D228). */
const FIELD_VALUE_EVENTS: ReadonlySet<string> = new Set([
  'beforeinput', 'input', 'change',
]);

/**
 * The form field an event is about, from the start of its path (a field in
 * an open root too); none for an editor, a host whose root is closed, or
 * anything else, which is read as before.
 */
function sourceEventField(event: Event): Element | undefined {
  let target: EventTarget | null | undefined;
  try {
    target = event.composedPath?.()[0] ?? event.target;
  } catch {
    target = event.target;
  }
  if (!target || typeof target !== 'object') return undefined;
  if (sourceNodeType(target as Node) !== ELEMENT_NODE) return undefined;
  const tag = String(sourceLocalName(target as Element)).toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select'
    ? target as Element
    : undefined;
}
// A menu that fades out is still painted when the change that closes it is
// read: its opacity has only begun to fall, and `visibility` holds until the
// transition ends. Nothing in the DOM changes when it has finished, so the
// end of a transition or animation is read too (D132; the mirror kept such a
// menu open after the page had closed it).
const SEMANTIC_PRESENTATION_CHANGE_EVENTS = Object.freeze([
  'pointerover', 'pointerout', 'focusin', 'focusout',
  'transitionend', 'transitioncancel', 'animationend', 'animationcancel',
] as const);
const SEMANTIC_ROOT_MUTATION_OPTIONS = Object.freeze({
  subtree: true,
  childList: true,
  characterData: true,
  characterDataOldValue: true,
  attributes: true,
  attributeOldValue: true,
});
// A field or an editor can be shown or hidden with no change of the DOM,
// most often by a media query when the window is resized (Simul's own side
// panel narrows the tab as it opens). Hidden wins for both (D142, D145), so
// each has to be read again then: one scan, this long after the last
// resize of a burst. The mirror's reader answers a resize with two frames
// of its own (the resize, then its resize observer), which on a page of
// 20,000 elements are over 0.3 to 0.45 s after the event. The scan waits
// until the page has had its turn after them: any sooner and the two make
// one pause. Nothing but a resize starts or restarts the wait. Not a pointer
// event, and not the end of a transition or an animation either: a scan at
// each end doubled the script time of a page that animates, and ends that
// kept coming put the scan off for good.
const SEMANTIC_SHOWN_AGAIN_SETTLE_MS = 750;
/**
 * A scan read anew this many times (its policy of controlled content went
 * out of date, or a root turned up above what it would send) reads the page
 * in one task the next time, as before slices (D164).
 */
const MAX_SEMANTIC_SCAN_RESTARTS = 2;
/**
 * Mutation records kept for the policy check while a scan runs. Past them
 * the policy counts as out of date.
 */
const MAX_SEMANTIC_SCAN_RECORDS = 4_096;
/** The clock of a session without one: a scan is one task (D164). */
const ONE_TASK_SLICE_CLOCK: SliceClock = Object.freeze({
  budgetMs: Number.POSITIVE_INFINITY,
  yields: 0,
  expired: () => false,
  next: () => Promise.resolve(),
});
const SEMANTIC_CONTROL_ROLES = new Set([
  'button', 'checkbox', 'combobox', 'link', 'menuitem', 'menuitemcheckbox',
  'menuitemradio', 'option', 'radio', 'switch', 'tab', 'treeitem',
]);
const SEMANTIC_CONTROL_TAGS = new Set([
  'a', 'button', 'input', 'option', 'optgroup', 'select', 'summary',
]);
const SEMANTIC_DISABLEABLE_TAGS = new Set([
  'button', 'fieldset', 'input', 'optgroup', 'option', 'select', 'textarea',
]);
const SEMANTIC_ARIA_CHECKED_ROLES = new Set([
  'checkbox', 'menuitemcheckbox', 'menuitemradio', 'radio', 'switch',
]);
const SEMANTIC_ARIA_MIXED_ROLES = new Set([
  'checkbox', 'menuitemcheckbox',
]);
const SEMANTIC_ARIA_SELECTED_ROLES = new Set([
  'option', 'treeitem',
]);
const SEMANTIC_ARIA_PRESSED_ROLES = new Set(['button']);
const SEMANTIC_ARIA_CURRENT_TAGS = new Set([
  'a', 'button', 'li', 'option', 'summary',
]);
const SEMANTIC_ARIA_CURRENT_ROLES = new Set([
  'button', 'gridcell', 'link', 'listitem', 'menuitem', 'menuitemradio',
  'option', 'row', 'tab', 'treeitem',
]);
/** Read-only indicators: their range value is page state (controlSemantics). */
const SEMANTIC_ARIA_RANGE_INDICATOR_ROLES = new Set([
  'meter', 'progressbar', 'scrollbar',
]);
/** User-editable range widgets: their value is user input (formValues). */
const SEMANTIC_ARIA_RANGE_INPUT_ROLES = new Set([
  'slider', 'spinbutton',
]);
/** Accessible-name/description relationships carried as native bridge IDs. */
const SEMANTIC_ARIA_RELATIONS: readonly SemanticAriaRelation[] = [
  'labelledby', 'describedby',
];
const SEMANTIC_ACTIVATION_ROLES = new Set([
  'button', 'combobox', 'menuitem', 'menuitemcheckbox', 'menuitemradio',
  'tab', 'treeitem',
]);
const SEMANTIC_POPUP_ROLES = new Set([
  'dialog', 'grid', 'listbox', 'menu', 'tree',
]);

/**
 * Reads only policy-admitted source evidence. One full-state batch is allowed
 * in flight; mutations coalesce behind its exact applied acknowledgement.
 */
export class SemanticSourceSession {
  readonly #portIdentity: SemanticSourcePortIdentity;
  readonly #classifier: StickySourceSecretClassifier;
  /** A start waits for the injection-time credential scan (D163). */
  #startPending = false;
  /**
   * Set only while one slice of a scan runs; see SourceSecretAncestorMemo.
   * Each slice opens its own and closes it before the page has a turn
   * (D164), with the label walk, the root walk and the nodes named below.
   */
  #scanSecretAncestors: SourceSecretAncestorMemo | undefined;
  /** The label walk of the slice of a scan that is running, and of no other. */
  #scanLabelWalk: SourceSelectLabelWalk | undefined;
  #scanRootWalk: { end(): void } | undefined;
  /** The nodes the running slice named by their bridge id (`#nodeId`). */
  #scanNodes: Map<number, Node> | undefined;
  /** The scan that is running, over its slices (D164); none runs beside it. */
  #scanRun: SemanticScanRun | undefined;
  /** Moves on with each scan begun and with dispose: an older scan stops. */
  #scanGeneration = 0;
  /** The first scan after start runs at once; later ones wait their share. */
  #scannedOnce = false;
  #shareTimer: unknown;
  /** When the share timer is due, on the ledger's clock. */
  #shareTimerDue = Number.POSITIVE_INFINITY;
  /**
   * When the first key not yet read was typed, on the ledger's clock: a
   * scan typing asks for waits at most a little for its share (D230).
   */
  #typedSince: number | undefined;
  /** A person's input asked for the next scan: it skips the share (D165). */
  #userInputPending = false;
  readonly #revisions = new Map<number, RevisionState>();
  readonly #proofRevisions = new Map<string, RevisionState>();
  readonly #structuralMenus: WeakMap<Element, {
    readonly trigger: Element;
    readonly panel: Element;
  }>;
  #documentIdentity: ReplicaSourceDocumentIdentity | undefined;
  #scope: ReplicaReadScope | undefined;
  #policyFingerprint: string | undefined;
  #observer: (Pick<MutationObserver, 'observe' | 'disconnect'> & {
    readonly takeRecords?: () => MutationRecord[];
  }) | undefined;
  #observedSemanticRoots = new WeakSet<Document | ShadowRoot>();
  readonly #semanticEventRoots = new Set<Document | ShadowRoot>();
  readonly #stopListeningForShadowRoots: () => void;
  /**
   * The last policy of controlled content a scan built, to build the next
   * on while no change since moved its walk's index (D225, on D221): the
   * walk of the whole document was most of a policy, and every scan made
   * one. `#policyIndexMoves` counts the changes that may have moved an
   * index (a record that writes an id or `aria-controls`, a root met or
   * watched anew, records the observer dropped), `#policyIndexAdded` the
   * nodes the records put in; each policy is marked with both as they
   * were when its walk began.
   */
  #lastPolicy: SourceControlledContentPolicy | undefined;
  #policyIndexMoves = 0;
  #policyIndexAdded = 0;
  #policyBuilding = false;
  readonly #policyIndexMarks = new WeakMap<
    SourceControlledContentPolicy,
    { readonly moves: number; readonly added: number }
  >();
  #sequence = 0;
  /** What the start asked for: a panel of version 2 gets whole states (D179). */
  #protocolVersion: SemanticSourceProtocolVersion = SEMANTIC_SOURCE_PROTOCOL_VERSION;
  /** The state the last posted batch left in the panel (D179). */
  #posted: PostedSemanticSourceState | undefined;
  #inFlightSequence: number | undefined;
  #dirty = false;
  #scheduled = false;
  #lastEmittedScanSignature: string | undefined;
  #controlPollTimer: unknown;
  #selectActivationTimer: unknown;
  #controlPollCandidates: Element[] = [];
  #controlPollFingerprints = new WeakMap<Element, string>();
  #controlPollCursor = 0;
  #presentationChangeCandidates = new WeakSet<Element>();
  /** See `StagedSemanticSourceScan.shownAgainCandidates` (D179). */
  #shownAgainCandidates = new WeakSet<Element>();
  /** See `StagedSemanticSourceScan.hiddenAgainCandidates` (D185). */
  #hiddenAgainCandidates = new WeakSet<Element>();
  readonly #stopListeningForStyleSheets: () => void;
  /**
   * Whether the last scan asked if the tab shows a field or the text of an
   * editor (the page holds one that the profile reads). Only then can a
   * change of presentation alone change what is sent.
   */
  #scanAskedWhatIsShown = false;
  #shownAgainTimer: unknown;
  /**
   * The order in which the page opened the popovers it shows, from their
   * `toggle` events: the later one is drawn over the earlier, and nothing in
   * the DOM says which that is (D132).
   */
  #popoverOpenOrder = new WeakMap<Element, number>();
  #popoverOpenCount = 0;
  #disposed = false;
  /** What the page changed since the last scan began (D217). */
  #journal: SemanticChangeJournal = freshSemanticChangeJournal(true);
  /**
   * What a scan took from the journal, kept until its batch is posted or
   * found unchanged: a scan that ends otherwise gives it to the next (D217).
   */
  #uncommittedJournal: SemanticChangeJournal | undefined;
  /**
   * What each element was classified as when it was last read (D217). An
   * element no change is in or under keeps it while no sheet of the page
   * may mask text and the ledger of secrets learned nothing new.
   */
  #classifications = new WeakMap<Element, ElementClassification>();
  /** The ledger's revision when the last whole walk ended (D217). */
  #classifiedAtRevision: number | undefined;
  /** The shadow roots the last whole walk met (D217). */
  #walkedShadowRoots: readonly ShadowRoot[] = [];
  #walkedShadowRootSet = new WeakSet<ShadowRoot>();
  /** What each container's menu read gave in the last posted scan (D217). */
  #structuralMenuReads = new WeakMap<Element, KeptStructuralMenuRead>();
  /** What each trigger's disclosure read gave when last read (D219). */
  #disclosureReads = new WeakMap<Element, KeptDisclosureRead>();
  /** Whether each tab panel's walk passed when last read (D219). */
  #tabPanelReads = new WeakMap<Element, boolean>();
  /** The label each option or group gave when last read (D219). */
  #optionLabels = new WeakMap<Element, { readonly label: string | undefined }>();
  /** The collapsed menu panels whose dropdowns the last scan's labels revealed (D219). */
  #revealedPanels: readonly Element[] = [];

  constructor(private readonly environment: SemanticSourceSessionEnvironment) {
    const identity = readSemanticSourcePortIdentity(
      environment.port.name,
      environment.bridge,
    );
    if (!identity) throw new Error('Invalid semantic source Port.');
    this.#portIdentity = identity;
    this.#classifier = environment.secretClassifier ??
      sourceDocumentSecretClassifier(environment.document);
    this.#structuralMenus = environment.structuralMenus ?? new WeakMap();
    this.#stopListeningForShadowRoots = listenForSourceShadowRoots(
      environment.document,
      (_root, late) => {
        // A root met is one the policy's walk may not have indexed (D225).
        this.#policyIndexMoves += 1;
        // A root attached to a host that was read before fires nothing. When
        // another reader of the page finds it (the base channel's rotation,
        // a person's input), what was sent as public under that host may now
        // be masked: read the page again and send what it says (A1).
        if (late) this.refresh();
      },
    );
    // A rule put into a sheet shows or hides a field with no change of the
    // DOM: the page reader's style poll tells of it (D179).
    this.#stopListeningForStyleSheets = listenForStyleSheetChanges(
      environment.document,
      () => {
        // A rule put in may mask text or show a menu anywhere (D217).
        this.#journal.all = true;
        this.#journal.paint = true;
        this.#scanSoonForWhatIsShown();
      },
    );
    environment.port.onMessage.addListener(this.#onMessage);
    environment.port.onDisconnect.addListener(this.#onDisconnect);
  }

  dispose(disconnect = false): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.environment.port.onMessage.removeListener(this.#onMessage);
    this.environment.port.onDisconnect.removeListener(this.#onDisconnect);
    this.#stopListeningForShadowRoots();
    this.#observer?.disconnect();
    this.#observer = undefined;
    this.#cancelControlPoll();
    this.#cancelSelectActivationRefresh();
    this.#cancelShownAgainScan();
    this.#cancelShareTimer();
    // A scan that runs stops at its next step and posts nothing (D164).
    // The work it did goes to the share all the same: a page that keeps
    // ending its sessions mid-scan still pays for what they read.
    const cancelled = this.#scanRun;
    this.#scanGeneration += 1;
    this.#scanRun = undefined;
    if (cancelled && cancelled.busyMs > 0) {
      this.environment.passShare?.note(cancelled.busyMs, this);
    } else {
      this.environment.passShare?.release(this);
    }
    this.#closeScanSlice();
    safelyRead(() => this.environment.window.removeEventListener?.(
      'resize',
      this.#onWindowResize,
    ));
    this.#scanAskedWhatIsShown = false;
    this.#controlPollCandidates = [];
    this.#controlPollFingerprints = new WeakMap<Element, string>();
    this.#controlPollCursor = 0;
    this.#presentationChangeCandidates = new WeakSet<Element>();
    this.#shownAgainCandidates = new WeakSet<Element>();
    this.#hiddenAgainCandidates = new WeakSet<Element>();
    this.#stopListeningForStyleSheets();
    this.#popoverOpenOrder = new WeakMap<Element, number>();
    for (const root of this.#semanticEventRoots) {
      this.#stopListeningToRoot(root);
    }
    this.#semanticEventRoots.clear();
    this.#documentIdentity = undefined;
    this.#scope = undefined;
    this.#policyFingerprint = undefined;
    this.#revisions.clear();
    this.#proofRevisions.clear();
    this.#lastEmittedScanSignature = undefined;
    this.#posted = undefined;
    try {
      this.environment.onDispose?.();
    } catch {
      // The Port remains disposed even if its owner cleanup fails.
    }
    if (disconnect) {
      try {
        this.environment.port.disconnect();
      } catch {
        // The document may already have destroyed the Port.
      }
    }
  }

  /** Test and bridge hook for state changes outside observable DOM mutation. */
  /** See `readCrossOriginStyleSheet` (D191). */
  #crossOriginSheetReader: SourceCrossOriginSheetReader | undefined | null = null;

  /** What the page read of its stylesheet links, for a panel of version 3 (D191). */
  #readLinkedSheets(): PageLinkedSheets | undefined {
    if (this.#protocolVersion !== SEMANTIC_SOURCE_PROTOCOL_VERSION) return undefined;
    try {
      if (this.#crossOriginSheetReader === null) {
        this.#crossOriginSheetReader = this.environment.readCrossOriginStyleSheet ??
          readCrossOriginSheetFromPageCache(this.environment.window);
      }
      return readPageLinkedSheets(
        this.environment.document,
        this.#crossOriginSheetReader,
        () => {
          if (!this.#disposed) this.refresh();
        },
      );
    } catch {
      return undefined;
    }
  }

  refresh(): void {
    // Heard as an event or asked from outside: anything may have changed,
    // with no record to say where (D217).
    this.#journal.all = true;
    this.#journal.paint = true;
    this.#requestScan();
  }

  #requestScan(): void {
    if (!this.#documentIdentity || this.#disposed) return;
    this.#dirty = true;
    this.#scheduleScan();
  }

  /**
   * Notes where `records` changed the page, for the scan that follows
   * (D217): see `SemanticChangeJournal`.
   */
  #noteChangeRecords(records: readonly MutationRecord[]): void {
    const journal = this.#journal;
    if (journal.all) return;
    let names: SourceStyleNames | undefined | null = null;
    const styleNames = (): SourceStyleNames | undefined => {
      if (names === null) {
        names = safelyRead(() => this.environment.styleNames?.()) ?? undefined;
      }
      return names;
    };
    for (const record of records) {
      const type = safelyRead(() => record.type);
      const target = safelyRead(() => record.target);
      if (!target) {
        journal.all = true;
        break;
      }
      // A sheet put in, taken out or rewritten may mask text anywhere.
      if (holdsSourceStyleSheet(target) || (
        type === 'childList' && safelyRead(() =>
          [...record.addedNodes, ...record.removedNodes].some(holdsSourceStyleSheet)) !== false
      )) {
        journal.all = true;
        break;
      }
      if (type === 'attributes') {
        journal.roots.add(outermostSourceHost(target));
        if (
          !journal.paint &&
          safelyRead(() => sourceVisibilityMutationMaySkip(record, styleNames)) !== true
        ) journal.paint = true;
      } else if (type === 'characterData') {
        const parent = safelyRead(() => target.parentNode);
        if (parent) journal.touched.add(outermostSourceHost(parent));
        if (
          !journal.paint &&
          safelyRead(() => sourceTextChangeMayRestyle(styleNames(), [record])) !== false
        ) journal.paint = true;
      } else {
        // A node put in or taken out moves what any rule of the tree may
        // match: every menu is read again, and what came in is classified.
        journal.paint = true;
        const added = safelyRead(() => Array.from(record.addedNodes));
        if (!added) {
          journal.all = true;
          break;
        }
        // What left is a root too: the seal asks it again (`#sealScan`).
        const removed = safelyRead(() => Array.from(record.removedNodes)) ?? [];
        for (const node of [...added, ...removed]) {
          if (sourceNodeType(node) === ELEMENT_NODE) {
            journal.roots.add(outermostSourceHost(node));
          }
        }
        journal.touched.add(outermostSourceHost(target));
      }
      if (journal.roots.size + journal.touched.size > MAX_SEMANTIC_CHANGE_ROOTS) {
        journal.all = true;
        break;
      }
    }
    if (journal.all) {
      journal.paint = true;
      journal.roots.clear();
      journal.touched.clear();
    }
  }

  /**
   * The journal a scan's walk reads, with what an earlier scan took and did
   * not post (D217); the session's own starts afresh for what comes next.
   */
  #takeJournal(): SemanticChangeJournal {
    const taken = this.#journal;
    const earlier = this.#uncommittedJournal;
    this.#journal = freshSemanticChangeJournal(false);
    if (earlier && !taken.all) {
      if (earlier.all) {
        taken.all = true;
        taken.roots.clear();
        taken.touched.clear();
      } else {
        for (const root of earlier.roots) taken.roots.add(root);
        for (const node of earlier.touched) taken.touched.add(node);
      }
      taken.paint ||= earlier.paint;
    }
    if (taken.all) taken.paint = true;
    this.#uncommittedJournal = taken;
    return taken;
  }

  /**
   * Whether an element classified before may keep it (D217): no sheet of
   * the page may mask text, and the ledger learned no secret since. A
   * sheet of another origin the page has not read yet counts as one that
   * may; its read asks for a scan.
   */
  #classificationsMayBeKept(): boolean {
    if (this.#classifiedAtRevision !== this.#classifier.revision) return false;
    if (this.#crossOriginSheetReader === null) {
      this.#crossOriginSheetReader = safelyRead(() =>
        this.environment.readCrossOriginStyleSheet ??
          readCrossOriginSheetFromPageCache(this.environment.window));
    }
    return safelyRead(() => !sourceSheetsMayClassify(
      this.environment.document,
      this.#walkedShadowRoots,
      this.#crossOriginSheetReader ?? undefined,
      () => {
        if (!this.#disposed) this.refresh();
      },
    )) === true;
  }

  /** What `element` was classified as, if it may keep it (D217). */
  #keptClassification(element: Element): ElementClassification | undefined {
    const kept = this.#classifications.get(element);
    if (!kept) return undefined;
    // An editor the page made without the attribute is marked when the
    // page edits it, with no record (D192): it is classified again then.
    if (
      !kept.facts.contentEditable &&
      safelyRead(() => sourceElementIsEditorWithoutAttribute(element)) !== false
    ) return undefined;
    return kept;
  }

  readonly #onMessage = (input: unknown): void => {
    if (this.#disposed) return;
    const message = readSemanticSourceControllerMessage(
      input,
      this.#portIdentity,
      this.#documentIdentity,
      this.#policyFingerprint,
    );
    if (!message) {
      this.dispose(true);
      return;
    }
    if (message.kind === 'simul:semantic-source-v2:start') {
      if (this.#documentIdentity || this.#startPending) {
        this.dispose(true);
        return;
      }
      this.#protocolVersion = message.protocolVersion;
      const secretScan = this.environment.secretScan;
      if (secretScan && !secretScan.done) {
        void this.#startAfterSecretScan(
          secretScan,
          message.document,
          message.scope,
          message.policyFingerprint,
        );
        return;
      }
      this.#start(
        message.document,
        message.scope,
        message.policyFingerprint,
      );
      return;
    }
    if (
      !this.#documentIdentity ||
      this.#inFlightSequence === undefined ||
      message.sequence !== this.#inFlightSequence ||
      message.protocolVersion !== this.#protocolVersion
    ) {
      this.dispose(true);
      return;
    }
    this.#inFlightSequence = undefined;
    if (this.#dirty) this.#scheduleScan();
  };

  readonly #onDisconnect = (): void => {
    acknowledgePortDisconnect();
    this.dispose(false);
  };
  readonly #onDomChange = (event: Event): void => {
    rememberSourceEventSecret(
      event,
      this.environment.window,
      this.#classifier,
    );
    if (event.type === 'toggle' || event.type === 'beforetoggle') {
      this.#notePopoverToggle(event);
    }
    // What a person typed or chose is read without waiting for the share
    // of time (D165): the value is what they look at in the mirror.
    // Typing waits a little for the share, so a long run of keys on a
    // large page is read every so often and not at each key (D230); a
    // choice, a toggle and the first key after a pause are read at once.
    if (TYPING_EVENTS.has(event.type)) {
      this.#typedSince ??= safelyRead(() => this.environment.passShare?.clock());
      if (this.#typedSince === undefined) this.#userInputPending = true;
    } else {
      this.#userInputPending = true;
    }
    // Typing into a field, or choosing in one, changes that field (D228):
    // only it is read again, and the menus and classifications of the rest
    // are kept unless a rule of the page reads a field's value. What the
    // page's script does in answer comes as mutations, or in a field the
    // poll reads.
    const field = FIELD_VALUE_EVENTS.has(event.type) ? sourceEventField(event) : undefined;
    if (field) {
      this.#noteFieldValueChange(field);
      this.#requestScan();
      return;
    }
    this.refresh();
  };

  /**
   * Notes a change of `field`'s value, checkedness or choice for the next
   * scan (D228), as an attribute of it would be noted: the field is read
   * again, and what any rule paints is taken to have changed only where a
   * rule reads such a state (`sourceFieldValueChangeMayRestyle`).
   */
  #noteFieldValueChange(field: Element): void {
    const journal = this.#journal;
    if (journal.all) return;
    journal.roots.add(outermostSourceHost(field));
    if (
      !journal.paint &&
      safelyRead(() => sourceFieldValueChangeMayRestyle(
        field,
        this.environment.styleNames?.() ?? undefined,
      )) !== false
    ) journal.paint = true;
    if (journal.roots.size + journal.touched.size > MAX_SEMANTIC_CHANGE_ROOTS) {
      journal.all = true;
      journal.paint = true;
      journal.roots.clear();
      journal.touched.clear();
    }
  }
  readonly #onPresentationChange = (event: Event): void => {
    if (
      !(this.#scope?.disclosureContent &&
        this.#presentationEventTouches(event, this.#presentationChangeCandidates)) &&
      // The end of a transition or an animation, or a hover, around a field
      // or an editor the last scan withheld as hidden may show it (D179).
      // Only there: a scan at every end doubled the script time of a page
      // that animates (D145). The scan keeps to the share of time (D164).
      !this.#presentationEventTouches(event, this.#shownAgainCandidates) &&
      // A field or an editor sent as shown that the end of a transition on
      // its box, or a hover or focus that leaves the box, may hide (D185).
      !this.#presentationEventMayHide(event)
    ) return;
    this.refresh();
  };
  readonly #onWindowResize = (): void => this.#scanSoonForWhatIsShown();
  readonly #onSelectActivation = (event: Event): void => {
    if (!this.#scope?.formValues) return;
    let path: readonly EventTarget[] = [];
    try {
      path = event.composedPath();
    } catch {
      // Use the retargeted event target when a synthetic path is unreadable.
    }
    const retargeted = safelyRead(() => event.target);
    const candidates = path.length > 0
      ? path
      : retargeted ? [retargeted] : [];
    for (const candidate of candidates) {
      if (!isElementNode(candidate)) continue;
      const select = sourceLocalName(candidate).toLowerCase() === 'select'
        ? candidate
        : safelyRead(() => candidate.closest('select'));
      if (select?.ownerDocument !== this.environment.document) continue;
      this.#userInputPending = true;
      this.refresh();
      this.#scheduleSelectActivationRefresh();
      return;
    }
  };

  /**
   * Nothing is read before the injection-time credential scan has met every
   * node (D163). Meanwhile the session has no document: a change asks for
   * no scan, and a second start ends the session as it would after one.
   */
  async #startAfterSecretScan(
    secretScan: SourceDocumentSecretScan,
    documentIdentity: ReplicaSourceDocumentIdentity,
    scope: ReplicaReadScope,
    policyFingerprint: string,
  ): Promise<void> {
    this.#startPending = true;
    await secretScan.finished;
    this.#startPending = false;
    if (this.#disposed) return;
    this.#start(documentIdentity, scope, policyFingerprint);
  }

  #start(
    documentIdentity: ReplicaSourceDocumentIdentity,
    scope: ReplicaReadScope,
    policyFingerprint: string,
  ): void {
    this.#documentIdentity = documentIdentity;
    this.#scope = scope;
    this.#policyFingerprint = policyFingerprint;
    try {
      const createObserver = this.environment.createMutationObserver ??
        ((callback: MutationCallback) => new MutationObserver(callback));
      this.#observer = createObserver((records) => this.#onRecords(records));
      this.#observeSemanticRoot(this.environment.document);
      safelyRead(() => this.environment.window.addEventListener?.(
        'resize',
        this.#onWindowResize,
      ));
      this.#dirty = true;
      this.#flush();
      this.#scheduleControlPoll();
    } catch {
      this.dispose(true);
    }
  }

  /** What the observer delivers, or the scan takes from it (D225). */
  #onRecords(records: readonly MutationRecord[]): void {
    rememberSourceMutationSecrets(
      records,
      this.environment.window,
      this.#classifier,
    );
    // A scan that runs goes on; what changed meanwhile decides whether
    // its policy is still good, and the batch is sealed (D164).
    this.#noteScanRecords(records);
    this.#noteChangeRecords(records);
    this.#notePolicyIndexChange(records);
    if (!records.some(sourceMutationMayChangeCurrentValue)) return;
    this.#requestScan();
  }

  #notePopoverToggle(event: Event): void {
    const target = safelyRead(() => event.composedPath()[0] ?? event.target);
    if (!isElementNode(target)) return;
    if (safelyRead(() => target.hasAttribute('popover')) !== true) return;
    // The state the event announces; a synthetic event without one is read
    // from the element.
    const announced = safelyRead(() => (event as Partial<ToggleEvent>).newState);
    const open = announced === 'open' || (announced !== 'closed' &&
      safelyRead(() => target.matches(':popover-open')) === true);
    if (!open) {
      this.#popoverOpenOrder.delete(target);
    } else if (!this.#popoverOpenOrder.has(target)) {
      this.#popoverOpenCount += 1;
      this.#popoverOpenOrder.set(target, this.#popoverOpenCount);
    }
  }

  #scheduleScan(): void {
    // A change during a scan's slices does not start a second one: the
    // running scan ends first, and the next follows its ACK (D164).
    if (
      this.#scheduled || this.#inFlightSequence !== undefined ||
      this.#disposed || this.#scanRun
    ) {
      return;
    }
    this.#scheduled = true;
    const schedule = this.environment.schedule ?? queueMicrotask;
    schedule(() => {
      this.#scheduled = false;
      this.#flush();
    });
  }

  #observeSemanticRoot(root: Document | ShadowRoot): void {
    if (!this.#observer || this.#observedSemanticRoots.has(root)) return;
    this.#observer.observe(root, SEMANTIC_ROOT_MUTATION_OPTIONS);
    this.#observedSemanticRoots.add(root);
    // Records from it came to no policy's walk before (D225).
    this.#policyIndexMoves += 1;
    this.#semanticEventRoots.add(root);
    for (const type of SEMANTIC_DOM_CHANGE_EVENTS) {
      sourceCall(root, 'addEventListener', type, this.#onDomChange, true);
    }
    for (const type of SEMANTIC_SELECT_ACTIVATION_EVENTS) {
      sourceCall(root, 'addEventListener', type, this.#onSelectActivation, true);
    }
    for (const type of SEMANTIC_PRESENTATION_CHANGE_EVENTS) {
      sourceCall(root, 'addEventListener', type, this.#onPresentationChange, true);
    }
    // A root that assigns its slots by script moves what its host holds
    // into an editor, or out of one, without a mutation.
    if ((root as Partial<ShadowRoot>).slotAssignment === 'manual') {
      sourceCall(root, 'addEventListener', 'slotchange', this.#onDomChange, true);
    }
  }

  #stopListeningToRoot(root: Document | ShadowRoot): void {
    for (const type of SEMANTIC_DOM_CHANGE_EVENTS) {
      sourceCall(root, 'removeEventListener', type, this.#onDomChange, true);
    }
    for (const type of SEMANTIC_SELECT_ACTIVATION_EVENTS) {
      sourceCall(root, 'removeEventListener', type, this.#onSelectActivation, true);
    }
    for (const type of SEMANTIC_PRESENTATION_CHANGE_EVENTS) {
      sourceCall(root, 'removeEventListener', type, this.#onPresentationChange, true);
    }
    sourceCall(root, 'removeEventListener', 'slotchange', this.#onDomChange, true);
  }

  /**
   * Forgets the roots whose host left the page: `#semanticEventRoots` is a
   * strong set, and one entry per root ever met kept every detached tree,
   * and the listeners on it, for the session's lifetime (A3). A host put
   * back is met by the next scan and watched again.
   */
  #pruneSemanticRoots(): void {
    let detached = false;
    for (const root of this.#semanticEventRoots) {
      if (isSourceShadowRoot(root) && !root.host.isConnected) {
        detached = true;
        break;
      }
    }
    if (!detached) return;
    const kept: Array<Document | ShadowRoot> = [];
    for (const root of this.#semanticEventRoots) {
      if (!isSourceShadowRoot(root) || root.host.isConnected) {
        kept.push(root);
        continue;
      }
      this.#stopListeningToRoot(root);
      this.#semanticEventRoots.delete(root);
    }
    // The observer has no way to stop watching one root: it lets go of all
    // of them and takes the ones still in the page again.
    if (!this.#observer) return;
    // What the observer held is dropped with it (D225).
    this.#policyIndexMoves += 1;
    this.#observer.disconnect();
    this.#observedSemanticRoots = new WeakSet();
    for (const root of kept) {
      this.#observer.observe(root, SEMANTIC_ROOT_MUTATION_OPTIONS);
      this.#observedSemanticRoots.add(root);
    }
  }

  /**
   * A credential change the observer has queued but not delivered is
   * remembered before the page is read: a scan scheduled during an event
   * handler can run before the observer's own microtask, which is where a
   * same-task password-to-text (or dots-to-none) change is made sticky
   * (A2). The added subtrees are walked fresh: this read comes first.
   *
   * What this can and cannot see: an inline style written through the page's
   * own CSSOM (`element.style.setProperty(...)`) changes the `style`
   * attribute, and where that is reported as a mutation record its old value
   * is what carries a removed `-webkit-text-security`; the record is drained
   * here like any other. A rule of a stylesheet rewritten through the CSSOM
   * reports nothing at all, so this drain cannot see that transition. The
   * style-derived re-read of the page walks the new state and marks what is
   * masked now, not what was masked; the field stays known only if an earlier
   * read saw it masked (the sticky ledger).
   */
  #rememberPendingMutationSecrets(): void {
    const records = safelyRead(
      () => this.#observer?.takeRecords?.() ?? [],
    ) ?? [];
    if (records.length === 0) return;
    rememberSourceMutationSecrets(
      records,
      this.environment.window,
      this.#classifier,
      { freshRoots: true },
    );
    this.#noteChangeRecords(records);
    this.#notePolicyIndexChange(records);
    // Taken records never reach the observer's callback, nor its refresh.
    // Before a scan begins the scan reads what they changed; once it runs,
    // part of the page was read before them, so another scan follows (D164):
    // unless every record is a write of the value the node had, which the
    // callback's refresh leaves out as well.
    if (!this.#scanRun) return;
    this.#noteScanRecords(records);
    if (records.some(sourceMutationMayChangeCurrentValue)) this.#dirty = true;
  }

  #noteScanRecords(records: readonly MutationRecord[]): void {
    const run = this.#scanRun;
    if (!run || records.length === 0) return;
    if (!run.attempt.watchingPolicy || run.recordsOverflow) return;
    if (run.records.length + records.length > MAX_SEMANTIC_SCAN_RECORDS) {
      run.recordsOverflow = true;
      run.records = [];
      return;
    }
    appendAll(run.records, records);
  }

  #scheduleControlPoll(): void {
    if (
      this.#disposed ||
      this.#controlPollCandidates.length === 0 ||
      this.#controlPollTimer !== undefined
    ) return;
    const setTimer = this.environment.setTimer ?? ((callback, delayMs) =>
      setTimeout(callback, delayMs));
    this.#controlPollTimer = setTimer(() => {
      this.#controlPollTimer = undefined;
      this.#pollSilentControlState();
      this.#scheduleControlPoll();
    }, SEMANTIC_CONTROL_POLL_INTERVAL_MS);
  }

  #cancelControlPoll(): void {
    if (this.#controlPollTimer === undefined) return;
    (this.environment.clearTimer ?? ((timer) => clearTimeout(
      timer as ReturnType<typeof setTimeout>,
    )))(this.#controlPollTimer);
    this.#controlPollTimer = undefined;
  }

  /**
   * One scan, a while after the last resize of a burst, and only where the
   * scan before asked whether the tab shows a field or an editor: on any
   * other page a change of presentation alone changes nothing that is sent.
   */
  #scanSoonForWhatIsShown(): void {
    if (
      this.#disposed || !this.#documentIdentity || !this.#scanAskedWhatIsShown
    ) return;
    this.#cancelShownAgainScan();
    const setTimer = this.environment.setTimer ?? ((callback, delayMs) =>
      setTimeout(callback, delayMs));
    this.#shownAgainTimer = setTimer(() => {
      this.#shownAgainTimer = undefined;
      this.refresh();
    }, SEMANTIC_SHOWN_AGAIN_SETTLE_MS);
  }

  #cancelShownAgainScan(): void {
    if (this.#shownAgainTimer === undefined) return;
    (this.environment.clearTimer ?? ((timer) => clearTimeout(
      timer as ReturnType<typeof setTimeout>,
    )))(this.#shownAgainTimer);
    this.#shownAgainTimer = undefined;
  }

  #scheduleSelectActivationRefresh(): void {
    if (this.#disposed || this.#selectActivationTimer !== undefined) return;
    const setTimer = this.environment.setTimer ?? ((callback, delayMs) =>
      setTimeout(callback, delayMs));
    this.#selectActivationTimer = setTimer(() => {
      this.#selectActivationTimer = undefined;
      // Native picker state can change in the browser's default action, after
      // the activation listener and its immediate scan have already run.
      this.refresh();
    }, 0);
  }

  #cancelSelectActivationRefresh(): void {
    if (this.#selectActivationTimer === undefined) return;
    (this.environment.clearTimer ?? ((timer) => clearTimeout(
      timer as ReturnType<typeof setTimeout>,
    )))(this.#selectActivationTimer);
    this.#selectActivationTimer = undefined;
  }

  #pollSilentControlState(): void {
    if (this.#disposed || !this.#documentIdentity) return;
    const retained = this.#controlPollCandidates.filter((element) =>
      element.isConnected && element.ownerDocument === this.environment.document);
    if (retained.length !== this.#controlPollCandidates.length) {
      this.#controlPollCandidates = retained;
      this.#controlPollCursor = retained.length === 0
        ? 0
        : this.#controlPollCursor % retained.length;
    }
    if (retained.length === 0) return;
    const count = Math.min(
      retained.length,
      MAX_SEMANTIC_CONTROL_POLL_CANDIDATES,
    );
    let changed = false;
    for (let offset = 0; offset < count; offset += 1) {
      const index = (this.#controlPollCursor + offset) % retained.length;
      const element = retained[index];
      if (!element) continue;
      const fingerprint = this.#controlPollFingerprint(element);
      if (fingerprint === undefined) continue;
      if (this.#controlPollFingerprints.get(element) !== fingerprint) {
        this.#controlPollFingerprints.set(element, fingerprint);
        // A field whose state changed with no event: read as one a
        // person typed into or chose in (D228).
        this.#noteFieldValueChange(element);
        changed = true;
      }
    }
    this.#controlPollCursor = (this.#controlPollCursor + count) % retained.length;
    if (changed) this.#requestScan();
  }

  /**
   * The fields and dropdowns a finished scan found, with what each said
   * (D164: worked out in the scan's slices, installed with its batch).
   * None when the scan was not complete or the profile reads no field.
   */
  #installControlPollCandidates(
    candidates: readonly Element[] | undefined,
    fingerprints: WeakMap<Element, string>,
  ): void {
    if (!candidates) {
      this.#cancelControlPoll();
      this.#controlPollCandidates = [];
      this.#controlPollFingerprints = new WeakMap<Element, string>();
      this.#controlPollCursor = 0;
      return;
    }
    this.#controlPollCandidates = [...candidates];
    this.#controlPollFingerprints = fingerprints;
    this.#controlPollCursor = candidates.length === 0
      ? 0
      : this.#controlPollCursor % candidates.length;
    if (candidates.length === 0) this.#cancelControlPoll();
    else this.#scheduleControlPoll();
  }

  /**
   * Whether `event` may hide a field or editor text the last scan sent
   * (D185): the end of a transition or an animation on one of the boxes
   * around it, not on what they hold (a button's hover transition inside a
   * form row would scan at every end), or a pointer or the focus leaving
   * such a box for something outside it (`.row:hover .field`,
   * `:focus-within`), once a leave, not at each element crossed inside.
   */
  #presentationEventMayHide(event: Event): boolean {
    const target = safelyRead(() => event.target);
    if (!isElementNode(target)) return false;
    if (event.type !== 'pointerout' && event.type !== 'focusout') {
      return event.type !== 'pointerover' && event.type !== 'focusin' &&
        this.#hiddenAgainCandidates.has(target);
    }
    const related = safelyRead(() => (event as Event & {
      readonly relatedTarget?: EventTarget | null;
    }).relatedTarget);
    for (
      let box: Element | undefined = target, depth = 0;
      box && depth < 64;
      box = safelyRead(() => readSourceFlatTreeParentElement(box!)), depth += 1
    ) {
      if (!this.#hiddenAgainCandidates.has(box)) continue;
      const stays = isElementNode(related) &&
        safelyRead(() => readSourceFlatTreeElementPath(related)?.includes(box!)) === true;
      if (!stays) return true;
    }
    return false;
  }

  #presentationEventTouches(event: Event, candidates: WeakSet<Element>): boolean {
    let path: readonly EventTarget[] = [];
    try {
      path = event.composedPath();
    } catch {
      // Fall through to the bounded parent walk below.
    }
    for (const candidate of path) {
      if (isElementNode(candidate) && candidates.has(candidate)) return true;
    }
    let current = safelyRead(() => event.target) as Node | null | undefined;
    for (let depth = 0; current && depth < 64; depth += 1) {
      if (
        sourceNodeType(current) === ELEMENT_NODE &&
        candidates.has(current as Element)
      ) return true;
      const parent: Node | null | undefined = safelyRead(() => current?.parentNode);
      if (parent) {
        current = parent;
        continue;
      }
      const root: Node | undefined = safelyRead(() => current?.getRootNode());
      current = root !== undefined && root !== null && sourceNodeType(root) === 11 && 'host' in root
        ? (root as ShadowRoot).host
        : null;
    }
    return false;
  }

  #controlPollFingerprint(element: Element): string | undefined {
    const scope = this.#scope;
    if (!scope) return undefined;
    const classification = this.#classifyElement(element, false, false);
    const tagName = classification.facts.tagName;
    const type = normalizedToken(classification.facts.type);
    const parts = [tagName, type, classification.category];
    const maskedLength = scope.formValues
      ? this.#readMaskedCredentialLength(element, classification)
      : undefined;
    if (maskedLength !== undefined) parts.push(`dots=${maskedLength}`);
    if (
      classification.category === 'secret' ||
      classification.category === 'withheld'
    ) return parts.join(':');

    if (
      scope.controlSemantics && tagName === 'input' &&
      ['button', 'submit', 'reset'].includes(type) &&
      classification.category === 'public-semantic'
    ) {
      parts.push(`label=${semanticTextFingerprint(safelyRead(
        () => (element as HTMLInputElement).value,
      ))}`);
    }

    if (!scope.formValues) return parts.join(':');
    if (tagName === 'input' && (type === 'checkbox' || type === 'radio')) {
      if (classification.category !== 'public-semantic') return parts.join(':');
      const checked = safelyRead(() => (element as HTMLInputElement).checked);
      const indeterminate = safelyRead(
        () => (element as HTMLInputElement).indeterminate,
      );
      parts.push(`checked=${String(checked)}`, `mixed=${String(indeterminate)}`);
      return parts.join(':');
    }
    if (tagName === 'input' || tagName === 'textarea') {
      if (!replicaReadScopeAdmits(scope, classification.category)) {
        return parts.join(':');
      }
      const valueClassification = this.#classifyElement(element, false, true);
      if (valueClassification.category !== classification.category) {
        return `${parts.join(':')}:reclassified=${valueClassification.category}`;
      }
      parts.push(`value=${semanticTextFingerprint(safelyRead(
        () => (element as HTMLInputElement | HTMLTextAreaElement).value,
      ))}`);
      return parts.join(':');
    }
    if (tagName !== 'select') return parts.join(':');
    const valueClassification = this.#classifyElement(element, false, true);
    if (valueClassification.category !== 'ordinary-form') {
      return `${parts.join(':')}:reclassified=${valueClassification.category}`;
    }
    const select = element as HTMLSelectElement;
    const optionCount = safelyRead(() => select.options.length);
    const selectedIndex = safelyRead(() => select.selectedIndex);
    if (typeof optionCount !== 'number' || typeof selectedIndex !== 'number') {
      return `${parts.join(':')}:unreadable`;
    }
    parts.push(`count=${optionCount}`, `index=${selectedIndex}`);
    parts.push(
      `open=${String(safelyRead(() => element.matches(':open')) === true)}`,
    );
    const selectedOptions = safelyRead(() => [...select.selectedOptions]);
    if (!selectedOptions) return `${parts.join(':')}:selection=unreadable`;
    parts.push(`selected-count=${selectedOptions.length}`);
    const limit = Math.min(
      selectedOptions.length,
      MAX_SEMANTIC_SELECTED_OPTION_NODE_IDS,
    );
    for (let index = 0; index < limit; index += 1) {
      const option = selectedOptions[index];
      const optionNodeId = option && option.ownerDocument === element.ownerDocument &&
          element.contains(option)
        ? this.#nodeId(option)
        : undefined;
      parts.push(`selected=${optionNodeId ?? 'invalid'}`);
    }
    if (selectedOptions.length > limit) parts.push('selection-overflow');
    return parts.join(':');
  }

  #flush(): void {
    const documentIdentity = this.#documentIdentity;
    const policyFingerprint = this.#policyFingerprint;
    if (
      this.#disposed || !this.#dirty || this.#inFlightSequence !== undefined ||
      this.#scanRun || !documentIdentity || !policyFingerprint
    ) return;
    // The scan and the comparison of what the page paints share a fifth of
    // the tab's time; the first scan after start runs at once (D164).
    // The first scan, and one a person's input asked for, wait only for a
    // pass that holds the page, not for the share (D164, D165).
    if (this.#waitForShare(!this.#scannedOnce || this.#userInputPending)) return;
    this.#userInputPending = false;
    this.#typedSince = undefined;
    this.#dirty = false;
    // What the observer has queued comes before the page is read, and the
    // roots that left the page go before the roots still in it are watched
    // again (A2, A3).
    this.#rememberPendingMutationSecrets();
    this.#pruneSemanticRoots();
    this.#scanGeneration += 1;
    const now = this.environment.now;
    const run: SemanticScanRun = {
      generation: this.#scanGeneration,
      clock: now
        ? createSliceClock({
            now,
            yield: this.environment.yieldToMain,
            budgetMs: this.environment.sliceBudgetMs,
          })
        : ONE_TASK_SLICE_CLOCK,
      attempt: undefined as unknown as SemanticScanAttempt,
      records: [],
      recordsOverflow: false,
      restarts: 0,
      rootRestarted: false,
      busyMs: 0,
      yielded: false,
    };
    run.attempt = this.#beginScanAttempt(run);
    this.#scanRun = run;
    // The comparison does not start while the scan runs (D164).
    this.environment.passShare?.begin(this);
    this.#continueScan(run);
  }

  /**
   * Whether a scan must wait for its share of the tab's time (D164); if so,
   * a timer asks again when the wait is over.
   */
  #waitForShare(ignoreShare: boolean): boolean {
    const share = this.environment.passShare;
    if (!share) return false;
    const wait = !ignoreShare && this.#typedSince !== undefined
      ? share.typingWaitMs(this, this.#typedSince)
      : share.waitMs(this, ignoreShare);
    if (!(wait > 0)) return false;
    // A timer set for a longer wait gives way to one typing asked for.
    const due = share.clock() + wait;
    if (this.#shareTimer !== undefined && due < this.#shareTimerDue - 1) {
      this.#cancelShareTimer();
    }
    if (this.#shareTimer === undefined) {
      const setTimer = this.environment.setTimer ?? ((callback, delayMs) =>
        setTimeout(callback, delayMs));
      this.#shareTimerDue = due;
      this.#shareTimer = setTimer(() => {
        this.#shareTimer = undefined;
        this.#shareTimerDue = Number.POSITIVE_INFINITY;
        this.#scheduleScan();
      }, wait);
    }
    return true;
  }

  #cancelShareTimer(): void {
    if (this.#shareTimer === undefined) return;
    (this.environment.clearTimer ?? ((timer) => clearTimeout(
      timer as ReturnType<typeof setTimeout>,
    )))(this.#shareTimer);
    this.#shareTimer = undefined;
    this.#shareTimerDue = Number.POSITIVE_INFINITY;
  }

  #beginScanAttempt(run: SemanticScanRun): SemanticScanAttempt {
    const attempt: SemanticScanAttempt = {
      // Set below: the steps are given the attempt they belong to.
      steps: undefined as unknown as SemanticScanAttempt['steps'],
      units: 0,
      revealPanels: undefined,
      sliceCaches: [],
      nodesById: new Map<number, Node>(),
      watchingPolicy: false,
      policy: undefined,
      policyCheckedTo: 0,
      classificationsKept: false,
    };
    attempt.steps = this.#scan(attempt, run);
    return attempt;
  }

  /**
   * Opens what one slice of a scan may hold (D164): a root walk, a memo of
   * secret ancestors, a label walk with the panels it reveals, and the map
   * of the nodes it names. None of them is kept across a turn of the page.
   */
  #openScanSlice(attempt: SemanticScanAttempt): void {
    this.#scanRootWalk = beginSourceShadowRootWalk();
    this.#scanSecretAncestors = createSourceSecretAncestorMemo();
    const labelWalk = beginSourceSelectLabelWalk();
    this.#scanLabelWalk = labelWalk;
    if (attempt.revealPanels) {
      labelWalk.reveal(
        attempt.revealPanels,
        (select) => !isSourceSelectHiddenByItself(select),
      );
    }
    this.#scanNodes = attempt.nodesById;
    for (const cache of attempt.sliceCaches) cache.clear();
  }

  #closeScanSlice(): void {
    const labelWalk = this.#scanLabelWalk;
    const rootWalk = this.#scanRootWalk;
    this.#scanLabelWalk = undefined;
    this.#scanRootWalk = undefined;
    this.#scanSecretAncestors = undefined;
    this.#scanNodes = undefined;
    labelWalk?.end();
    rootWalk?.end();
  }

  /**
   * Runs a slice of the scan in this task. A scan that never runs out of
   * its slice is read, sealed and posted here, with no await on the way:
   * a small page is sent in the task that asked, as before (D164).
   */
  #continueScan(run: SemanticScanRun): void {
    if (!this.#isCurrentScan(run)) return;
    // Each slice touches the scan's hold on the page: a long one keeps it.
    this.environment.passShare?.touch(this);
    const now = this.environment.now;
    const startedAt = now?.() ?? 0;
    const attempt = run.attempt;
    attempt.units = 0;
    let step: IteratorResult<SemanticScanPause, StagedSemanticSourceScan>;
    this.#openScanSlice(attempt);
    try {
      step = attempt.steps.next();
    } catch {
      this.dispose(true);
      return;
    } finally {
      this.#closeScanSlice();
      if (now) run.busyMs += now() - startedAt;
    }
    if (!this.#isCurrentScan(run)) return;
    if (step.done) {
      // A scan read in slices whose last one used up its share is sealed
      // and posted in the next turn (D219): in the same task the seal made
      // a task of 61-62 ms at opening on a page of 131,000 elements.
      if (run.yielded && safelyRead(() => run.clock.expired()) === true) {
        void this.#finishScanAfterTurn(run, step.value);
        return;
      }
      this.#finishScan(run, step.value);
      return;
    }
    if (step.value === 'restart') {
      this.#restartScan(run);
      this.#continueScan(run);
      return;
    }
    run.yielded = true;
    void this.#continueScanAfterTurn(run);
  }

  async #finishScanAfterTurn(
    run: SemanticScanRun,
    staged: StagedSemanticSourceScan,
  ): Promise<void> {
    try {
      await run.clock.next();
    } catch {
      // A turn that cannot be given: it is posted in this one.
    }
    if (!this.#isCurrentScan(run)) return;
    // What changed meanwhile is the seal's: it asks every node it sends.
    this.#finishScan(run, staged);
  }

  async #continueScanAfterTurn(run: SemanticScanRun): Promise<void> {
    try {
      await run.clock.next();
    } catch {
      // A turn that cannot be given: the page is read in one task instead.
      run.clock = ONE_TASK_SLICE_CLOCK;
    }
    if (!this.#isCurrentScan(run)) return;
    if (this.#scanPolicyIsStale(run)) this.#restartScan(run);
    this.#continueScan(run);
  }

  #isCurrentScan(run: SemanticScanRun): boolean {
    return !this.#disposed && this.#scanRun === run &&
      run.generation === this.#scanGeneration;
  }

  /**
   * Whether what changed since the policy of controlled content was begun
   * may change it, while a step to come still asks it (tabs, and what the
   * tab hides). The scan is then read anew: it goes on through any other
   * change (D164).
   */
  #scanPolicyIsStale(run: SemanticScanRun): boolean {
    const attempt = run.attempt;
    const policy = attempt.policy;
    if (!policy) return false;
    if (run.recordsOverflow) return true;
    const records = run.records.slice(attempt.policyCheckedTo);
    attempt.policyCheckedTo = run.records.length;
    return records.length > 0 &&
      sourceControlledContentMutationsMayChange(records, policy);
  }

  /** Counts what `records` may do to the index of a policy (D225). */
  #notePolicyIndexChange(records: readonly MutationRecord[]): void {
    // Nothing to count for: the last policy was moved already, and none is
    // being built that a record now could move.
    const policy = this.#lastPolicy;
    const mark = policy && this.#policyIndexMarks.get(policy);
    if ((!mark || mark.moves !== this.#policyIndexMoves) && !this.#policyBuilding) {
      return;
    }
    const change = safelyRead(() => sourceControlledContentIndexChange(records));
    if (!change || change.moved) this.#policyIndexMoves += 1;
    else this.#policyIndexAdded += change.added;
  }

  /** The last policy, to build the next on, if nothing moved its index. */
  #policyReuse(): SourceControlledContentReuse | undefined {
    const policy = this.#lastPolicy;
    const mark = policy && this.#policyIndexMarks.get(policy);
    if (!policy || !mark || mark.moves !== this.#policyIndexMoves) return undefined;
    // Records from a root not watched never come: what the index holds of
    // it may be stale.
    for (const root of sourceControlledContentIndexedShadowRoots(policy)) {
      if (!this.#observedSemanticRoots.has(root)) return undefined;
    }
    return { policy, addedSince: this.#policyIndexAdded - mark.added };
  }

  /** Reads the page anew; after two restarts, in one task (D164). */
  #restartScan(run: SemanticScanRun): void {
    run.restarts += 1;
    if (run.restarts >= MAX_SEMANTIC_SCAN_RESTARTS) run.clock = ONE_TASK_SLICE_CLOCK;
    run.records = [];
    run.recordsOverflow = false;
    run.attempt = this.#beginScanAttempt(run);
  }

  /** The scan is over, posted or not; the next waits for its ACK, if any. */
  #endScan(run: SemanticScanRun): void {
    if (this.#scanRun !== run) return;
    this.#scanRun = undefined;
    this.#scannedOnce = true;
    this.environment.passShare?.note(run.busyMs, this);
    if (this.#dirty && this.#inFlightSequence === undefined) this.#scheduleScan();
  }

  /**
   * Seals and posts a finished scan, in one task (D164). A scan that gave
   * the page turns asks every node it would send about secrets once more:
   * one that turned secret meanwhile is left out, and read as secret by the
   * scan that follows. Then the roots above what changed are asked about
   * (D125).
   */
  #finishScan(run: SemanticScanRun, staged: StagedSemanticSourceScan): void {
    const documentIdentity = this.#documentIdentity;
    const policyFingerprint = this.#policyFingerprint;
    if (!documentIdentity || !policyFingerprint) {
      this.#endScan(run);
      return;
    }
    const now = this.environment.now;
    const startedAt = now?.() ?? 0;
    let scan: StagedSemanticSourceScan;
    let foundRoots: boolean;
    const rootWalk = beginSourceShadowRootWalk();
    try {
      scan = staged;
      // Whenever the page had a turn: a node can turn secret with no
      // record and no new verdict of the classifier (a rule of a sheet
      // rewritten through the CSSOM masks a field), and the seal asks
      // afresh.
      if (run.yielded) {
        this.#rememberPendingMutationSecrets();
        scan = this.#sealScan(staged, run.attempt.classificationsKept);
      }
      // Before a new text or value is sent, every element above its node
      // is asked about its root again: one attached since it was last read
      // fires nothing and may wrap the node in a masking box. If one turns
      // up, the page is read again with it; if that read turns up another,
      // nothing is sent until the next change (D125).
      foundRoots = this.#foundRootsAbove(
        scan.recordNodes.filter((_node, index) => scan.recordChanged[index]),
      );
    } catch {
      this.dispose(true);
      return;
    } finally {
      rootWalk.end();
      if (now) run.busyMs += now() - startedAt;
    }
    if (foundRoots) {
      if (run.rootRestarted) {
        this.#endScan(run);
        return;
      }
      run.rootRestarted = true;
      this.#restartScan(run);
      this.#continueScan(run);
      return;
    }
    // What the page read of its stylesheet links goes with the batch, for
    // the panel, which cannot read a link of another origin (D191); a sheet
    // read since makes the next scan a batch.
    const linkedSheets = this.#readLinkedSheets();
    const scanSignature = semanticSourceScanSignature(scan) + (linkedSheets
      ? `\u0000${linkedSheets.reach}\u0000${linkedSheets.hrefs.join('\u0000')}`
      : '');
    if (scanSignature === this.#lastEmittedScanSignature) {
      this.#commitScan(scan);
      this.#endScan(run);
      return;
    }
    const sequence = this.#sequence + 1;
    try {
      const startedAt = now?.() ?? 0;
      const change = this.#semanticSourceDelta(scan);
      const batchSheets = linkedSheets && semanticSourceBatchByteLength(
        change?.records ?? scan.records,
        change?.proofs ?? scan.proofs,
        change?.delta,
        linkedSheets,
      ) <= MAX_SEMANTIC_SOURCE_BATCH_BYTES
        ? linkedSheets
        : undefined;
      const batch = change
        ? createSemanticSourceBatch(
            documentIdentity,
            policyFingerprint,
            sequence,
            change.records,
            change.proofs,
            { delta: change.delta, linkedSheets: batchSheets },
          )
        : createSemanticSourceBatch(
            documentIdentity,
            policyFingerprint,
            sequence,
            scan.records,
            scan.proofs,
            { protocolVersion: this.#protocolVersion, linkedSheets: batchSheets },
          );
      this.environment.port.postMessage(batch);
      if (now) run.busyMs += now() - startedAt;
    } catch {
      this.dispose(false);
      return;
    }
    this.#commitScan(scan);
    this.#posted = postedSemanticSourceState(scan);
    this.#lastEmittedScanSignature = scanSignature;
    this.#sequence = sequence;
    this.#inFlightSequence = sequence;
    this.#endScan(run);
  }

  /**
   * What the next batch carries when it can carry only what changed (D179):
   * the records and proofs whose revision differs from the panel's, the ids
   * that left, and where the new or moved ids go in the page's order. None
   * (a whole state) for the first batch of a session, for a panel of
   * version 2, and when what changed is about as large as the whole: a
   * page that rebuilds itself gets a fresh checkpoint. A session that ends
   * on a lost or refused batch is replaced by one that starts whole.
   */
  #semanticSourceDelta(scan: SemanticSourceScan): {
    readonly records: readonly SemanticSourceRecord[];
    readonly proofs: readonly SemanticSourceProof[];
    readonly delta: SemanticSourceBatchDelta;
  } | undefined {
    const posted = this.#posted;
    if (
      !posted || this.#sequence < 1 ||
      this.#protocolVersion !== SEMANTIC_SOURCE_PROTOCOL_VERSION
    ) return undefined;
    const records = scan.records.filter((record) =>
      posted.recordRevisions.get(record.recordId) !== record.nodeRevision);
    const proofIds = scan.proofs.map(semanticSourceProofIdentity);
    const proofs = scan.proofs.filter((proof, index) =>
      posted.proofRevisions.get(proofIds[index]!) !== proof.revision);
    const recordIds = scan.records.map((record) => record.recordId);
    const nextRecordIds = new Set(recordIds);
    const nextProofIds = new Set(proofIds);
    const delta: SemanticSourceBatchDelta = {
      base: this.#sequence,
      removedRecordIds: posted.recordOrder.filter((recordId) =>
        !nextRecordIds.has(recordId)),
      removedProofIds: posted.proofOrder.filter((proofId) =>
        !nextProofIds.has(proofId)),
      recordPlacements: semanticSourceOrderPlacements(
        posted.recordOrder,
        recordIds,
        0,
      ),
      proofPlacements: semanticSourceOrderPlacements(
        posted.proofOrder,
        proofIds,
        '',
      ),
      recordCount: scan.records.length,
      proofCount: scan.proofs.length,
    };
    const deltaBytes = semanticSourceBatchByteLength(records, proofs, delta);
    const wholeBytes = semanticSourceBatchByteLength(scan.records, scan.proofs);
    if (deltaBytes * 2 > wholeBytes || deltaBytes > MAX_SEMANTIC_SOURCE_BATCH_BYTES) {
      return undefined;
    }
    return { records, proofs, delta };
  }

  /**
   * Leaves out every record and proof whose node is secret now: by the
   * sticky ledger, or below a credential, asked afresh (D164).
   */
  #sealScan(
    staged: StagedSemanticSourceScan,
    classificationsKept = false,
  ): StagedSemanticSourceScan {
    const memo = createSourceSecretAncestorMemo();
    // Only what a change since the walk began is in or under can have
    // turned secret, while no sheet may mask text and the ledger learned
    // nothing new (D217): everything else is as the walk classified it. A
    // sheet changed since is a change for all (`#noteChangeRecords`, and
    // the style poll's word).
    const changes = this.#journal;
    const sinceWalk = classificationsKept && !changes.all &&
      this.#classifiedAtRevision === this.#classifier.revision
      ? sourceNodesUnderChanges(changes.roots)
      : undefined;
    const secretNow = (node: Node | undefined): boolean => !node ||
      this.#classifier.isSecret(node) ||
      (sinceWalk?.(node) !== false && hasSourceCredentialSecretAncestor(
        node,
        this.#classifier,
        this.environment.window,
        memo,
      ));
    const records: SemanticSourceRecord[] = [];
    const recordNodes: Node[] = [];
    const recordChanged: boolean[] = [];
    let dropped = false;
    staged.records.forEach((record, index) => {
      const node = staged.recordNodes[index];
      if (secretNow(node)) {
        dropped = true;
        return;
      }
      records.push(record);
      recordNodes.push(node!);
      recordChanged.push(staged.recordChanged[index] === true);
    });
    const proofs = staged.proofs.filter((proof) => {
      const nodes = semanticSourceProofNodeIds(proof)
        .map((nodeId) => staged.nodesById.get(nodeId));
      // A credential input carries the number of its dots (D91): it is a
      // secret itself, and what is asked is what it sits in.
      const asked = proof.kind === 'masked-length'
        ? nodes.map((node) => node && safelyRead(
            () => readSourceFlatTreeElementPath(node)?.[1],
          ))
        : nodes;
      if (!asked.some((node) => secretNow(node))) return true;
      dropped = true;
      return false;
    });
    if (!dropped) return staged;
    // What was left out is read as secret by the scan that follows.
    this.#dirty = true;
    return Object.freeze({
      ...staged,
      records: Object.freeze(records),
      recordNodes: Object.freeze(recordNodes),
      recordChanged: Object.freeze(recordChanged),
      proofs: Object.freeze(proofs),
    });
  }

  /** What a posted (or unchanged) scan read becomes the session's (D164). */
  #commitScan(scan: StagedSemanticSourceScan): void {
    this.#scanAskedWhatIsShown = scan.askedWhatIsShown;
    if (scan.empty) return;
    // What the scan took of the journal is read now (D217); the menu reads
    // it gave stand for the next, or none when it gave none.
    this.#uncommittedJournal = undefined;
    if (scan.structuralMenuReads) {
      const reads = new WeakMap<Element, KeptStructuralMenuRead>();
      for (const [container, read] of scan.structuralMenuReads) reads.set(container, read);
      this.#structuralMenuReads = reads;
    } else {
      this.#structuralMenuReads = new WeakMap();
    }
    for (const [container, menu] of scan.structuralMenuWrites) {
      if (menu) this.#structuralMenus.set(container, menu);
      else this.#structuralMenus.delete(container);
    }
    const recordIds = new Set(scan.records.map((record) => record.recordId));
    const proofIds = new Set(scan.proofs.map(semanticSourceProofIdentity));
    for (const [recordId, revision] of scan.recordRevisions) {
      if (recordIds.has(recordId)) this.#revisions.set(recordId, revision);
    }
    for (const [proofId, revision] of scan.proofRevisions) {
      if (proofIds.has(proofId)) this.#proofRevisions.set(proofId, revision);
    }
    this.#retainCurrentRevisionHistory(recordIds, proofIds);
    this.#installControlPollCandidates(
      scan.pollCandidates,
      scan.pollFingerprints,
    );
    this.#presentationChangeCandidates = scan.presentationCandidates;
    this.#shownAgainCandidates = scan.shownAgainCandidates;
    this.#hiddenAgainCandidates = scan.hiddenAgainCandidates;
  }

  #foundRootsAbove(nodes: readonly Node[]): boolean {
    const asked = new Set<Node>();
    let found = false;
    for (const node of nodes) {
      if (askAboutSourceShadowRootsAbove(node, asked).length > 0) found = true;
    }
    return found;
  }

  /**
   * The scan's steps (D164). Each `yield` is a point where the page may
   * have a turn: the driver closes the slice's walks and memo, and opens
   * new ones before the next step. Between steps only what the scan has
   * found so far is kept; the page may change meanwhile, which the seal
   * and the next scan answer. Records and proofs are taken in the same
   * order, under the same caps, as by the one-task scan.
   */
  *#scan(
    attempt: SemanticScanAttempt,
    run: SemanticScanRun,
  ): Generator<SemanticScanPause, StagedSemanticSourceScan, void> {
    let askedWhatIsShown = false;
    const scope = this.#scope;
    const root = sourceProperty(this.environment.document, 'documentElement');
    const recordRevisions = new Map<number, RevisionState>();
    const proofRevisions = new Map<string, RevisionState>();
    const structuralMenuWrites = new Map<Element, {
      readonly trigger: Element;
      readonly panel: Element;
    } | undefined>();
    if (!scope || !root) {
      return Object.freeze({
        empty: true,
        records: Object.freeze([]),
        recordNodes: Object.freeze([]),
        proofs: Object.freeze([]),
        recordChanged: Object.freeze([]),
        recordRevisions,
        proofRevisions,
        nodesById: attempt.nodesById,
        askedWhatIsShown,
        structuralMenuWrites,
        pollCandidates: undefined,
        pollFingerprints: new WeakMap<Element, string>(),
        presentationCandidates: new WeakSet<Element>(),
        shownAgainCandidates: new WeakSet<Element>(),
        hiddenAgainCandidates: new WeakSet<Element>(),
      });
    }
    // Whether the slice has done its share: asked between units of work,
    // never before the first of a slice, so every slice makes progress.
    // The clock is read every 16th unit: read at each one it took a tenth
    // of the scan on a page of 54,000 elements (D164).
    const clockEvery = this.environment.sliceClockEvery ?? SCAN_CLOCK_EVERY;
    const turn = (): boolean => {
      if (
        attempt.units > 0 && attempt.units % clockEvery === 0 &&
        run.clock.expired()
      ) return true;
      attempt.units += 1;
      return false;
    };
    const expired = (): boolean => run.clock.expired();
    const elements: Element[] = [];
    const classifications = new WeakMap<Element, ElementClassification>();
    // What changed since the last posted scan, and whether what an element
    // was classified as before may stand where nothing changed (D217).
    const journal = this.#takeJournal();
    const classifyAll = journal.all || !this.#classificationsMayBeKept();
    attempt.classificationsKept = !classifyAll;
    const pending = this.#journal;
    // The elements in or under a change, and those around one: a menu read
    // is kept only for a container that is neither (D217).
    const changedElements = new WeakSet<Element>();
    const walkedShadowRoots: ShadowRoot[] = [];
    const walkedShadowRootSet = new WeakSet<ShadowRoot>();
    // The elements the walk found a shadow root on (D217).
    const shadowHosts = new WeakSet<Element>();
    // Each list carries whether what it holds is in or under a change; the
    // lists are read one node at a time (D217).
    const frames: SourceChildFrame<boolean>[] = [rootSourceChildFrame(root, classifyAll)];
    // A list read again after the page changed it gives what it gave
    // before: an element is read once a walk.
    const given = new WeakSet<Element>();
    let visited = 0;
    let walked = false;
    while (visited < MAX_SEMANTIC_SOURCE_NODE_IDENTITIES) {
      if (turn()) {
        yield 'turn';
        steadySourceChildFrames(frames);
      }
      const current = nextSourceChildNode(frames);
      if (!current) {
        walked = true;
        break;
      }
      visited += 1;
      const node = current.node;
      if (sourceNodeType(node) !== ELEMENT_NODE) continue;
      const element = node as Element;
      if (given.has(element)) continue;
      given.add(element);
      const changed = current.context || journal.roots.has(element) ||
        pending.roots.has(element);
      let classification = changed ? undefined : this.#keptClassification(element);
      if (!classification) {
        classification = this.#classifyElement(element, false, false);
        this.#classifications.set(element, classification);
      }
      if (changed) changedElements.add(element);
      classifications.set(element, classification);
      elements.push(element);
      const secret = classification.category === 'secret';
      if (secret) continue;
      const shadowRoot = safelyReadShadowRoot(element);
      if (shadowRoot) {
        this.#observeSemanticRoot(shadowRoot);
        shadowHosts.add(element);
        walkedShadowRoots.push(shadowRoot);
        walkedShadowRootSet.add(shadowRoot);
      }
      // A root attached since the last walk fires nothing, and may slot
      // what the host holds under a masking box: all of it is read anew.
      pushSourceChildFrames(
        frames,
        element,
        shadowRoot,
        changed || (shadowRoot !== undefined && !this.#walkedShadowRootSet.has(shadowRoot)),
      );
    }
    if (walked) {
      this.#classifiedAtRevision = this.#classifier.revision;
      this.#walkedShadowRoots = walkedShadowRoots;
      this.#walkedShadowRootSet = walkedShadowRootSet;
    } else {
      // Past the node budget: what was not reached keeps an older reading.
      this.#journal.all = true;
      this.#journal.paint = true;
    }

    const validatedDisclosures: ValidatedDisclosure[] = [];
    const validatedStructuralMenus: ValidatedStructuralMenu[] = [];
    let menuReadsComplete = false;
    const deepMenuReads = new Set<Element>();
    // The elements around a change, and whether an element is neither in,
    // under nor around one (D217, D219). What a read asks only of what was
    // classified may be kept for such an element; what asks paint, only
    // while no change since may move what a rule matches.
    const aroundChange = classifyAll
      ? undefined
      : sourceElementsAroundChanges([journal.roots, journal.touched]);
    const unchanged = (element: Element): boolean => aroundChange !== undefined &&
      !changedElements.has(element) && !aroundChange.has(element);
    const paintKept = (): boolean => aroundChange !== undefined &&
      !journal.paint && !pending.paint;
    const unchangedPainted = (element: Element): boolean =>
      paintKept() && unchanged(element);
    if (scope.disclosureContent && walked) {
      yield* this.#validatedDisclosures(
        elements,
        classifications,
        turn,
        validatedDisclosures,
        unchangedPainted,
      );
      // A container no change is in, under or around keeps what its menu
      // read gave in the last posted scan, while no change since may move
      // what any rule matches (D217): the read asks the paint of the
      // container and of everything above it, as it was.
      const keepMenus = paintKept();
      const keptReads = this.#structuralMenuReads;
      yield* this.#validatedStructuralMenus(
        elements,
        classifications,
        turn,
        structuralMenuWrites,
        validatedStructuralMenus,
        keepMenus
          ? (container) => unchanged(container) ? keptReads.get(container) : undefined
          : () => undefined,
        deepMenuReads,
      );
      menuReadsComplete = true;
    }
    // A dropdown in a menu's collapsed panel is read as the mirror shows it
    // once the reader opens the menu there. Its options had no labels until
    // the page itself showed the menu, and the mirror drew no dropdown.
    const collapsedMenuPanels = validatedStructuralMenus
      .filter((menu) => !menu.expanded).map((menu) => menu.panel);
    // An option's label is kept only while the panels revealed are those
    // its label was read with (D219).
    const sameRevealed = collapsedMenuPanels.length === this.#revealedPanels.length &&
      collapsedMenuPanels.every((panel, index) => this.#revealedPanels[index] === panel);
    this.#revealedPanels = collapsedMenuPanels;
    if (collapsedMenuPanels.length > 0) {
      // Every later slice's label walk reveals them too (D164).
      attempt.revealPanels = collapsedMenuPanels;
      this.#scanLabelWalk?.reveal(
        collapsedMenuPanels,
        (select) => !isSourceSelectHiddenByItself(select),
      );
    }
    const validatedTabs: ValidatedTab[] = [];
    // What the page collapses: tabs are proven against it, and editor text
    // is not sent from inside it (below).
    // Field values ask it too, to know which fields the tab does not show.
    // Built in slices (D163); what the page changes while it is built or
    // used is checked against it at each turn, and the page is read anew
    // if that may change it (D164).
    let controlledContent: SourceControlledContentPolicy | undefined;
    if (scope.controlSemantics || scope.editableContent || scope.formValues) {
      // What changes from here on is kept until the last step that asks it.
      attempt.watchingPolicy = true;
      run.records = [];
      run.recordsOverflow = false;
      // On the index of the last policy when no change since moved it
      // (D225, on D221); its mark is that policy's, as the index dates from
      // its walk. What the observer still holds is counted first, and goes
      // where its callback would have put it.
      const pending = safelyRead(() => this.#observer?.takeRecords?.() ?? []) ?? [];
      if (pending.length > 0) this.#onRecords(pending);
      const reuse = this.#policyReuse();
      const mark = (reuse && this.#policyIndexMarks.get(reuse.policy)) ?? {
        moves: this.#policyIndexMoves,
        added: this.#policyIndexAdded,
      };
      const builder = beginSourceControlledContentPolicy(
        this.environment.document,
        this.environment.window,
        MAX_SEMANTIC_SOURCE_NODE_IDENTITIES,
        reuse,
      );
      this.#policyBuilding = true;
      let policy: SourceControlledContentPolicy | undefined;
      try {
        policy = builder.step(expired);
        while (!policy) {
          yield 'turn';
          policy = builder.step(expired);
        }
      } finally {
        this.#policyBuilding = false;
      }
      if (!this.#policyIndexMarks.has(policy)) this.#policyIndexMarks.set(policy, mark);
      this.#lastPolicy = policy;
      controlledContent = policy;
      attempt.policy = policy;
      attempt.policyCheckedTo = 0;
      if (this.#scanPolicyIsStale(run)) yield 'restart';
    }
    if (
      controlledContent && scope.controlSemantics && walked &&
      !controlledContent.overflow
    ) {
      yield* this.#validatedTabs(
        controlledContent,
        classifications,
        turn,
        validatedTabs,
        unchanged,
      );
    }
    // Hidden wins over edited: editor text the tab does not show is not
    // sent, by the rule the mirror's own reading withholds hidden text by
    // (a box that is not displayed, or is declared hidden and not painted,
    // anywhere around the text as it is drawn, and `visibility: hidden` on
    // the box the text is put into). Text slotted into an editor inside a
    // closed dialog travelled, and was translated; so did the page's own.
    // An element is asked once a scan, and only for text in an editor and
    // for a field whose value would be sent.
    const hiddenStates = new Map<
      Element,
      ReturnType<typeof readSourceHiddenRegionState>
    >();
    const hiddenState = (element: Element) => {
      let state = hiddenStates.get(element);
      if (!state) {
        state = readSourceHiddenRegionState(
          element,
          controlledContent as SourceControlledContentPolicy,
        );
        hiddenStates.set(element, state);
      }
      return state;
    };
    // What a closed `<details>` or `content-visibility: hidden` keeps
    // undrawn, which none of those states says (D187).
    const skippedStates = new Map<Element, SourceSkippedContentState>();
    const skippedState = (element: Element): SourceSkippedContentState => {
      let state = skippedStates.get(element);
      if (!state) {
        state = readSourceSkippedContentState(
          element,
          (current) => hiddenState(current).contentVisibilityHidden === true,
        );
        skippedStates.set(element, state);
      }
      return state;
    };
    // For each box asked, where the hidden region around it starts, or null.
    const hiddenRegions = new Map<Element, Element | null>();
    // What the tab hides is read again in each slice (D164).
    attempt.sliceCaches.push(hiddenStates, skippedStates, hiddenRegions);
    // Where a field or an editor the scan withholds is hidden from: a change
    // of presentation there may show it with no change of the DOM (D179).
    const hiddenStarts = new Set<Element>();
    const noteHiddenStart = (start: Element): void => {
      if (hiddenStarts.size < MAX_SEMANTIC_SHOWN_AGAIN_STARTS) hiddenStarts.add(start);
    };
    // The boxes of the fields and editor text sent as shown (D185).
    const shownBoxes = new Set<Element>();
    /** Whether the tab does not show what `box` itself draws. */
    const boxIsHidden = (box: Element | undefined): boolean => {
      // The answer can change with no change of the DOM: see
      // `#scanSoonForWhatIsShown`.
      askedWhatIsShown = true;
      if (!box) return true;
      // A field or editor that skips its own contents draws none of them.
      if (skippedState(box).skipsText) {
        noteHiddenStart(box);
        return true;
      }
      if (hiddenState(box).visibilityHidden) {
        // Visibility is inherited: it is hidden from the outermost box of
        // the run that hides it, which is the one a fade changes.
        let start = box;
        for (let depth = 0; depth < MAX_SEMANTIC_SHOWN_AGAIN_DEPTH; depth += 1) {
          const around = safelyRead(() => readSourceFlatTreeParentElement(start));
          if (!around || !hiddenState(around).visibilityHidden) break;
          start = around;
        }
        noteHiddenStart(start);
        return true;
      }
      const asked: Element[] = [];
      let start: Element | null | undefined;
      for (
        let around: Element | undefined = box;
        around;
        around = readSourceFlatTreeParentElement(around)
      ) {
        start = hiddenRegions.get(around);
        if (start !== undefined) break;
        asked.push(around);
        // A child of a host that its root gives no slot is drawn nowhere,
        // as the mirror channel withholds it (D192; D181 for that channel).
        if (safelyRead(() => sourceNodeIsUnslotted(around!)) === true) {
          start = around;
          break;
        }
        if (skippedState(around).skipped) {
          // Hidden from the element that skips it: opening the details, or
          // a change of its style, shows it.
          start = readSourceFlatTreeParentElement(around) ?? around;
          break;
        }
        if (!hiddenState(around).starts) continue;
        start = around;
        break;
      }
      for (const element of asked) hiddenRegions.set(element, start ?? null);
      if (start) noteHiddenStart(start);
      else if (shownBoxes.size < MAX_SEMANTIC_SHOWN_AGAIN_STARTS) shownBoxes.add(box);
      return Boolean(start);
    };
    const proofs: SemanticSourceProof[] = [];
    const proofIds = new Set<string>();
    // What goes with the batch besides has its part of the bytes (D250).
    let batchBytes = semanticSourceBatchByteLength(
      [],
      [],
      undefined,
      this.#readLinkedSheets(),
    );
    const selectStates = new WeakMap<Element, SelectStateSnapshot>();
    const disclosurePanels = new Set<Element>();
    // The panels offered cut, with what of each is offered (D219).
    const cutMenuPanels = new Map<Element, ReadonlySet<Node>>();
    /** Whether a text sits past the cut of the nearest panel it is drawn in. */
    const pastMenuCut = (text: Node): boolean => {
      if (cutMenuPanels.size === 0) return false;
      for (
        let around = readSourceFlatTreeParentElement(text);
        around;
        around = readSourceFlatTreeParentElement(around)
      ) {
        if (!disclosurePanels.has(around)) continue;
        const cut = cutMenuPanels.get(around);
        return cut !== undefined && !cut.has(text);
      }
      return false;
    };
    const admittedDisclosureTextNodes = new Set<Node>();
    const structuralMenuPanels = new WeakMap<Element, string>();
    const addProof = (draft: SemanticSourceProofDraft): boolean => {
      if (proofs.length >= MAX_SEMANTIC_SOURCE_PROOFS) return false;
      const provisional = Object.freeze({ ...draft, revision: 1 }) as
        SemanticSourceProof;
      const proofId = semanticSourceProofIdentity(provisional);
      if (proofIds.has(proofId)) return false;
      const signature = semanticSourceProofSignature(provisional);
      const previous = this.#proofRevisions.get(proofId);
      const revision = previous?.signature === signature
        ? previous.revision
        : this.#sequence + 1;
      const proof = Object.freeze({ ...draft, revision }) as SemanticSourceProof;
      if (revision !== previous?.revision && !readSemanticSourceProof(proof)) return false;
      const proofBytes = semanticSourceBatchByteLength([], [proof]);
      if (batchBytes + proofBytes > MAX_SEMANTIC_SOURCE_BATCH_BYTES) return false;
      // Held until the batch is posted (D164).
      proofRevisions.set(proofId, { signature, revision });
      proofIds.add(proofId);
      batchBytes += proofBytes;
      proofs.push(proof);
      return true;
    };

    if (scope.controlSemantics && walked) {
      for (const element of elements) {
        const classification = classifications.get(element);
        if (classification?.facts.tagName !== 'select' ||
          classification.category === 'secret' ||
          classification.category === 'withheld') continue;
        if (turn()) yield 'turn';
        const currentClassification = this.#classifyElement(element, false, false);
        if (currentClassification.category === 'secret' ||
          currentClassification.category === 'withheld') continue;
        const multiple = safelyRead(() => (element as HTMLSelectElement).multiple);
        const rawSize = safelyRead(() => element.getAttribute('size'));
        const selectNodeId = this.#nodeId(element);
        if (typeof multiple !== 'boolean' || rawSize === undefined ||
          !selectNodeId) continue;
        const size = canonicalAuthoredSelectSize(rawSize);
        addProof({
          kind: 'select-presentation',
          bridge: this.environment.bridge,
          nodeId: selectNodeId,
          gate: 'controlSemantics',
          multiple,
          size,
          classifierVersion: SOURCE_SECRET_CLASSIFIER_VERSION,
        });
      }
    }

    if (scope.formValues && walked) {
      for (const element of elements) {
        const classification = classifications.get(element);
        if (classification?.facts.tagName !== 'select' ||
          classification.category === 'secret' ||
          classification.category === 'withheld') continue;
        if (turn()) yield 'turn';
        const stateClassification = this.#classifyElement(element, false, true);
        if (stateClassification.category !== 'ordinary-form') continue;
        const state = this.#readSelectState(
          element,
          classifications,
          stateClassification,
        );
        const selectNodeId = this.#nodeId(element);
        if (!state || !selectNodeId || !addProof({
          kind: 'select-state',
          bridge: this.environment.bridge,
          nodeId: selectNodeId,
          gate: 'formValues',
          selectedOptionNodeIds: state.optionNodeIds,
          multiple: state.multiple,
          pickerOpen: state.pickerOpen,
          classifierVersion: SOURCE_SECRET_CLASSIFIER_VERSION,
        })) continue;
        selectStates.set(element, state);
      }
    }

    if (scope.formValues && walked) {
      for (const element of elements) {
        const classification = classifications.get(element);
        const type = normalizedToken(classification?.facts.type);
        if (classification?.facts.tagName !== 'input' ||
          (type !== 'checkbox' && type !== 'radio') ||
          classification.category !== 'public-semantic') continue;
        if (turn()) yield 'turn';
        const currentClassification = this.#classifyElement(element, false, false);
        if (currentClassification.category !== 'public-semantic') continue;
        const input = element as HTMLInputElement;
        const checked = safelyRead(() => input.checked);
        const indeterminate = safelyRead(() => input.indeterminate);
        const choiceNodeId = this.#nodeId(element);
        if (typeof checked !== 'boolean' || typeof indeterminate !== 'boolean' ||
          !choiceNodeId) continue;
        addProof({
          kind: 'choice-state',
          bridge: this.environment.bridge,
          nodeId: choiceNodeId,
          gate: 'formValues',
          checked,
          indeterminate: type === 'checkbox' && indeterminate,
          classifierVersion: SOURCE_SECRET_CLASSIFIER_VERSION,
        });
      }
    }

    if (scope.formValues && walked) {
      for (const element of elements) {
        const classification = classifications.get(element);
        if (!classification) continue;
        if (turn()) yield 'turn';
        const length = this.#readMaskedCredentialLength(element, classification);
        const maskedNodeId = length === undefined ? undefined : this.#nodeId(element);
        // Hidden wins here as it does for a field's value (D179): how many
        // characters a credential field the tab does not show holds is not
        // sent. A field shown later gets its dots at the scan that follows
        // the change that shows it.
        if (length === undefined || !maskedNodeId || boxIsHidden(element)) continue;
        addProof({
          kind: 'masked-length',
          bridge: this.environment.bridge,
          nodeId: maskedNodeId,
          gate: 'formValues',
          length,
          classifierVersion: SOURCE_SECRET_CLASSIFIER_VERSION,
        });
      }
    }

    if ((scope.formValues || scope.controlSemantics) && walked) {
      for (const element of elements) {
        const classification = classifications.get(element);
        if (classification?.category !== 'public-semantic') continue;
        const role = normalizedToken(classification.facts.role);
        const states = semanticAriaStatesFor(classification.facts.tagName, role);
        if (states.length === 0) continue;
        if (turn()) yield 'turn';
        let currentClassification: ElementClassification | undefined;
        for (const state of states) {
          const gate = semanticAriaStateGate(state);
          if (!scope[gate]) continue;
          const value = readSemanticAriaStateValue(element, state, role);
          if (value === undefined) continue;
          currentClassification ??= this.#classifyElement(element, false, false);
          if (currentClassification.category !== 'public-semantic') break;
          const ariaNodeId = this.#nodeId(element);
          if (!ariaNodeId) break;
          addProof({
            kind: 'aria-state',
            bridge: this.environment.bridge,
            nodeId: ariaNodeId,
            gate,
            state,
            value,
            classifierVersion: SOURCE_SECRET_CLASSIFIER_VERSION,
          });
        }
      }
    }

    if (scope.controlSemantics && walked) {
      for (const element of elements) {
        const classification = classifications.get(element);
        if (classification?.category !== 'public-semantic') continue;
        if (turn()) yield 'turn';
        const controlNodeId = this.#nodeId(element);
        if (!controlNodeId) continue;
        for (const relation of SEMANTIC_ARIA_RELATIONS) {
          const targetNodeIds = this.#readAriaRelationshipTargets(
            element, relation, controlNodeId,
          );
          if (!targetNodeIds) continue;
          addProof({
            kind: 'aria-relationship',
            bridge: this.environment.bridge,
            nodeId: controlNodeId,
            gate: 'controlSemantics',
            relation,
            targetNodeIds,
            classifierVersion: SOURCE_SECRET_CLASSIFIER_VERSION,
          });
        }
      }
    }

    for (const tab of validatedTabs) {
      const tabNodeId = this.#nodeId(tab.trigger);
      const panelNodeId = this.#nodeId(tab.panel);
      if (!tabNodeId || !panelNodeId) continue;
      const relationId = semanticTabRelationId(tabNodeId, panelNodeId);
      if (scope.controlSemantics && relationId) {
        addProof({
          kind: 'tab-state',
          bridge: this.environment.bridge,
          relationId,
          gate: 'controlSemantics',
          tabNodeId,
          panelNodeId,
          selected: tab.selected,
          classifierVersion: SOURCE_SECRET_CLASSIFIER_VERSION,
        });
      }
    }

    // Triggers whose open state a preview in the replica presents itself.
    const previewTriggers = new Set<Element>();
    const structuralMenuTriggers = new Map<string, readonly Element[]>();
    for (const disclosure of validatedDisclosures) {
      const triggerNodeId = this.#nodeId(disclosure.trigger);
      const panelNodeId = this.#nodeId(disclosure.panel);
      if (!triggerNodeId || !panelNodeId) continue;
      const relationId = semanticDisclosureRelationId(triggerNodeId, panelNodeId);
      if (!relationId || !addProof({
        kind: 'disclosure-state',
        bridge: this.environment.bridge,
        relationId,
        gate: 'disclosureContent',
        triggerNodeId,
        panelNodeId,
        popupRole: disclosure.popupRole,
        expanded: disclosure.expanded,
        classifierVersion: SOURCE_SECRET_CLASSIFIER_VERSION,
      })) continue;
      disclosurePanels.add(disclosure.panel);
      previewTriggers.add(disclosure.trigger);
    }

    for (const menu of validatedStructuralMenus) {
      const containerNodeId = this.#nodeId(menu.container);
      const triggerNodeId = this.#nodeId(menu.trigger);
      const panelNodeId = this.#nodeId(menu.panel);
      if (!containerNodeId || !triggerNodeId || !panelNodeId) continue;
      const relationId = semanticStructuralMenuRelationId(
        containerNodeId,
        triggerNodeId,
        panelNodeId,
      );
      if (!relationId || !addProof({
        kind: 'structural-menu',
        bridge: this.environment.bridge,
        relationId,
        gate: 'disclosureContent',
        containerNodeId,
        triggerNodeId,
        panelNodeId,
        popupRole: 'menu',
        expanded: menu.expanded,
        ...(menu.cut ? { cut: true as const } : {}),
        classifierVersion: SOURCE_SECRET_CLASSIFIER_VERSION,
      })) continue;
      disclosurePanels.add(menu.panel);
      if (menu.cut) cutMenuPanels.set(menu.panel, menu.cut);
      structuralMenuPanels.set(menu.panel, relationId);
      structuralMenuTriggers.set(relationId, menu.triggers);
    }

    const records: SemanticSourceRecord[] = [];
    const recordNodes: Node[] = [];
    const recordChanged: boolean[] = [];
    const recordIds = new Set<number>();
    const add = (
      node: Node,
      classification: ElementClassification,
      gate: SemanticSourceGate,
      presentation: SemanticSourcePresentation,
      text: string | undefined,
      untranslated = false,
    ): void => {
      if (!text || records.length >= MAX_SEMANTIC_SOURCE_RECORDS) return;
      if (!scope[gate] || !semanticGateAdmits(
        scope,
        gate,
        classification.category,
        presentation,
      )) return;
      const nodeId = this.#nodeId(node);
      if (!nodeId) return;
      const recordId = semanticSourceRecordId(nodeId, presentation);
      if (!recordId || recordIds.has(recordId)) return;
      const signature = [
        classification.category, gate, presentation, text,
        classification.facts.tagName, classification.facts.type ?? '',
        classification.facts.autocomplete ?? '', classification.facts.role ?? '',
        classification.facts.contentEditable ?? '', untranslated ? 'untranslated' : '',
      ].join('\u0000');
      const previous = this.#revisions.get(recordId);
      const nodeRevision = previous?.signature === signature
        ? previous.revision
        : this.#sequence + 1;
      const record: SemanticSourceRecord = Object.freeze({
        bridge: this.environment.bridge,
        recordId,
        nodeId,
        nodeRevision,
        category: classification.category as SemanticSourceRecord['category'],
        gate,
        tagName: classification.facts.tagName,
        // As the page wrote them, unless the channel carries no such token
        // (an Office file's media type on a link, a line break in a role).
        type: sentSourceToken(classification.facts.type, 64),
        autocomplete: sentSourceToken(classification.facts.autocomplete, 512),
        role: sentSourceToken(classification.facts.role, 128),
        contentEditable: sentSourceToken(classification.facts.contentEditable, 32),
        text,
        presentation,
        ...(untranslated ? { untranslated: true as const } : {}),
        classifierVersion: SOURCE_SECRET_CLASSIFIER_VERSION,
      });
      // One record the channel refuses is left out: in a batch, it ended the
      // whole page's stream (D250). One posted before is known to pass.
      if (
        nodeRevision !== previous?.revision && !readSemanticSourceRecord(record)
      ) return;
      const recordBytes = semanticSourceBatchByteLength([record]);
      if (batchBytes + recordBytes > MAX_SEMANTIC_SOURCE_BATCH_BYTES) return;
      // Held until the batch is posted (D164).
      recordRevisions.set(recordId, { signature, revision: nodeRevision });
      recordIds.add(recordId);
      batchBytes += recordBytes;
      records.push(record);
      recordNodes.push(node);
      recordChanged.push(nodeRevision !== previous?.revision);
      // A cut menu has text before its cut (D223).
      if (gate === 'disclosureContent' && presentation === 'text' && !untranslated) {
        admittedDisclosureTextNodes.add(node);
      }
    };

    // Menu text is read first. A menu without text is not offered, and it
    // used to be read last: on a page whose options and named controls
    // filled the batch, no menu opened in the mirror (D132). Editable text,
    // which a page can hold any amount of, comes after the controls.
    const editableText: Array<{
      readonly node: Node;
      readonly classification: ElementClassification;
    }> = [];
    // The text of a menu's panel past its cut (D219) is sent last, shown as
    // the page has it and never translated (D223, the owner's rule: the
    // page's own words rather than blank rows, which the mirror leaves where
    // it withholds hidden text).
    const pastCutText: Array<{
      readonly node: Node;
      readonly classification: ElementClassification;
    }> = [];
    // What a shadow host holds is drawn in the slots of the host's root:
    // it is in an editor when its slot is, as in the mirror's own reading.
    // The nearest editor around the slot counts, as the nearest does down
    // the page's own tree: it is the one the panel finds from the text.
    const slotEditors = new Map<Element, ElementClassification | null>();
    attempt.sliceCaches.push(slotEditors);
    const editorAroundSlot = (child: Node): ElementClassification | undefined => {
      const slot = safelyRead(() => readSourceAssignedSlot(child));
      if (!slot) return undefined;
      let editor = slotEditors.get(slot);
      if (editor === undefined) {
        editor = null;
        for (const around of readSourceFlatTreeElementPath(slot) ?? []) {
          const classification = classifications.get(around);
          if (classification?.category !== 'editable') continue;
          editor = classification;
          break;
        }
        slotEditors.set(slot, editor);
      }
      return editor ?? undefined;
    };
    // The boxes around the text were read a moment ago, to know that none
    // of them is a secret: the way up is readable.
    const editorTextIsHidden = (text: Node): boolean =>
      boxIsHidden(readSourceFlatTreeParentElement(text));
    // Whether the slot `child` is drawn in lies in a panel the mirror may
    // open, below its host (D179). Asked once a slot a scan.
    const slotPanels = new Map<Element, boolean>();
    attempt.sliceCaches.push(slotPanels);
    const panelAroundSlot = (child: Node): boolean => {
      const slot = safelyRead(() => readSourceAssignedSlot(child));
      if (!slot) return false;
      let inPanel = slotPanels.get(slot);
      if (inPanel === undefined) {
        inPanel = false;
        const host = child.parentNode;
        for (const around of readSourceFlatTreeElementPath(slot) ?? []) {
          if (around === host) break;
          if (!disclosurePanels.has(around)) continue;
          inPanel = true;
          break;
        }
        slotPanels.set(slot, inPanel);
      }
      return inPanel;
    };
    const isInsidePanelTheMirrorMayOpen = (element: Element): boolean => {
      if (disclosurePanels.size === 0) return false;
      for (
        let around = readSourceFlatTreeParentElement(element);
        around;
        around = readSourceFlatTreeParentElement(around)
      ) {
        if (disclosurePanels.has(around)) return true;
      }
      return false;
    };
    const textStack: Array<{
      node: Node;
      editable: ElementClassification | undefined;
      disclosure: boolean;
      secret: boolean;
    }> = [{
      node: root,
      editable: undefined,
      disclosure: false,
      secret: false,
    }];
    while (textStack.length > 0 && records.length < MAX_SEMANTIC_SOURCE_RECORDS) {
      if (turn()) yield 'turn';
      const current = textStack.pop();
      if (!current) break;
      if (sourceNodeType(current.node) === TEXT_NODE) {
        // A light-DOM Text node may render through a default slot beneath a
        // secret shadow ancestor. Classify that flat-tree path before any
        // content accessor is evaluated, and keep the node decision sticky.
        // Under an element that holds no shadow root the path is the
        // element's, which the walk classified with its own (D217): only
        // the node's own entry in the ledger is left to ask.
        const textParent = safelyRead(() => current.node.parentNode);
        const parentClassification = textParent &&
          sourceNodeType(textParent) === ELEMENT_NODE &&
          !shadowHosts.has(textParent as Element)
          ? classifications.get(textParent as Element)
          : undefined;
        if (
          current.secret ||
          (parentClassification
            ? parentClassification.category === 'secret' ||
              this.#classifier.isSecret(current.node)
            : hasSourceCredentialSecretAncestor(
                current.node,
                this.#classifier,
                this.environment.window,
                this.#scanSecretAncestors,
              ))
        ) continue;
        // Text the page does not paint straight in a boxless `aria-controls`
        // target whose painted elements are read (D212): the mirror sends
        // it empty, and the scan sends none of it either (D214).
        if (
          controlledContent &&
          sourceControlledTextIsWithheld(current.node, controlledContent)
        ) continue;
        const parent = current.node.parentElement;
        const classification = parent && classifications.get(parent);
        if (!classification) continue;
        if (current.editable) {
          // What is inside an editor is editor text or nothing (D145): it
          // is never a menu's text. Where editor text is not read, a
          // paragraph inside an editor in a site menu's panel was read as
          // the menu's own, typed words and all.
          if (scope.editableContent && !editorTextIsHidden(current.node)) {
            editableText.push({
              node: current.node,
              classification: current.editable,
            });
          }
        } else if (current.disclosure && scope.disclosureContent &&
          classification.category === 'public-semantic' &&
          // Past a panel's cut the text is the page's own (D219, D223).
          pastMenuCut(current.node)) {
          pastCutText.push({ node: current.node, classification });
        } else if (current.disclosure && scope.disclosureContent &&
          classification.category === 'public-semantic') {
          add(
            current.node,
            classification,
            'disclosureContent',
            'text',
            readTextNode(current.node),
          );
        }
        continue;
      }
      if (sourceNodeType(current.node) !== ELEMENT_NODE) continue;
      const element = current.node as Element;
      const classification = classifications.get(element);
      if (!classification) continue;
      const secret = current.secret || classification.category === 'secret';
      if (secret) continue;
      // What a dropdown's options say is read as their labels, by the rules
      // for labels; it is never menu or editable text.
      if (classification.facts.tagName === 'select') continue;
      // The nearest editor names the text: the panel finds the editor from
      // the text upwards, and takes the text only where both name the same
      // element (an editor inside an editor of another tag stayed blank).
      const editable = classification.category === 'editable'
        ? classification
        : current.editable;
      const disclosure = current.disclosure || disclosurePanels.has(element);
      const children: Node[] = Array.from(sourceChildNodeList(element));
      const shadowRoot = safelyReadShadowRoot(element);
      if (shadowRoot) appendAll(children, shadowRoot.childNodes);
      for (let index = children.length - 1; index >= 0; index -= 1) {
        const child = children[index]!;
        textStack.push({
          node: child,
          editable: (shadowRoot ? editorAroundSlot(child) : undefined) ?? editable,
          // What is slotted into a panel of the host's root is that panel's
          // text where it is drawn (D179): it was offered only once the
          // page opened the panel.
          disclosure: disclosure ||
            (shadowRoot !== undefined && disclosurePanels.size > 0 &&
              panelAroundSlot(child)),
          secret,
        });
      }
    }

    for (const element of elements) {
      if (records.length >= MAX_SEMANTIC_SOURCE_RECORDS) break;
      const classification = classifications.get(element);
      if (!classification || classification.category === 'secret' ||
        classification.category === 'withheld') continue;
      if (turn()) yield 'turn';
      const tagName = classification.facts.tagName;
      const role = normalizedToken(classification.facts.role);

      if (
        scope.controlSemantics &&
        (
          classification.category === 'public-semantic' ||
          classification.category === 'ordinary-form' ||
          classification.category === 'personal'
        ) &&
        tagName !== 'img' &&
        (SEMANTIC_CONTROL_TAGS.has(tagName) || SEMANTIC_CONTROL_ROLES.has(role))
      ) {
        add(
          element,
          classification,
          'controlSemantics',
          'label',
          tagName === 'option' || tagName === 'optgroup'
            ? this.#optionLabel(element, tagName, sameRevealed && unchangedPainted(element))
            : readDirectControlLabel(element, tagName),
        );
      }

      if (
        (classification.category === 'ordinary-form' ||
          classification.category === 'personal') &&
        replicaReadScopeAdmits(scope, classification.category)
      ) {
        const valueClassification = this.#classifyElement(element, false, true);
        if (valueClassification.category !== classification.category) continue;
        if (tagName === 'input' || tagName === 'textarea') {
          // Hidden wins here as it does for editor text (D145): what a
          // field the tab does not show holds is not sent. It travelled,
          // was held in the mirror's field and went to the translator. A
          // field shown later is read by the scan that follows the change
          // that shows it.
          const hidden = boxIsHidden(element);
          if (!hidden) {
            add(
              element,
              valueClassification,
              classification.category === 'personal'
                ? 'personalDataValues'
                : 'formValues',
              'value',
              readControlValue(element),
            );
          }
          // Its placeholder is the page's own words, and is hidden text
          // like any other; inside a menu the mirror may open it is read
          // with the menu's text, as the search box of that menu shows it.
          // An email or username field's hint is the page's words too
          // ("Email or phone"), read under the gate its value is (D238).
          if (!hidden || isInsidePanelTheMirrorMayOpen(element)) {
            add(
              element,
              valueClassification,
              classification.category === 'personal'
                ? 'personalDataValues'
                : 'formValues',
              'placeholder',
              readControlPlaceholder(element),
            );
          }
        }
      }

      if (tagName === 'select' && scope.formValues) {
        const state = selectStates.get(element);
        if (state) {
          add(
            element,
            state.classification,
            'formValues',
            'selection',
            this.#readSelectedLabels(state.optionElements, state.optionLabels),
          );
        }
      }
    }

    // No step from here on asks the policy of controlled content.
    attempt.watchingPolicy = false;
    attempt.policy = undefined;
    run.records = [];

    for (const { node, classification } of editableText) {
      if (records.length >= MAX_SEMANTIC_SOURCE_RECORDS) break;
      if (turn()) yield 'turn';
      add(node, classification, 'editableContent', 'text', readTextNode(node));
    }
    for (const { node, classification } of pastCutText) {
      if (records.length >= MAX_SEMANTIC_SOURCE_RECORDS) break;
      if (turn()) yield 'turn';
      add(node, classification, 'disclosureContent', 'text', readTextNode(node), true);
    }

    // Every control gets a disabled-state proof, so on a page with hundreds
    // of links and buttons they would fill the proof and byte budgets. They
    // come last, after the tab, disclosure and menu proofs and the labels and
    // text that let the replica open a dropdown and show its options.
    if (scope.controlSemantics && walked) {
      for (const element of elements) {
        const classification = classifications.get(element);
        if (!classification ||
          classification.category === 'secret' ||
          classification.category === 'withheld') continue;
        const tagName = classification.facts.tagName;
        const role = normalizedToken(classification.facts.role);
        const nativeDisableable = SEMANTIC_DISABLEABLE_TAGS.has(tagName);
        // The receiver accepts a disabled state only on a form control or a
        // control role. A plain link or summary is neither, and one proof it
        // refuses makes it refuse the whole batch (every link on a page did).
        const ariaDisableable = SEMANTIC_CONTROL_ROLES.has(role);
        if (!nativeDisableable && !ariaDisableable) continue;
        // Before its state is read: every option of every dropdown is read.
        if (turn()) yield 'turn';
        const disabled = nativeDisableable
          ? safelyRead(
              () => (element as HTMLButtonElement | HTMLFieldSetElement |
                HTMLInputElement | HTMLOptGroupElement | HTMLOptionElement |
                HTMLSelectElement | HTMLTextAreaElement).disabled,
            )
          : false;
        const ariaDisabled = normalizedToken(
          safelyReadAttribute(element, 'aria-disabled'),
        ) === 'true';
        const disabledNow = ariaDisabled || (typeof disabled === 'boolean'
          ? disabled
          : safelyRead(() => element.hasAttribute('disabled')) === true) ||
          safelyRead(() => element.matches(':disabled')) === true;
        // An option or a group is enabled in the replica until a proof says
        // otherwise, and a page can hold thousands of them: only a disabled
        // one is stated (D132).
        if (!disabledNow && (tagName === 'option' || tagName === 'optgroup')) {
          continue;
        }
        const currentClassification = this.#classifyElement(element, false, false);
        if (currentClassification.category === 'secret' ||
          currentClassification.category === 'withheld') continue;
        const controlNodeId = this.#nodeId(element);
        if (!controlNodeId) continue;
        addProof({
          kind: 'control-state',
          bridge: this.environment.bridge,
          nodeId: controlNodeId,
          gate: 'controlSemantics',
          disabled: disabledNow,
          classifierVersion: SOURCE_SECRET_CLASSIFIER_VERSION,
        });
      }
    }

    const structuralMenuRelationsWithText = new Set<string>();
    for (const node of admittedDisclosureTextNodes) {
      // Up to a batch of text nodes, each walked to the root.
      if (turn()) yield 'turn';
      const path = readSourceFlatTreeElementPath(node);
      if (!path) continue;
      for (const element of path) {
        const relationId = structuralMenuPanels.get(element);
        if (relationId) structuralMenuRelationsWithText.add(relationId);
      }
    }
    for (const relationId of structuralMenuRelationsWithText) {
      for (const trigger of structuralMenuTriggers.get(relationId) ?? []) {
        previewTriggers.add(trigger);
      }
    }
    // What the page shows that no attribute in the base graph says (D132):
    // its own `aria-expanded`, which its stylesheet may test, and a popover
    // the Popover API has opened. They come after the menus, whose triggers
    // carry their own open state.
    if (scope.controlSemantics && walked) {
      const openPopovers: Array<{
        readonly nodeId: number;
        readonly order: number;
      }> = [];
      for (const element of elements) {
        const classification = classifications.get(element);
        if (!classification || classification.category === 'secret' ||
          classification.category === 'withheld') continue;
        // Before its attributes are read: this reads every element.
        if (turn()) yield 'turn';
        const expanded = previewTriggers.has(element)
          ? undefined
          : readSemanticAriaStateValue(element, 'expanded', '');
        const popoverOpen = safelyRead(() =>
          element.hasAttribute('popover') && element.matches(':popover-open')
        ) === true;
        if (expanded === undefined && !popoverOpen) continue;
        const currentClassification = this.#classifyElement(element, false, false);
        if (currentClassification.category === 'secret' ||
          currentClassification.category === 'withheld') continue;
        const stateNodeId = this.#nodeId(element);
        if (!stateNodeId) continue;
        if (expanded !== undefined) {
          addProof({
            kind: 'aria-state',
            bridge: this.environment.bridge,
            nodeId: stateNodeId,
            gate: 'controlSemantics',
            state: 'expanded',
            value: expanded,
            classifierVersion: SOURCE_SECRET_CLASSIFIER_VERSION,
          });
        }
        if (popoverOpen) {
          openPopovers.push({
            nodeId: stateNodeId,
            order: this.#popoverOpenOrder.get(element) ?? 0,
          });
        }
      }
      // In the order the page opened them, so the replica stacks them alike;
      // one already open when the page was first read comes first.
      openPopovers.sort((left, right) => left.order - right.order);
      for (const { nodeId } of openPopovers) {
        addProof({
          kind: 'popover-open',
          bridge: this.environment.bridge,
          nodeId,
          gate: 'controlSemantics',
          classifierVersion: SOURCE_SECRET_CLASSIFIER_VERSION,
        });
      }
    }
    const emittedProofs = proofs.filter((proof) =>
      proof.kind !== 'structural-menu' ||
      structuralMenuRelationsWithText.has(proof.relationId));

    // The fields and dropdowns polled for changes no event tells of, with
    // what they say now; they replace the last ones with the batch.
    const complete = walked;
    let pollCandidates: Element[] | undefined;
    const pollFingerprints = new WeakMap<Element, string>();
    if (complete && (scope.formValues || scope.controlSemantics)) {
      pollCandidates = [];
      for (const element of elements) {
        const tagName = sourceLocalName(element).toLowerCase();
        if (tagName !== 'input' && tagName !== 'textarea' && tagName !== 'select') {
          continue;
        }
        if (turn()) yield 'turn';
        pollCandidates.push(element);
        const fingerprint = this.#controlPollFingerprint(element);
        if (fingerprint !== undefined) pollFingerprints.set(element, fingerprint);
      }
    }
    const presentationCandidates = new WeakSet<Element>();
    if (complete && scope.disclosureContent) {
      for (const element of elements) {
        // Every element is asked: the walk gives the page its turns here too.
        if (turn()) yield 'turn';
        if (!isDisclosureActivationController(element)) continue;
        presentationCandidates.add(element);
        // Structural hover menus commonly use a trigger and panel beneath one
        // wrapper. Marking only that immediate neighborhood catches the panel
        // transition without turning body-level pointer movement into scans.
        const parent = safelyRead(() => element.parentElement);
        const parentTagName = parent ? sourceLocalName(parent).toLowerCase() : undefined;
        if (parent && parentTagName !== 'body' && parentTagName !== 'html') {
          presentationCandidates.add(parent);
        }
      }
    }
    const shownAgainCandidates = new WeakSet<Element>();
    if (complete) {
      for (const start of hiddenStarts) {
        if (turn()) yield 'turn';
        // The box the region starts at, which a transition, an animation or
        // a rule changes, and the two around it, which a hover rule names
        // (`.card:hover .field`). Not the body or the root: every event on
        // the page would start a scan.
        let around: Element | undefined = start;
        for (let depth = 0; around && depth < 3; depth += 1) {
          const tagName = sourceLocalName(around).toLowerCase();
          if (tagName === 'body' || tagName === 'html') break;
          shownAgainCandidates.add(around);
          const box: Element = around;
          around = safelyRead(() => readSourceFlatTreeParentElement(box));
        }
      }
    }
    const hiddenAgainCandidates = new WeakSet<Element>();
    if (complete) {
      for (const shown of shownBoxes) {
        if (turn()) yield 'turn';
        let around: Element | undefined = shown;
        for (let depth = 0; around && depth < 3; depth += 1) {
          const tagName = sourceLocalName(around).toLowerCase();
          if (tagName === 'body' || tagName === 'html') break;
          // Boxes side by side share what is around them: asked once.
          if (depth > 0 && hiddenAgainCandidates.has(around)) break;
          hiddenAgainCandidates.add(around);
          const box: Element = around;
          around = safelyRead(() => readSourceFlatTreeParentElement(box));
        }
      }
    }
    return Object.freeze({
      records: Object.freeze(records),
      recordNodes: Object.freeze(recordNodes),
      proofs: Object.freeze(emittedProofs),
      recordChanged: Object.freeze(recordChanged),
      recordRevisions,
      proofRevisions,
      nodesById: attempt.nodesById,
      askedWhatIsShown,
      structuralMenuWrites,
      structuralMenuReads: menuReadsComplete
        ? structuralMenuReadsOf(structuralMenuWrites, validatedStructuralMenus, deepMenuReads)
        : undefined,
      pollCandidates,
      pollFingerprints,
      presentationCandidates,
      shownAgainCandidates,
      hiddenAgainCandidates,
    });
  }

  #retainCurrentRevisionHistory(
    recordIds: ReadonlySet<number>,
    proofIds: ReadonlySet<string>,
  ): void {
    for (const recordId of this.#revisions.keys()) {
      if (!recordIds.has(recordId)) this.#revisions.delete(recordId);
    }
    for (const proofId of this.#proofRevisions.keys()) {
      if (!proofIds.has(proofId)) this.#proofRevisions.delete(proofId);
    }
  }

  *#validatedDisclosures(
    elements: readonly Element[],
    classifications: WeakMap<Element, ElementClassification>,
    turn: () => boolean,
    disclosures: ValidatedDisclosure[],
    unchanged: (element: Element) => boolean = () => false,
  ): Generator<SemanticScanPause, void, void> {
    for (const trigger of elements) {
      const classification = classifications.get(trigger);
      if (classification?.category !== 'public-semantic') continue;
      if (turn()) yield 'turn';
      let expanded: string | null;
      let controlled: string | null;
      try {
        expanded = trigger.getAttribute('aria-expanded');
        controlled = trigger.getAttribute('aria-controls');
      } catch {
        continue;
      }
      const expandedState = normalizedToken(expanded);
      if ((expandedState !== 'true' && expandedState !== 'false') || !controlled) {
        continue;
      }
      if (normalizedToken(classification.facts.role) === 'tab') continue;
      // A trigger no change is in, under or around, with a panel alike,
      // keeps what its read gave while no change may move what a rule
      // matches (D219, as menus since D217).
      const kept = this.#disclosureReads.get(trigger);
      const read = kept && unchanged(trigger) && (!kept.panel || unchanged(kept.panel))
        ? kept
        : this.#readDisclosure(trigger, controlled, expandedState, elements, classifications);
      this.#disclosureReads.set(trigger, read);
      if (read.disclosure) disclosures.push(read.disclosure);
    }
  }

  /**
   * An option's or a group's label (D219): the one read last when `keep`
   * says the option, what is around it and the paint are as they were
   * then, or read now. Reading every option's label at every change was
   * the largest part of a scan on a page of 10,000 options.
   */
  #optionLabel(element: Element, tagName: string, keep: boolean): string | undefined {
    const kept = keep ? this.#optionLabels.get(element) : undefined;
    if (kept) return kept.label;
    const label = readDirectControlLabel(element, tagName);
    this.#optionLabels.set(element, Object.freeze({ label }));
    return label;
  }

  /** What one trigger's disclosure read gives: the panel it names, and the disclosure if it is one. */
  #readDisclosure(
    trigger: Element,
    controlled: string,
    expandedState: string,
    elements: readonly Element[],
    classifications: WeakMap<Element, ElementClassification>,
  ): KeptDisclosureRead {
    const none: KeptDisclosureRead = Object.freeze({ panel: undefined, disclosure: undefined });
    const ids = controlled.trim().split(/\s+/u).filter(isSafeDomId);
    if (
      ids.length !== 1 ||
      !isDisclosureActivationController(trigger) ||
      !this.#isVisibleDisclosureController(trigger) ||
      !hasValidPopupSemantics(trigger)
    ) return none;
    const root = trigger.getRootNode();
    const panel = findUniqueElementById(elements, root, ids[0]!);
    if (
      !panel || panel === trigger || panel.ownerDocument !== trigger.ownerDocument ||
      panel.getRootNode() !== root || panel.contains(trigger) ||
      trigger.contains(panel)
    ) return Object.freeze({ panel: panel ?? undefined, disclosure: undefined });
    const panelClassification = classifications.get(panel);
    if (
      panelClassification?.category !== 'public-semantic' ||
      normalizedToken(panelClassification.facts.role) === 'tabpanel' ||
      !popupTargetSemanticsMatch(trigger, panel) ||
      !isBoundedSafeDisclosurePanel(panel, classifications) ||
      (expandedState === 'true'
        ? !this.#isVisibleDisclosureController(panel)
        : !this.#isCollapsedDisclosurePanel(panel))
    ) return Object.freeze({ panel, disclosure: undefined });
    return Object.freeze({
      panel,
      disclosure: Object.freeze({
        trigger,
        panel,
        expanded: expandedState === 'true',
        popupRole: disclosurePopupRole(trigger, panel),
      }),
    });
  }

  /**
   * The menus are the session's only once the batch is posted (D164): what
   * is learned or forgotten of each container goes to `writes` meanwhile.
   */
  *#validatedStructuralMenus(
    elements: readonly Element[],
    classifications: WeakMap<Element, ElementClassification>,
    turn: () => boolean,
    writes: Map<Element, {
      readonly trigger: Element;
      readonly panel: Element;
    } | undefined>,
    menus: ValidatedStructuralMenu[],
    kept: (container: Element) => KeptStructuralMenuRead | undefined,
    deepReads: Set<Element>,
  ): Generator<SemanticScanPause, void, void> {
    for (const container of elements) {
      if (turn()) yield 'turn';
      const keptRead = kept(container);
      if (keptRead) {
        writes.set(container, keptRead.write);
        if (keptRead.menu) menus.push(keptRead.menu);
        deepReads.add(container);
        continue;
      }
      const retained = this.#structuralMenus.get(container);
      // The child count is the cheapest test, so it runs before the context
      // and painted-path walks that every list item would otherwise pay for:
      // one collapsed panel and one or two triggers (D132; a link with an
      // arrow button beside it was not a menu).
      const children = safelyRead(() => [...container.children]);
      if (
        !children || children.length < 2 ||
        children.length > MAX_STRUCTURAL_MENU_TRIGGERS + 1
      ) {
        writes.set(container, undefined);
        continue;
      }
      // Past the child count the read asks paint and the tree: what it
      // gives is kept for the next scan (D217).
      deepReads.add(container);
      if (
        classifications.get(container)?.category !== 'public-semantic' ||
        // Outside navigation, a header or a list only a button beside a list
        // is a menu, which tags and roles alone say.
        (!hasStructuralMenuContext(container) &&
          !(children.length === 2 && (
            mayBeStructuralButtonMenu(children[0]!, children[1]!) ||
            mayBeStructuralButtonMenu(children[1]!, children[0]!)
          ))) ||
        // A container with no box of its own (a list item whose link floats)
        // still shows what it holds.
        !sourceElementPathHoldsPaint(container, this.environment.window)
      ) {
        writes.set(container, undefined);
        continue;
      }
      // While a real hover shows the panel it is painted text too; it, or
      // the wrapper it sits in, stays what holds the panel, not another
      // trigger.
      const retainedPanel = retained?.panel;
      const triggers = children.filter((element) =>
        !(retainedPanel &&
          safelyRead(() => element.contains(retainedPanel)) === true) &&
        classifications.get(element)?.category === 'public-semantic' &&
        (isDisclosureActivationController(element) ||
          isPlainStructuralMenuTrigger(element)) &&
        this.#isPaintedStructuralMenuController(element));
      const trigger = triggers[0];
      const held = children.find((element) => !triggers.includes(element));
      // The panel is that child, or what it wraps when it is a wrapper that
      // takes no room, whether its panel shows or not: it has no box of its
      // own, and the panel is placed out of the flow (a header's block of
      // no height around a positioned list). A block that would open in the
      // flow of its wrapper is an answer, a card's detail or a section. The
      // panel this menu had before the page showed it stays the panel.
      let collapsed = false;
      const panel = held && (structuralMenuPanelCandidates(held).find(
        (candidate) => {
          if (
            candidate !== held && candidate !== retainedPanel &&
            !(this.#isPlacedOutOfFlow(candidate) &&
              sourceElementPathShowsWithoutBox(held, this.environment.window))
          ) return false;
          collapsed = this.#isCollapsedStructuralMenuPanel(candidate);
          return collapsed || candidate === retainedPanel;
        },
      ) ?? held);
      if (
        !trigger || !panel || triggers.length !== children.length - 1 ||
        !structuralMenuOpening(container, triggers, panel) ||
        triggers.some((element) =>
          safelyRead(() => element.hasAttribute('aria-controls')) !== false ||
          !hasPlainStructuralMenuExpandedState(element))
      ) {
        writes.set(container, undefined);
        continue;
      }
      const visible = this.#isVisibleDisclosureController(panel);
      const retainedRelationship = retained?.trigger === trigger &&
        retained.panel === panel;
      if (
        panel.ownerDocument !== container.ownerDocument ||
        panel.getRootNode() !== container.getRootNode() ||
        !isStructuralMenuPanelElement(panel) ||
        classifications.get(panel)?.category !== 'public-semantic' ||
        (!collapsed && (!retainedRelationship || !visible)) ||
        // The first trigger names the menu; an arrow beside it may be an icon.
        !triggers.every((element, index) =>
          isBoundedSafeDisclosurePanel(element, classifications, index === 0))
      ) {
        writes.set(container, undefined);
        continue;
      }
      const panelRead = readSafeMenuPanel(panel, classifications);
      // A panel of version 2 cannot be told of a cut: it gets no such menu.
      if (
        !panelRead ||
        (panelRead.cut && this.#protocolVersion !== SEMANTIC_SOURCE_PROTOCOL_VERSION)
      ) {
        writes.set(container, undefined);
        continue;
      }
      writes.set(container, { trigger, panel });
      menus.push(Object.freeze({
        container,
        trigger,
        triggers: Object.freeze(triggers),
        panel,
        // A panel the source shows (a real hover or click on the page) opens
        // in the replica too; the reader's own hover there opens it locally.
        expanded: !collapsed,
        ...(panelRead.cut ? { cut: panelRead.cut } : {}),
      }));
    }
  }

  *#validatedTabs(
    controlledContent: SourceControlledContentPolicy,
    classifications: WeakMap<Element, ElementClassification>,
    turn: () => boolean,
    tabs: ValidatedTab[],
    unchanged: (element: Element) => boolean = () => false,
  ): Generator<SemanticScanPause, void, void> {
    for (const relationship of controlledContent.tabs) {
      if (turn()) yield 'turn';
      const triggerClassification = classifications.get(relationship.trigger);
      const panelClassification = classifications.get(relationship.panel);
      if (
        triggerClassification?.category !== 'public-semantic' ||
        panelClassification?.category !== 'public-semantic'
      ) continue;
      // The walk of a panel asks only what each element was classified as:
      // a panel no change is in, under or around keeps its answer (D219).
      const panel = relationship.panel;
      let safe = unchanged(panel) ? this.#tabPanelReads.get(panel) : undefined;
      if (safe === undefined) {
        safe = isBoundedSafeTabPanel(panel, classifications);
        this.#tabPanelReads.set(panel, safe);
      }
      if (!safe) continue;
      tabs.push(Object.freeze({
        trigger: relationship.trigger,
        panel: relationship.panel,
        selected: relationship.selected,
      }));
    }
  }

  #isVisibleDisclosureController(trigger: Element): boolean {
    if (isExplicitlyHidden(trigger)) return false;
    try {
      const style = this.environment.window.getComputedStyle(trigger);
      return normalizedToken(style.display) !== 'none' &&
        normalizedToken(style.visibility) !== 'hidden' &&
        normalizedToken(style.visibility) !== 'collapse';
    } catch {
      return false;
    }
  }

  #isPlacedOutOfFlow(element: Element): boolean {
    try {
      const position = normalizedToken(
        this.environment.window.getComputedStyle(element).position,
      );
      return position === 'absolute' || position === 'fixed';
    } catch {
      return false;
    }
  }

  #isPaintedStructuralMenuController(element: Element): boolean {
    return sourceElementPathIsPainted(element, this.environment.window);
  }

  #isCollapsedDisclosurePanel(panel: Element): boolean {
    const authoredCollapsed = isExplicitlyHidden(panel) ||
      safelyRead(() => panel.hasAttribute('popover') &&
        !panel.matches(':popover-open')) === true;
    if (!authoredCollapsed) return false;
    try {
      const style = this.environment.window.getComputedStyle(panel);
      return normalizedToken(style.display) === 'none' ||
        normalizedToken(style.visibility) === 'hidden' ||
        normalizedToken(style.visibility) === 'collapse';
    } catch {
      return false;
    }
  }

  /**
   * The panel itself is what hides it: its own style does, and what it sits
   * in is painted, or has no box of its own and shows what it holds (a
   * wrapper of no height around a positioned list). Its own style is asked
   * first: it is one read, and most candidates are not hidden.
   */
  #isCollapsedStructuralMenuPanel(panel: Element): boolean {
    try {
      const style = this.environment.window.getComputedStyle(panel);
      const contentVisibility = normalizedToken(
        style.getPropertyValue('content-visibility'),
      );
      const opacity = normalizedToken(style.opacity);
      const numericOpacity = opacity === '' ? undefined : Number(opacity);
      if (
        normalizedToken(style.display) !== 'none' &&
        normalizedToken(style.visibility) !== 'hidden' &&
        normalizedToken(style.visibility) !== 'collapse' &&
        contentVisibility !== 'hidden' &&
        !(numericOpacity !== undefined && Number.isFinite(numericOpacity) &&
          numericOpacity <= 0)
      ) return false;
      const parent = readSourceFlatTreeElementPath(panel)?.[1];
      // A child that its host's root gives no slot is drawn nowhere, shown
      // or not (and Chrome 138 computes `display: none` for it): no menu.
      if (
        parent === undefined ||
        (panel.parentElement === parent && safelyReadShadowRoot(parent))
      ) return false;
      return sourceElementPathHoldsPaint(parent, this.environment.window);
    } catch {
      return false;
    }
  }

  #readSelectState(
    element: Element,
    classifications: WeakMap<Element, ElementClassification>,
    classification: ElementClassification,
  ): SelectStateSnapshot | undefined {
    if (sourceLocalName(element).toLowerCase() !== 'select') return undefined;
    let optionElements: readonly HTMLOptionElement[];
    try {
      optionElements = [...(element as HTMLSelectElement).selectedOptions];
    } catch {
      return undefined;
    }
    if (optionElements.length > MAX_SEMANTIC_SELECTED_OPTION_NODE_IDS) {
      return undefined;
    }
    const multiple = safelyRead(() => (element as HTMLSelectElement).multiple);
    if (typeof multiple !== 'boolean') return undefined;
    const size = safelyRead(() => (element as HTMLSelectElement).size);
    // A closed box: one chosen option drawn in it, the list only when open.
    const closedBox = !multiple && (typeof size !== 'number' || size <= 1);
    const chosenElements: HTMLOptionElement[] = [];
    const optionNodeIds: number[] = [];
    const optionLabels: string[] = [];
    const seen = new Set<number>();
    for (const option of optionElements) {
      if (sourceLocalName(option).toLowerCase() !== 'option' ||
        option.ownerDocument !== element.ownerDocument ||
        !element.contains(option) ||
        classifications.get(option)?.category !== 'public-semantic') {
        return undefined;
      }
      let labelText: string;
      if (isSourceSelectLabelElementPublic(option)) {
        labelText = readSourceSelectLabel(option)?.text ?? '';
      } else {
        // Public but for what hides it (D187): a closed box still draws
        // its label; a list box draws no row for it, and the rows it
        // draws are marked as the tab marks them.
        const drawn = readSourceClosedSelectChosenLabel(option);
        if (!drawn) return undefined;
        if (!closedBox) continue;
        labelText = drawn.text;
      }
      const optionNodeId = this.#nodeId(option);
      if (!optionNodeId || seen.has(optionNodeId)) return undefined;
      seen.add(optionNodeId);
      chosenElements.push(option);
      optionNodeIds.push(optionNodeId);
      optionLabels.push(labelText);
    }
    return Object.freeze({
      classification,
      optionElements: Object.freeze(chosenElements),
      optionLabels: Object.freeze(optionLabels),
      optionNodeIds: Object.freeze(optionNodeIds),
      multiple,
      pickerOpen: safelyRead(() => element.matches(':open')) === true,
    });
  }

  #readSelectedLabels(
    selected: readonly HTMLOptionElement[],
    labels: readonly string[],
  ): string | undefined {
    if (selected.length !== labels.length) return undefined;
    return normalizeSemanticText(labels.filter(Boolean).join(', '));
  }

  #classifyElement(
    element: Element,
    secretAncestor: boolean,
    valueBearing: boolean,
  ): ElementClassification {
    const flatTreeSecret = hasSourceCredentialSecretAncestor(
      element,
      this.#classifier,
      this.environment.window,
      this.#scanSecretAncestors,
    );
    const facts = sourceClassificationFacts(
      element,
      this.environment.window,
      secretAncestor || flatTreeSecret,
      valueBearing,
    );
    return Object.freeze({
      category: this.#classifier.classify(element, facts),
      facts,
    });
  }

  /**
   * The number of dots a credential input shows (D91): the length of its
   * value, capped, and nothing else. Only for a credential input the replica
   * draws as its own field (not one inside a credential region, which is
   * opaque) whose value does not already travel. The value itself is read
   * only for its length and never kept.
   */
  #readMaskedCredentialLength(
    element: Element,
    classification: ElementClassification,
  ): number | undefined {
    if (
      classification.category === 'ordinary-form' ||
      classification.category === 'personal' ||
      !isMaskedCredentialInput(classification.facts)
    ) return undefined;
    const parent = safelyRead(() => readSourceFlatTreeElementPath(element)?.[1]);
    if (
      parent &&
      hasSourceCredentialSecretAncestor(
        parent,
        this.#classifier,
        this.environment.window,
        this.#scanSecretAncestors,
      )
    ) return undefined;
    const length = safelyRead(
      () => (element as HTMLInputElement).value.length,
    );
    return typeof length === 'number' && Number.isSafeInteger(length) &&
      length >= 0
      ? Math.min(length, MAX_SEMANTIC_MASKED_LENGTH)
      : undefined;
  }

  #nodeId(node: Node): number | undefined {
    try {
      const nodeId = this.environment.getNodeId(node);
      if (!Number.isSafeInteger(nodeId) || Number(nodeId) <= 0) return undefined;
      // A scan's seal asks the nodes it names again (D164).
      this.#scanNodes?.set(nodeId!, node);
      return nodeId;
    } catch {
      return undefined;
    }
  }

  /**
   * Resolves an `aria-labelledby`/`aria-describedby` id list to the native
   * bridge identities of the referenced nodes, in author order. Ids are
   * resolved only within the element's own tree scope (aria references never
   * cross a shadow boundary), never to the element itself, never to a
   * credential-secret node, and never as text. Returns undefined when the
   * attribute is absent or nothing safe resolves.
   */
  #readAriaRelationshipTargets(
    element: Element,
    relation: SemanticAriaRelation,
    controlNodeId: number,
  ): readonly number[] | undefined {
    const raw = safelyReadAttribute(element, `aria-${relation}`);
    const ids = raw.trim().split(/\s+/u).filter(Boolean);
    if (ids.length === 0) return undefined;
    const root = safelyRead(() => element.getRootNode());
    const lookup = root as Document | ShadowRoot | undefined;
    // A document or a shadow root; a document's `getElementById` may be an
    // image of that name (D207).
    const lookupType = lookup ? sourceNodeType(lookup) : 0;
    if (!lookup || lookupType !== 9 && lookupType !== 11) return undefined;
    const targetNodeIds: number[] = [];
    const seen = new Set<number>();
    for (const id of ids) {
      if (targetNodeIds.length >= MAX_SEMANTIC_ARIA_RELATIONSHIP_TARGETS) break;
      if (!isSafeDomId(id)) continue;
      const ref = safelyRead(() => sourceCall(lookup, 'getElementById', id));
      if (!ref || ref === element) continue;
      if (safelyRead(() => ref.getRootNode()) !== root) continue;
      if (this.#classifyElement(ref, false, false).category === 'secret') continue;
      const refNodeId = this.#nodeId(ref);
      if (!refNodeId || refNodeId === controlNodeId || seen.has(refNodeId)) {
        continue;
      }
      seen.add(refNodeId);
      targetNodeIds.push(refNodeId);
    }
    return targetNodeIds.length > 0 ? Object.freeze(targetNodeIds) : undefined;
  }
}

/**
 * Primes the document-lifetime credential ledger without touching text,
 * values, labels, alt text, or any other content-bearing field.
 */
export function eagerlyClassifySourceDocumentSecrets(
  sourceDocument: Document,
  sourceWindow: Window,
  classifier: StickySourceSecretClassifier = sourceDocumentSecretClassifier(
    sourceDocument,
  ),
): void {
  const root = sourceProperty(sourceDocument, 'documentElement');
  if (!root) return;
  classifySourceSecretScanSlice(
    createSourceSecretScanCursor(root),
    sourceWindow,
    classifier,
  );
}

/**
 * The injection-time scan of the document for the credential ledger, in
 * slices (D163). It goes on after the injection task when the page is too
 * large for one slice; `done` is set, and `finished` resolves, once every
 * node was classified or the whole document was marked secret. Readers
 * that send something wait for it.
 */
export interface SourceDocumentSecretScan {
  readonly done: boolean;
  /** Never rejects. */
  readonly finished: Promise<void>;
}

const FINISHED_SOURCE_DOCUMENT_SECRET_SCAN: SourceDocumentSecretScan =
  Object.freeze({ done: true, finished: Promise.resolve() });

/**
 * `eagerlyClassifySourceDocumentSecrets` in slices (D163). The first slice
 * runs before this returns: a page that fits it is scanned in the caller's
 * task, as before, and the scan it returns is done already.
 *
 * Between slices only the cursor is kept: the lists of children it walks,
 * how far, and whether each lies below a secret (D217). Every slice opens its own walk and
 * secret-ancestor memo and closes them before it yields. What the page does
 * meanwhile is the lifetime observer's (`rememberSourceMutationSecrets`):
 * an added or moved node is classified there, through its subtree; an
 * attribute's old credential value is remembered; and what leaves a secret
 * ancestor is remembered secret. A list the page changed between slices
 * is walked again from its start (`steadySourceChildFrames`); a node
 * taken out of it before the scan reached it is not read until it is put
 * back, when the observer reads it. Over the node budget, or on a throw, the whole document is secret,
 * as in the one-task scan.
 */
export function startSourceDocumentSecretScan(
  sourceDocument: Document,
  sourceWindow: Window,
  classifier: StickySourceSecretClassifier,
  clock: SliceClock,
): SourceDocumentSecretScan {
  const root = sourceProperty(sourceDocument, 'documentElement');
  if (!root) return FINISHED_SOURCE_DOCUMENT_SECRET_SCAN;
  const cursor = createSourceSecretScanCursor(root);
  const expired = (): boolean => clock.expired();
  if (classifySourceSecretScanSlice(cursor, sourceWindow, classifier, { expired })) {
    return FINISHED_SOURCE_DOCUMENT_SECRET_SCAN;
  }
  let done = false;
  const finished = (async (): Promise<void> => {
    try {
      do {
        await clock.next();
      } while (!classifySourceSecretScanSlice(
        cursor,
        sourceWindow,
        classifier,
        { expired },
      ));
    } catch {
      // A turn that cannot be given leaves the scan unfinished: the whole
      // document is secret, as on overflow.
      rememberSourceNodeSecret(root, classifier);
    }
    done = true;
  })();
  return {
    get done() {
      return done;
    },
    finished,
  };
}

/**
 * One list of children a walk of the page reads (D217): a parent's own
 * children, or its shadow root's. The list is the live one, read one node
 * at a time, so a parent of 131,000 children costs no more than one node
 * in the slice that meets it: copying them all onto a stack in one step
 * kept the first slice of the credential scan of such a page at twice its
 * budget, and a unit of the semantic scan's walk as long.
 */
interface SourceChildFrame<T> {
  /** The live list; or, after the page changed it between slices, a copy. */
  readonly list: ArrayLike<Node>;
  /** The node or shadow root whose children they are; none for a walk's root. */
  readonly owner: Node | undefined;
  index: number;
  /** The node the frame gave last, to tell whether the list moved. */
  last: Node | undefined;
  /** What the walk carries down from the owner. */
  readonly context: T;
  /** A copy, which the page's changes do not move. */
  readonly copied: boolean;
}

function rootSourceChildFrame<T>(root: Node, context: T): SourceChildFrame<T> {
  return { list: [root], owner: undefined, index: 0, last: undefined, context, copied: true };
}

/**
 * A walk's live lists, made good for a slice that follows a turn of the
 * page (D217). A list whose last node given is no longer where it was (a
 * node was put in before it or taken out) is copied as the page has it now
 * and read from its start: what it gave already is read once more, which
 * only costs. A node taken out before the walk reached it is not read.
 */
function steadySourceChildFrames<T>(frames: SourceChildFrame<T>[]): void {
  for (let index = 0; index < frames.length; index += 1) {
    const frame = frames[index]!;
    if (frame.copied || !frame.last || !frame.owner) continue;
    if (
      sourceProperty(frame.last, 'parentNode') === frame.owner &&
      frame.list[frame.index - 1] === frame.last
    ) continue;
    frames[index] = {
      list: Array.from(sourceChildNodeList(frame.owner)),
      owner: frame.owner,
      index: 0,
      last: undefined,
      context: frame.context,
      copied: true,
    };
  }
}

/** The next node a walk's frames give, with its context; none when all are read. */
function nextSourceChildNode<T>(
  frames: SourceChildFrame<T>[],
): { readonly node: Node; readonly context: T } | undefined {
  while (frames.length > 0) {
    const frame = frames[frames.length - 1]!;
    // Read by index alone: the length of a live list of 131,000 children is
    // counted at its first read (D219).
    const node = frame.list[frame.index];
    if (!node) {
      frames.pop();
      continue;
    }
    frame.index += 1;
    frame.last = node;
    return { node, context: frame.context };
  }
  return undefined;
}

/**
 * Puts a node's children on the walk, its shadow root's after its own:
 * the own list goes on top (D217).
 */
function pushSourceChildFrames<T>(
  frames: SourceChildFrame<T>[],
  node: Node,
  shadowRoot: ShadowRoot | undefined,
  context: T,
): void {
  if (shadowRoot) pushSourceChildFrame(frames, shadowRoot.childNodes, shadowRoot, context);
  pushSourceChildFrame(frames, sourceChildNodeList(node), node, context);
}

function pushSourceChildFrame<T>(
  frames: SourceChildFrame<T>[],
  list: ArrayLike<Node>,
  owner: Node,
  context: T,
): void {
  if (!list[0]) return;
  frames.push({ list, owner, index: 0, last: undefined, context, copied: false });
}

/** Where a credential scan stands: what is left to visit, and below what. */
interface SourceSecretScanCursor {
  /** Marked secret, with all it holds, when the scan cannot finish. */
  readonly root: Node;
  /** The lists of children it walks; each carries whether it lies below a secret. */
  readonly frames: SourceChildFrame<boolean>[];
  visited: number;
}

function createSourceSecretScanCursor(root: Node): SourceSecretScanCursor {
  return { root, frames: [rootSourceChildFrame(root, false)], visited: 0 };
}

/**
 * Classifies nodes from the cursor until none is left, or `expired` says
 * the slice is over (asked after each node, so a slice always visits one).
 * True when the scan is over: complete, or past the node budget or broken,
 * in which case its root was marked secret.
 */
function classifySourceSecretScanSlice(
  cursor: SourceSecretScanCursor,
  sourceWindow: Window,
  classifier: StickySourceSecretClassifier,
  options: {
    readonly freshRoots?: boolean;
    readonly expired?: () => boolean;
  } = {},
): boolean {
  const { frames } = cursor;
  const secretAncestors = createSourceSecretAncestorMemo();
  const rootWalk = beginSourceShadowRootWalk({ fresh: options.freshRoots });
  try {
    steadySourceChildFrames(frames);
    let first = true;
    while (frames.length > 0 && cursor.visited < MAX_SEMANTIC_SOURCE_NODE_IDENTITIES) {
      if (!first && options.expired?.()) return false;
      first = false;
      const next = nextSourceChildNode(frames);
      if (!next) break;
      const current = { node: next.node, secretAncestor: next.context };
      cursor.visited += 1;
      // Do not short-circuit on inherited secrecy: every visited identity
      // must become sticky before a later move can detach it from the secret
      // ancestor. Flat-tree ancestry and conservative DOM traversal context
      // are both retained.
      const flatTreeSecret = hasSourceCredentialSecretAncestor(
        current.node,
        classifier,
        sourceWindow,
        secretAncestors,
      );
      if (current.secretAncestor && !flatTreeSecret) {
        rememberSourceNodeSecret(current.node, classifier);
      }
      const secret = current.secretAncestor || flatTreeSecret;
      pushSourceChildFrames(
        frames,
        current.node,
        sourceNodeType(current.node) === ELEMENT_NODE
          ? safelyReadShadowRoot(current.node as Element)
          : undefined,
        secret,
      );
    }
  } catch {
    rememberSourceNodeSecret(cursor.root, classifier);
    return true;
  } finally {
    rootWalk.end();
  }
  if (nextSourceChildNode(frames)) rememberSourceNodeSecret(cursor.root, classifier);
  return true;
}

/**
 * MutationObserver supplies old structural facts for same-task transitions.
 * Remember those credential states before any later semantic/base scan can
 * inspect the node in its apparently ordinary state.
 *
 * Only explicit evidence counts: an old password type, credential
 * autocomplete, or inline `-webkit-text-security`. A class or style that
 * changes, even twice in one batch or with content beside it, is not taken as
 * a masking transition any more (D75). Frameworks do that on every focus and
 * input, and on `<body>` when a dialog opens, and the rule then hid whole form
 * rows, or the whole page, for the page's lifetime. So any other attribute
 * change is passed over without reading the element's computed style: an
 * animation inside every shadow root on a page would otherwise pay for one
 * read a change while no panel is open (D125).
 */
export function rememberSourceMutationSecrets(
  records: readonly MutationRecord[],
  sourceWindow: Window,
  classifier: StickySourceSecretClassifier,
  options: {
    /**
     * Read added subtrees in a fresh walk. The document-lifetime observer
     * does; the sessions' observers, which see the same records after it,
     * trust what it has just asked (D125).
     */
    readonly freshRoots?: boolean;
  } = {},
): void {
  const addedRoots: Node[] = [];
  for (const record of records) {
    if (record.type === 'childList') appendAll(addedRoots, record.addedNodes);
  }
  for (const record of records) {
    if (record.type !== 'attributes' || !isElementNode(record.target)) {
      continue;
    }
    const element = record.target;
    const name = record.attributeName?.toLowerCase();
    if (!name) continue;
    const oldValue = record.oldValue ?? '';
    if (
      !SOURCE_EVIDENCE_ATTRIBUTES.has(name) &&
      !(name === 'style' && oldStyleUsedTextSecurity(oldValue))
    ) continue;
    const facts = sourceClassificationFacts(element, sourceWindow, false, false);
    const oldFacts: SourceClassificationFacts = {
      ...facts,
      ...(name === 'type' ? { type: oldValue } : {}),
      ...(name === 'autocomplete' ? { autocomplete: oldValue } : {}),
      ...(name === 'role' ? { role: oldValue } : {}),
      ...(name === 'contenteditable' ? { contentEditable: oldValue } : {}),
      ...(name === 'style' && oldStyleUsedTextSecurity(oldValue)
        ? { computedTextSecurity: 'disc' }
        : {}),
    };
    classifier.classify(element, oldFacts);
  }
  const removalBudget = { visited: 0 };
  for (const record of records) {
    if (
      record.type !== 'childList' ||
      !record.removedNodes ||
      record.removedNodes.length === 0
    ) {
      continue;
    }
    if (!hasSourceCredentialSecretAncestor(
      record.target,
      classifier,
      sourceWindow,
    )) continue;
    for (const removed of record.removedNodes) {
      if (!rememberRemovedSourceSubtreeSecret(
        removed,
        classifier,
        removalBudget,
      )) {
        const documentRoot = sourceDocumentElementForNode(record.target);
        if (documentRoot) rememberSourceNodeSecret(documentRoot, classifier);
        break;
      }
    }
  }
  for (const root of addedRoots) {
    if (sourceNodeType(root) !== ELEMENT_NODE) continue;
    const element = root as Element;
    eagerlyClassifySourceDocumentSubtree(element, sourceWindow, classifier, options);
  }
}

function rememberRemovedSourceSubtreeSecret(
  root: Node,
  classifier: StickySourceSecretClassifier,
  budget: { visited: number },
): boolean {
  const stack: Node[] = [root];
  const seen = new Set<Node>();
  try {
    while (stack.length > 0) {
      const current = stack.pop();
      if (!current) break;
      if (
        seen.has(current) ||
        budget.visited >= MAX_SEMANTIC_SOURCE_NODE_IDENTITIES
      ) {
        rememberSourceNodeSecret(root, classifier);
        return false;
      }
      seen.add(current);
      budget.visited += 1;
      rememberSourceNodeSecret(current, classifier);
      appendAll(stack, sourceChildNodeList(current));
      if (sourceNodeType(current) === ELEMENT_NODE) {
        const shadowRoot = safelyReadShadowRoot(current as Element);
        if (shadowRoot) appendAll(stack, shadowRoot.childNodes);
      }
    }
    return true;
  } catch {
    rememberSourceNodeSecret(root, classifier);
    return false;
  }
}

function rememberSourceNodeSecret(
  node: Node,
  classifier: StickySourceSecretClassifier,
): void {
  classifier.classify(node, {
    tagName: sourceNodeType(node) === TEXT_NODE ? '#text' : '#node',
    secretAncestor: true,
  });
}

function sourceDocumentElementForNode(node: Node): Element | undefined {
  try {
    if (sourceNodeType(node) === 9) {
      return sourceProperty(node as Document, 'documentElement') ?? undefined;
    }
    const document = sourceProperty(node, 'ownerDocument');
    return document ? sourceProperty(document, 'documentElement') ?? undefined : undefined;
  } catch {
    return undefined;
  }
}

/**
 * beforeinput/input/change run synchronously while the page's intermediate
 * computed masking is still observable. Classify only structural/style facts;
 * the event's authored content is never read.
 */
export function rememberSourceEventSecret(
  event: Event,
  sourceWindow: Window,
  classifier: StickySourceSecretClassifier,
): void {
  let candidate: unknown;
  try {
    const path = typeof event.composedPath === 'function'
      ? event.composedPath()
      : [];
    candidate = path.find(isElementNode) ?? event.target;
  } catch {
    try {
      candidate = event.target;
    } catch {
      return;
    }
  }
  if (!isElementNode(candidate)) return;
  hasSourceCredentialSecretAncestor(candidate, classifier, sourceWindow);
}

function isElementNode(value: unknown): value is Element {
  return typeof value === 'object' && value !== null &&
    sourceNodeType(value as Node) === ELEMENT_NODE;
}

/** The attributes an old value of which is credential evidence (D75). */
const SOURCE_EVIDENCE_ATTRIBUTES = new Set([
  'type',
  'autocomplete',
  'role',
  'contenteditable',
]);

/**
 * The attributes `rememberSourceMutationSecrets` reads: those above, and
 * `style` when its old value masked text. An observer that feeds only it
 * can filter its records to these (D125).
 */
export const SOURCE_EVIDENCE_ATTRIBUTE_FILTER: readonly string[] = Object.freeze([
  ...SOURCE_EVIDENCE_ATTRIBUTES,
  'style',
]);

/**
 * Classifies every node of `root`'s subtree, through its shadow roots, for
 * the document-lifetime credential ledger. An added subtree may hold an
 * element read before and given a root since, while it was out of the page:
 * with `freshRoots` each element is asked about its root again (D125).
 */
export function eagerlyClassifySourceDocumentSubtree(
  root: Element,
  sourceWindow: Window,
  classifier: StickySourceSecretClassifier,
  options: { readonly freshRoots?: boolean } = {},
): void {
  classifySourceSecretScanSlice(
    createSourceSecretScanCursor(root),
    sourceWindow,
    classifier,
    { freshRoots: options.freshRoots },
  );
}

function oldStyleUsedTextSecurity(value: string): boolean {
  // Most style changes are animations: a plain search first.
  if (!/text-security/iu.test(value)) return false;
  const match = /(?:^|;)\s*-webkit-text-security\s*:\s*([^;]+)/iu.exec(value);
  return Boolean(match && normalizedToken(match[1]) !== 'none');
}

/**
 * Puts every item of `items` at the end of `target`, one at a time: spread
 * into one call, a list of more than about 125,000 items overflows the
 * stack (D187).
 */
function appendAll<T>(target: T[], items: Iterable<T>): void {
  for (const item of items) target.push(item);
}

function sourceClassificationFacts(
  element: Element,
  sourceWindow: Window,
  secretAncestor: boolean,
  valueBearing: boolean,
): SourceClassificationFacts {
  let computedTextSecurity = '';
  let getComputedStyle: Window['getComputedStyle'] | undefined;
  try {
    const styleApiPresent = 'getComputedStyle' in sourceWindow;
    getComputedStyle = sourceWindow.getComputedStyle;
    if (styleApiPresent && typeof getComputedStyle !== 'function') {
      computedTextSecurity = 'unreadable';
    }
  } catch {
    computedTextSecurity = 'unreadable';
  }
  if (typeof getComputedStyle === 'function') {
    try {
      const style = getComputedStyle.call(sourceWindow, element);
      if (typeof style.getPropertyValue !== 'function') {
        computedTextSecurity = 'unreadable';
      } else {
        const value = style.getPropertyValue('-webkit-text-security');
        computedTextSecurity = typeof value === 'string' ? value : 'unreadable';
      }
    } catch {
      // An installed style API that cannot classify text security fails closed.
      computedTextSecurity = 'unreadable';
    }
  }
  return {
    tagName: sourceLocalName(element).toLowerCase(),
    type: safelyReadAttribute(element, 'type'),
    autocomplete: safelyReadAttribute(element, 'autocomplete'),
    role: safelyReadAttribute(element, 'role'),
    contentEditable: sourceContentEditableFact(
      safelyRead(() => element.getAttribute('contenteditable')),
    ) || (safelyRead(() => sourceElementIsEditorWithoutAttribute(element))
      // An editor the page made without the attribute: its text is editor
      // text, which the mirror withholds, and the panel takes it (D192).
      ? SEMANTIC_PAGE_EDITOR_MARK
      : ''),
    computedTextSecurity,
    secretAncestor,
    valueBearing,
  };
}

/** The typed ARIA states a public widget of this tag and role may carry. */
function semanticAriaStatesFor(
  tagName: string,
  role: string,
): readonly SemanticAriaState[] {
  const states: SemanticAriaState[] = [];
  if (SEMANTIC_ARIA_CHECKED_ROLES.has(role)) states.push('checked');
  if (SEMANTIC_ARIA_SELECTED_ROLES.has(role)) states.push('selected');
  if (SEMANTIC_ARIA_PRESSED_ROLES.has(role) || (role === '' && tagName === 'button')) {
    states.push('pressed');
  }
  if (
    SEMANTIC_ARIA_CURRENT_ROLES.has(role) ||
    (role === '' && SEMANTIC_ARIA_CURRENT_TAGS.has(tagName))
  ) states.push('current');
  if (SEMANTIC_ARIA_RANGE_INDICATOR_ROLES.has(role)) states.push('valuenow');
  if (SEMANTIC_ARIA_RANGE_INPUT_ROLES.has(role)) states.push('valueinput');
  return states;
}

/** Reads one bounded state token; anything else is left unproven. */
function readSemanticAriaStateValue(
  element: Element,
  state: SemanticAriaState,
  role: string,
): string | undefined {
  const raw = safelyReadAttribute(element, semanticAriaStateAttribute(state));
  if (typeof raw !== 'string') return undefined;
  const value = state === 'valuenow' || state === 'valueinput'
    ? raw.trim()
    : normalizedToken(raw);
  if (!isSemanticAriaStateValue(state, value)) return undefined;
  if (value === 'mixed' && state === 'checked' && !SEMANTIC_ARIA_MIXED_ROLES.has(role)) {
    return undefined;
  }
  return value;
}

function readDirectControlLabel(
  element: Element,
  tagName: string,
): string | undefined {
  if (tagName === 'option' || tagName === 'optgroup') {
    return normalizeSemanticText(readSourceSelectLabel(element)?.text);
  }
  for (const attribute of ['aria-label', 'title']) {
    const label = normalizeSemanticText(safelyReadAttribute(element, attribute));
    if (label) return label;
  }
  if (tagName === 'input') {
    const type = normalizedToken(safelyReadAttribute(element, 'type'));
    if (type === 'button' || type === 'submit' || type === 'reset') {
      return normalizeSemanticText(
        safelyRead(() => (element as HTMLInputElement).value),
      );
    }
  }
  return undefined;
}

function readControlValue(element: Element): string | undefined {
  return normalizeSemanticText(
    safelyRead(() => (element as HTMLInputElement | HTMLTextAreaElement).value),
  );
}

function readControlPlaceholder(element: Element): string | undefined {
  return normalizeSemanticText(safelyReadAttribute(element, 'placeholder'));
}

function readTextNode(node: Node): string | undefined {
  return normalizeSemanticText(safelyRead(() => node.nodeValue));
}

/**
 * Any text that is not blank travels as the page has it. Text without a
 * letter or a digit used to be dropped here, to keep it from the translator,
 * and with it went the label itself: an option reading `$`, `★★★` or `--`
 * was a blank row in the mirror's dropdown. The receiver now keeps such text
 * from the translator and shows it (D132).
 */
function normalizeSemanticText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.normalize('NFC').replace(/\s+/gu, ' ').trim();
  if (!text || text.length > MAX_SEMANTIC_SOURCE_TEXT) return undefined;
  return text;
}

function semanticTextFingerprint(value: unknown): string {
  const text = normalizeSemanticText(value);
  if (!text) return 'none';
  let fnv = 0x811c9dc5;
  let djb = 5381;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    fnv = Math.imul(fnv ^ code, 0x01000193) >>> 0;
    djb = (Math.imul(djb, 33) ^ code) >>> 0;
  }
  return `${text.length}:${fnv}:${djb}`;
}

/** A classification token as the channel carries it; see the protocol's bounds. */
function sentSourceToken(value: string | null | undefined, maximum: number): string {
  const token = (value ?? '').replace(/[\u0000-\u001f\u007f]+/gu, ' ').trim();
  return token.length <= maximum ? token : '';
}

function safelyReadAttribute(element: Element, name: string): string {
  return safelyRead(() => element.getAttribute(name)) ?? '';
}

function canonicalAuthoredSelectSize(value: string | null): number | null {
  const normalized = value?.trim() ?? '';
  if (!/^\d{1,10}$/u.test(normalized)) return null;
  const size = Number(normalized);
  return Number.isSafeInteger(size) && size >= 1 &&
    size <= MAX_SEMANTIC_SELECT_SIZE
    ? size
    : null;
}

function safelyRead<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

/**
 * Whether a node is at or under one of `roots`, through the hosts of
 * shadow trees (D217); what each node above was found to be is kept.
 */
function sourceNodesUnderChanges(roots: ReadonlySet<Node>): (node: Node) => boolean {
  const known = new Map<Node, boolean>();
  return (node) => {
    if (roots.size === 0) return false;
    const path: Node[] = [];
    let current: Node | null | undefined = node;
    let under = false;
    for (let depth = 0; current && depth < 4_096; depth += 1) {
      const answer = known.get(current);
      if (answer !== undefined) {
        under = answer;
        break;
      }
      path.push(current);
      if (roots.has(current)) {
        under = true;
        break;
      }
      const at: Node = current;
      const parent = safelyRead(() => sourceProperty(at, 'parentNode') as Node | null);
      current = parent && sourceNodeType(parent) === 11
        ? safelyRead(() => sourceProperty(parent as ShadowRoot, 'host') as Element | null)
        : parent;
      // A node that cannot be followed up is asked.
      if (current === undefined) {
        under = true;
        break;
      }
    }
    for (const step of path) known.set(step, under);
    return under;
  };
}

/** What each container's menu read gave, from a scan's writes and menus (D217). */
function structuralMenuReadsOf(
  writes: ReadonlyMap<Element, KeptStructuralMenuRead['write']>,
  menus: readonly ValidatedStructuralMenu[],
  containers: ReadonlySet<Element>,
): Map<Element, KeptStructuralMenuRead> {
  const byContainer = new Map<Element, ValidatedStructuralMenu>();
  for (const menu of menus) byContainer.set(menu.container, menu);
  const reads = new Map<Element, KeptStructuralMenuRead>();
  for (const container of containers) {
    reads.set(container, Object.freeze({
      write: writes.get(container),
      menu: byContainer.get(container),
    }));
  }
  return reads;
}

/**
 * Every element at or above a changed node, through the hosts of shadow
 * trees (D217): a container among them holds a change.
 */
function sourceElementsAroundChanges(
  sets: readonly ReadonlySet<Node>[],
): WeakSet<Element> {
  const around = new WeakSet<Element>();
  for (const nodes of sets) {
    for (const start of nodes) {
      let current: Node | null | undefined = start;
      for (let depth = 0; current && depth < 4_096; depth += 1) {
        if (sourceNodeType(current) === ELEMENT_NODE) {
          const element = current as Element;
          if (around.has(element)) break;
          around.add(element);
        }
        const node: Node = current;
        const parent = safelyRead(() => sourceProperty(node, 'parentNode') as Node | null);
        current = parent && sourceNodeType(parent) === 11
          ? safelyRead(() => sourceProperty(parent as ShadowRoot, 'host') as Element | null)
          : parent;
      }
    }
  }
  return around;
}

/**
 * Whether a node is, or is the text of, a `<style>` or a `<link>` (D217):
 * a change there may change any sheet of the page.
 */
function holdsSourceStyleSheet(node: Node): boolean {
  const element = sourceNodeType(node) === ELEMENT_NODE
    ? node as Element
    : safelyRead(() => node.parentNode);
  if (!element || sourceNodeType(element) !== ELEMENT_NODE) return false;
  const name = sourceLocalName(element as Element).toLowerCase();
  return name === 'style' || name === 'link';
}

/**
 * The node itself, or for a node inside a shadow tree the host at the top
 * of its trees (D217): a walk from there meets the node, what its host
 * holds and what is slotted around it.
 */
function outermostSourceHost(node: Node): Node {
  let current = node;
  for (let depth = 0; depth < 256; depth += 1) {
    const root = safelyRead(() => sourceCall(current, 'getRootNode') as Node);
    if (!root || sourceNodeType(root) !== 11) return current;
    const host = safelyRead(() => sourceProperty(root as ShadowRoot, 'host') as Element | null);
    if (!host) return current;
    current = host;
  }
  return current;
}

function safelyReadShadowRoot(element: Element): ShadowRoot | undefined {
  try {
    return readSourceShadowRoot(element);
  } catch {
    return undefined;
  }
}

function isSafeDomId(value: string): boolean {
  return value.length >= 1 && value.length <= 256 &&
    !/[\u0000-\u001f\u007f]/u.test(value);
}

function normalizedToken(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function semanticGateAdmits(
  scope: ReplicaReadScope,
  gate: SemanticSourceGate,
  category: SourceEvidenceCategory,
  presentation: SemanticSourcePresentation,
): boolean {
  if (gate === 'controlSemantics' && presentation === 'label') {
    return category === 'public-semantic' || category === 'ordinary-form' ||
      category === 'personal';
  }
  if (gate === 'disclosureContent' && presentation === 'text') {
    return category === 'public-semantic';
  }
  return replicaReadScopeAdmits(scope, category);
}

function isDisclosureActivationController(element: Element): boolean {
  const tagName = sourceLocalName(element).toLowerCase();
  const role = normalizedToken(safelyReadAttribute(element, 'role'));
  if (SEMANTIC_ACTIVATION_ROLES.has(role)) return true;
  if (tagName === 'button' || tagName === 'summary') return true;
  if (tagName === 'a') {
    return Boolean(safelyReadAttribute(element, 'href').trim());
  }
  if (tagName !== 'input') return false;
  const type = normalizedToken(safelyReadAttribute(element, 'type'));
  return type === 'button' || type === 'reset' || type === 'submit';
}

function hasValidPopupSemantics(trigger: Element): boolean {
  const raw = safelyReadAttribute(trigger, 'aria-haspopup').trim();
  if (!raw) return true;
  const popup = normalizedToken(raw);
  return popup === 'true' || SEMANTIC_POPUP_ROLES.has(popup);
}

function popupTargetSemanticsMatch(
  trigger: Element,
  panel: Element,
): boolean {
  let popup = normalizedToken(safelyReadAttribute(trigger, 'aria-haspopup'));
  if (!popup) return true;
  if (popup === 'true') popup = 'menu';
  const panelRole = normalizedToken(safelyReadAttribute(panel, 'role'));
  if (!panelRole) return true;
  return popup === 'dialog'
    ? panelRole === 'dialog' || panelRole === 'alertdialog'
    : panelRole === popup;
}

function disclosurePopupRole(
  trigger: Element,
  panel: Element,
): SemanticDisclosurePopupRole {
  let popup = normalizedToken(safelyReadAttribute(trigger, 'aria-haspopup'));
  if (popup === 'true') popup = 'menu';
  if (SEMANTIC_POPUP_ROLES.has(popup)) {
    return popup as Exclude<SemanticDisclosurePopupRole, 'region'>;
  }
  const panelRole = normalizedToken(safelyReadAttribute(panel, 'role'));
  if (panelRole === 'alertdialog') return 'dialog';
  if (SEMANTIC_POPUP_ROLES.has(panelRole)) {
    return panelRole as Exclude<SemanticDisclosurePopupRole, 'region'>;
  }
  return 'region';
}

function findUniqueElementById(
  elements: readonly Element[],
  root: Node,
  id: string,
): Element | undefined {
  let match: Element | undefined;
  for (const element of elements) {
    if (element.getRootNode() !== root || safelyReadAttribute(element, 'id') !== id) {
      continue;
    }
    if (match) return undefined;
    match = element;
  }
  return match;
}

function isBoundedSafeDisclosurePanel(
  panel: Element,
  classifications: WeakMap<Element, ElementClassification>,
  requireNonEmpty = false,
): boolean {
  const pending: Node[] = [panel];
  const admitted: Node[] = [];
  while (pending.length > 0) {
    if (admitted.length >= MAX_SEMANTIC_DISCLOSURE_SUBTREE_NODES) return false;
    const node = pending.pop();
    if (!node || node.ownerDocument !== panel.ownerDocument) return false;
    admitted.push(node);
    if (sourceNodeType(node) !== ELEMENT_NODE) continue;
    const element = node as Element;
    const classification = classifications.get(element);
    if (
      !classification || classification.category !== 'public-semantic' ||
      disclosureElementCanCarryUserState(element)
    ) return false;
    const children = panelWalkChildren(element);
    if (!children) return false;
    appendAll(pending, children.nodes);
  }
  let textUnits = 0;
  let hasText = false;
  for (const node of admitted) {
    if (sourceNodeType(node) !== TEXT_NODE) continue;
    const value = safelyRead(() => node.nodeValue);
    if (typeof value !== 'string') return false;
    textUnits += value.length;
    if (textUnits * 2 > MAX_SEMANTIC_SOURCE_BATCH_BYTES) return false;
    if (value.trim() !== '') hasText = true;
  }
  return !requireNonEmpty || hasText;
}

/**
 * A menu's panel may hold a field: a search box, a language dropdown (D132).
 * It is refused only for a credential inside it. Nothing more travels for
 * the field than without the menu: its value and its options read under
 * their own settings, and only text beside it is menu text.
 *
 * Since D219 (the owner's D218) a panel of more than 8,192 nodes, or with
 * more text than a batch may carry, is offered cut: the walk goes in the
 * order the page draws (children, the root's, what a slot is assigned) and
 * stops before the node past either bound; what it met is the cut, and the
 * rest is sent as the page has it, untranslated (D223). A credential or a node of another
 * document among what it met still refuses the panel, as does a panel with
 * no text in it. A panel with more text than one record that is not mostly
 * that of links is offered too (it was refused since D134).
 */
function readSafeMenuPanel(
  panel: Element,
  classifications: WeakMap<Element, ElementClassification>,
): { readonly cut?: ReadonlySet<Node> } | undefined {
  const pending: Node[] = [panel];
  const met = new Set<Node>();
  let textUnits = 0;
  let hasText = false;
  let cut = false;
  while (pending.length > 0) {
    const node = pending.pop();
    if (!node || node.ownerDocument !== panel.ownerDocument) return undefined;
    if (met.size >= MAX_SEMANTIC_MENU_PANEL_NODES) {
      cut = true;
      break;
    }
    if (sourceNodeType(node) === TEXT_NODE) {
      const value = safelyRead(() => node.nodeValue);
      if (typeof value !== 'string') return undefined;
      if ((textUnits + value.length) * 2 > MAX_SEMANTIC_SOURCE_BATCH_BYTES) {
        cut = true;
        break;
      }
      textUnits += value.length;
      met.add(node);
      if (value.trim() !== '') hasText = true;
      continue;
    }
    met.add(node);
    if (sourceNodeType(node) !== ELEMENT_NODE) continue;
    const element = node as Element;
    const category = classifications.get(element)?.category;
    if (category === undefined || category === 'secret' || category === 'withheld') {
      return undefined;
    }
    const children = panelWalkChildren(element);
    if (!children) return undefined;
    for (let index = children.nodes.length - 1; index >= 0; index -= 1) {
      pending.push(children.nodes[index]!);
    }
  }
  if (!hasText) return undefined;
  return cut ? { cut: met } : {};
}

/**
 * What a panel's walk goes to under `element`: its children, its root's,
 * and, for a slot, the nodes the slot is assigned, which are drawn in the
 * panel though they are the host's children (D179: slotted text and fields
 * were never seen, so a component's slotted menu was never offered, and a
 * field slotted into a panel was not looked at). Undefined when a slot's
 * nodes cannot be read: the panel is refused.
 */
function panelWalkChildren(
  element: Element,
): { readonly nodes: Node[]; readonly slotted: boolean } | undefined {
  const nodes: Node[] = Array.from(sourceChildNodeList(element));
  const shadowRoot = safelyReadShadowRoot(element);
  if (shadowRoot) appendAll(nodes, shadowRoot.childNodes);
  if (sourceLocalName(element).toLowerCase() !== 'slot') return { nodes, slotted: false };
  const assigned = readSlotAssignedNodes(element);
  if (!assigned) return undefined;
  appendAll(nodes, assigned);
  return { nodes, slotted: assigned.length > 0 };
}

/** The nodes a slot is assigned; undefined when they cannot be read (D179). */
function readSlotAssignedNodes(slot: Element): readonly Node[] | undefined {
  try {
    const read = (slot as Partial<HTMLSlotElement>).assignedNodes;
    if (typeof read !== 'function') return [];
    return [...read.call(slot)];
  } catch {
    return undefined;
  }
}

function isBoundedSafeTabPanel(
  panel: Element,
  classifications: WeakMap<Element, ElementClassification>,
): boolean {
  const pending: Node[] = [panel];
  let visited = 0;
  while (pending.length > 0) {
    const node = pending.pop();
    if (
      !node || ++visited > MAX_SEMANTIC_DISCLOSURE_SUBTREE_NODES ||
      node.ownerDocument !== panel.ownerDocument
    ) return false;
    if (sourceNodeType(node) !== ELEMENT_NODE) continue;
    const element = node as Element;
    const classification = classifications.get(element);
    if (
      !classification || classification.category !== 'public-semantic' ||
      disclosureElementCanCarryUserState(element)
    ) return false;
    const children = panelWalkChildren(element);
    if (!children) return false;
    appendAll(pending, children.nodes);
  }
  return true;
}

function disclosureElementCanCarryUserState(element: Element): boolean {
  const tagName = sourceLocalName(element).toLowerCase();
  if (
    tagName === 'input' || tagName === 'textarea' || tagName === 'select' ||
    tagName === 'option' || tagName === 'output'
  ) return true;
  const facts = sourceClassificationFacts(
    element,
    sourceProperty(element.ownerDocument, 'defaultView') ?? (globalThis as unknown as Window),
    false,
    true,
  );
  // `contenteditable="false"` says the element is not an editor, not that
  // a person can put state into it. Counting it as such withheld the whole
  // panel a rich-text toolbar sits in; the receiver excludes it the same
  // way (`isTransportedEditableState`).
  const contentEditable = facts.contentEditable?.trim().toLowerCase() ?? '';
  return (contentEditable !== '' && contentEditable !== 'false') ||
    facts.role?.trim().toLowerCase().split(/\s+/u).some(
      (role) => role === 'textbox' || role === 'searchbox' ||
        role === 'combobox' || role === 'listbox',
    ) === true;
}

function isExplicitlyHidden(element: Element): boolean {
  return element.hasAttribute('hidden') ||
    normalizedToken(safelyReadAttribute(element, 'aria-hidden')) === 'true';
}

/**
 * A structural menu trigger may carry its own `aria-expanded` as a plain
 * true/false (freee's header buttons do, with `aria-haspopup="menu"` and the
 * menu as their sibling); without `aria-controls` no ARIA relation proves the
 * menu, so the container shape does. A malformed or unreadable value fails
 * closed.
 */
function hasPlainStructuralMenuExpandedState(trigger: Element): boolean {
  const expanded = safelyRead(() => trigger.getAttribute('aria-expanded'));
  if (expanded === null) return true;
  const token = normalizedToken(expanded);
  return token === 'true' || token === 'false';
}

/**
 * Every node a proof names by its bridge id (D164: the seal asks each): each
 * own field named `nodeId` or `…NodeId`, and each number of a `…NodeIds`
 * list. Read by the protocol's naming, not from a list kept by hand, so a
 * proof given another node is sealed without a change here.
 */
export function semanticSourceProofNodeIds(proof: SemanticSourceProof): number[] {
  const nodeIds: number[] = [];
  for (const [key, value] of Object.entries(proof)) {
    if (key === 'nodeId' || key.endsWith('NodeId')) {
      if (typeof value === 'number' && Number.isFinite(value)) nodeIds.push(value);
    } else if (key.endsWith('NodeIds') && Array.isArray(value)) {
      for (const nodeId of value) {
        if (typeof nodeId === 'number' && Number.isFinite(nodeId)) nodeIds.push(nodeId);
      }
    }
  }
  return nodeIds;
}

function postedSemanticSourceState(
  scan: SemanticSourceScan,
): PostedSemanticSourceState {
  const recordRevisions = new Map<number, number>();
  for (const record of scan.records) {
    recordRevisions.set(record.recordId, record.nodeRevision);
  }
  const proofOrder = scan.proofs.map(semanticSourceProofIdentity);
  const proofRevisions = new Map<string, number>();
  scan.proofs.forEach((proof, index) => {
    proofRevisions.set(proofOrder[index]!, proof.revision);
  });
  return Object.freeze({
    recordOrder: Object.freeze(scan.records.map((record) => record.recordId)),
    recordRevisions,
    proofOrder: Object.freeze(proofOrder),
    proofRevisions,
  });
}

function semanticSourceScanSignature(scan: SemanticSourceScan): string {
  return [
    scan.records.map((record) => `${record.recordId}:${record.nodeRevision}`)
      .join(','),
    scan.proofs.map((proof) =>
      `${semanticSourceProofIdentity(proof)}:${proof.revision}`).join(','),
  ].join('|');
}

/** The sessions of each document that hear of a change of its sheets (D179). */
const STYLE_SHEET_LISTENERS = new WeakMap<Document, Set<() => void>>();

function listenForStyleSheetChanges(
  document: Document,
  listener: () => void,
): () => void {
  let listeners = STYLE_SHEET_LISTENERS.get(document);
  if (!listeners) STYLE_SHEET_LISTENERS.set(document, listeners = new Set());
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Tells the semantic sessions of `document` that a sheet's rules changed
 * with no change of the DOM (`insertRule`, `replaceSync`, a sheet adopted),
 * as the page reader's style poll finds (D179). Each scans once a while
 * later, if its last scan asked whether the tab shows a field or an editor,
 * as after a resize: such a rule may show one, or hide it.
 */
export function noteSemanticSourceStyleSheetChange(document: Document): void {
  for (const listener of [...STYLE_SHEET_LISTENERS.get(document) ?? []]) {
    try {
      listener();
    } catch {
      // One session's failure is its own.
    }
  }
}
