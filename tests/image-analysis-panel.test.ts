import { parseHTML } from 'linkedom';
import { describe, expect, it, vi } from 'vitest';

import {
  ImageAnalysisPanel,
  imageReadingMethodName,
  imageScanPolicyName,
  type ImageAnalysisPanelView,
} from '../entrypoints/sidepanel/image-analysis-panel';
import type { SimulEdition } from '../lib/edition';
import type { ImageTextProviderId } from '../lib/ocr/known-provider-ids';

const COMPILED: readonly ImageTextProviderId[] = ['chrome-text-detector', 'tesseract'];

function setup(
  initial: Partial<ImageAnalysisPanelView> = {},
  edition: SimulEdition = 'dev',
) {
  const { document, window } = parseHTML(
    '<html><body><div id="host"></div><div id="confidence"></div></body></html>',
  );
  let view: ImageAnalysisPanelView = {
    imageTranslationEnabled: false,
    imageCaptureAccess: 'granted',
    permissionInFlight: false,
    imageTextProviderOrder: ['chrome-text-detector', 'tesseract'],
    disabledImageTextProviderIds: [],
    imageReadingMethodOrder: ['accessibility-text', 'chrome-text-detector', 'tesseract'],
    disabledImageReadingMethodIds: [],
    imageAltTextFallback: true,
    ocrMinimumConfidence: 0.65,
    imageScanPolicy: 'visible-only',
    skipSmallImages: true,
    usePromptForImageLanguage: false,
    usePromptForImageText: false,
    providerRuntimeStatuses: new Map([
      ['chrome-text-detector', 'checking'],
    ]),
    usablePixelProviderCount: 1,
    ...initial,
  };
  const commitPatch = vi.fn(async () => undefined);
  const changeImageTranslationEnabled = vi.fn(async () => undefined);
  // A mutable dictionary so a test can simulate a pure language switch.
  const translations = new Map<string, string>();
  const panel = new ImageAnalysisPanel({
    document: document as unknown as Document,
    host: document.getElementById('host') as unknown as HTMLElement,
    capabilities: { promptImageLanguage: true, promptImageText: false },
    compiledProviderOrder: (order, disabled = []) =>
      order.filter((id) => COMPILED.includes(id) && !disabled.includes(id)),
    hasCompiledCapability: () => true,
    readView: () => view,
    setUiText: (element, english) => {
      element.dataset.uiLabel = english;
      element.textContent = english;
    },
    setUiAttr: (element: HTMLElement, attribute: string, english: string) => {
      element.setAttribute(attribute, english);
    },
    localizeUi: (english: string) => translations.get(english) ?? english,
    localizeTemplate: (frame: string, ...args: readonly (string | number)[]) =>
      (translations.get(frame) ?? frame).replace(/\{(\d+)\}/g, (whole, index: string) =>
        args[Number(index)] === undefined ? whole : String(args[Number(index)])),
    changeImageTranslationEnabled,
    commitPatch,
    edition,
    confidenceHost: document.getElementById('confidence') as unknown as HTMLElement,
  });
  return {
    document,
    window,
    panel,
    commitPatch,
    changeImageTranslationEnabled,
    translations,
    setView: (next: Partial<ImageAnalysisPanelView>) => {
      view = { ...view, ...next };
    },
  };
}

describe('ImageAnalysisPanel', () => {
  it('renders the section once and keeps the same nodes while nothing changed', () => {
    const { document, panel } = setup();
    panel.initialize();
    const root = panel.root!;
    expect(document.querySelector('.image-analysis-settings')).toBe(root);
    expect(root.querySelectorAll('.ocr-provider-order li')).toHaveLength(3);
    const firstHeading = root.querySelector('h3');

    panel.render();
    expect(root.querySelector('h3')).toBe(firstHeading);
  });

  it('rebuilds when the view changes and keeps the diagnostics disclosure open', () => {
    const { panel, setView } = setup();
    panel.initialize();
    const root = panel.root!;
    const details = root.querySelector<HTMLDetailsElement>('details.image-diagnostics')!;
    details.open = true;
    const before = root.querySelector('h3');

    setView({ imageTranslationEnabled: true, imageCaptureAccess: 'missing' });
    panel.render();

    expect(root.querySelector('h3')).not.toBe(before);
    expect(root.querySelector<HTMLDetailsElement>('details.image-diagnostics')?.open).toBe(true);
    expect(root.querySelector('.image-access-grant')).not.toBeNull();
    expect(root.querySelector('.microcopy')?.textContent).toContain('Grant image access only');

    // With alt text off, nothing works without image access (D250).
    setView({ disabledImageReadingMethodIds: ['accessibility-text'] });
    panel.render();
    expect(root.querySelector('.microcopy')?.textContent).toContain('must have image access');
    setView({ disabledImageReadingMethodIds: [] });

    // Without a usable pixel provider there is nothing to grant access for.
    setView({ usablePixelProviderCount: 0 });
    panel.render();
    expect(root.querySelector('.image-access-grant')).toBeNull();
    expect(root.querySelector('.microcopy')?.textContent).toContain('On by default');
  });

  it('toggles image translation and requests pixel access from the grant button', () => {
    const { window, panel, changeImageTranslationEnabled } = setup({
      imageTranslationEnabled: true,
      imageCaptureAccess: 'missing',
    });
    panel.initialize();
    const root = panel.root!;
    root.querySelector<HTMLButtonElement>('.image-access-grant')!
      .dispatchEvent(new window.Event('click'));
    expect(changeImageTranslationEnabled).toHaveBeenCalledWith(true, true);

    const toggle = root.querySelector<HTMLInputElement>('.image-prompt-toggle input')!;
    toggle.checked = false;
    toggle.dispatchEvent(new window.Event('change'));
    expect(changeImageTranslationEnabled).toHaveBeenCalledWith(false);
  });

  it('renders the confidence slider in five-percent steps and saves a listed value', () => {
    const { window, panel, commitPatch } = setup();
    panel.initialize();
    const root = panel.root!;
    const input = root.querySelector<HTMLInputElement>('#ocr-minimum-confidence')!;
    expect(input.type).toBe('range');
    expect([input.min, input.max, input.step]).toEqual(['25', '95', '5']);
    expect(input.value).toBe('65');
    expect(input.getAttribute('aria-describedby')).toBe('ocr-minimum-confidence-help');
    expect(root.querySelector('#ocr-minimum-confidence-help')).not.toBeNull();
    const output = root.querySelector<HTMLOutputElement>('.ocr-confidence-row output')!;
    expect(output.value).toBe('65%');

    input.value = '80';
    input.dispatchEvent(new window.Event('input'));
    expect(output.value).toBe('80%');
    input.dispatchEvent(new window.Event('change'));
    expect(commitPatch).toHaveBeenCalledWith({ ocrMinimumConfidence: 0.8 });

    input.value = '82';
    input.dispatchEvent(new window.Event('change'));
    expect(commitPatch).toHaveBeenCalledTimes(1);
  });

  it('lists every reading method with its status, toggles them, and reorders in saved order', () => {
    const { window, panel, commitPatch, setView } = setup({
      imageReadingMethodOrder: ['accessibility-text', 'transformers', 'chrome-text-detector', 'tesseract'],
      providerRuntimeStatuses: new Map([
        ['chrome-text-detector', { status: 'unavailable', providerId: 'chrome-text-detector', reason: 'api-missing' }],
      ]),
    });
    panel.initialize();
    const root = panel.root!;
    const items = [...root.querySelectorAll('.ocr-provider-order li')];
    // The uncompiled transformers method is hidden; accessibility text stays.
    expect(items.map((item) => item.querySelector('label span')?.textContent)).toEqual([
      'Accessibility text (aria-label / alt)',
      'Chrome TextDetector (platform)',
      'Tesseract.js (local)',
    ]);
    expect(items[0]?.querySelector('.ocr-provider-status')?.textContent).toBe('No pixels');
    const detectorStatus = items[1]?.querySelector('.ocr-provider-status');
    expect(detectorStatus?.textContent).toBe('Not available');
    expect(detectorStatus?.getAttribute('title')).toContain('does not expose');
    expect(items[2]?.querySelector('.ocr-provider-status')).toBeNull();

    const detectorToggle = items[1]!.querySelector<HTMLInputElement>('input')!;
    expect(detectorToggle.getAttribute('aria-label')).toBe('Disable Chrome TextDetector (platform)');
    detectorToggle.checked = false;
    detectorToggle.dispatchEvent(new window.Event('change'));
    expect(commitPatch).toHaveBeenCalledWith({
      disabledImageReadingMethodIds: ['chrome-text-detector'],
    });

    const buttons = items[1]!.querySelectorAll<HTMLButtonElement>('.ocr-order-buttons button');
    expect(buttons[0]?.disabled).toBe(false);
    buttons[1]!.dispatchEvent(new window.Event('click'));
    expect(commitPatch).toHaveBeenLastCalledWith({
      imageReadingMethodOrder: ['accessibility-text', 'transformers', 'tesseract', 'chrome-text-detector'],
    });
    expect(items[0]!.querySelectorAll<HTMLButtonElement>('.ocr-order-buttons button')[0]?.disabled)
      .toBe(true);

    setView({
      disabledImageReadingMethodIds: ['chrome-text-detector'],
      providerRuntimeStatuses: new Map([['chrome-text-detector', 'checking']]),
    });
    panel.render();
    const rerendered = [...root.querySelectorAll('.ocr-provider-order li')];
    expect(rerendered[1]?.querySelector('input')?.getAttribute('aria-label'))
      .toBe('Enable Chrome TextDetector (platform)');
    expect(rerendered[1]?.querySelector('.ocr-provider-status')?.textContent).toBe('Checking…');
  });

  it('notes platform providers and a fully paused OCR set', () => {
    const { panel, setView } = setup();
    panel.initialize();
    const root = panel.root!;
    const notes = () => [...root.querySelectorAll('p.microcopy')].map((p) => p.textContent);
    expect(notes().some((text) => text?.startsWith('Chrome TextDetector is experimental'))).toBe(true);
    expect(notes().some((text) => text?.startsWith('Tesseract.js runs on this device'))).toBe(true);
    expect(root.querySelector('.ocr-provider-paused')).toBeNull();

    setView({ disabledImageTextProviderIds: ['chrome-text-detector', 'tesseract'] });
    panel.render();
    expect(root.querySelector('.ocr-provider-paused')?.textContent)
      .toBe('OCR is paused because all compiled providers are off.');
  });

  it('saves scan policy, small-image and Prompt changes from their controls', () => {
    const { window, panel, commitPatch } = setup();
    panel.initialize();
    const root = panel.root!;
    const policy = root.querySelector<HTMLSelectElement>('.settings-grid select')!;
    expect(policy.querySelector('option[selected]')?.getAttribute('value')).toBe('visible-only');
    Object.defineProperty(policy, 'value', { configurable: true, value: 'eager-all' });
    policy.dispatchEvent(new window.Event('change'));
    expect(commitPatch).toHaveBeenCalledWith({ imageScanPolicy: 'eager-all' });

    const small = root.querySelector<HTMLInputElement>('.settings-grid .check-label input')!;
    small.checked = false;
    small.dispatchEvent(new window.Event('change'));
    expect(commitPatch).toHaveBeenCalledWith({ skipSmallImages: false });

    const prompt = [...root.querySelectorAll<HTMLInputElement>('.image-prompt-toggle input')].at(-1)!;
    prompt.checked = true;
    prompt.dispatchEvent(new window.Event('change'));
    expect(commitPatch).toHaveBeenCalledWith({ usePromptForImageLanguage: true });
  });

  it('shows recorded diagnostics only while the disclosure is open and clears them', () => {
    const { window, panel } = setup();
    panel.initialize();
    const root = panel.root!;
    const details = root.querySelector<HTMLDetailsElement>('details.image-diagnostics')!;
    const output = root.querySelector('output.image-diagnostics-output')!;
    // Closed disclosure: the log is not rendered until it opens.
    expect(output.textContent).toBe('');
    details.open = true;
    details.dispatchEvent(new window.Event('toggle'));
    expect(output.textContent).toContain('No OCR activity');

    details.open = false;
    panel.recordDiagnostic('image-discovered');
    expect(output.textContent).toContain('No OCR activity');
    details.open = true;
    details.dispatchEvent(new window.Event('toggle'));
    expect(output.textContent).toContain('image discovered');

    root.querySelector<HTMLButtonElement>('.image-diagnostics-clear')!
      .dispatchEvent(new window.Event('click'));
    expect(output.textContent).toContain('No OCR activity');
    expect(panel.diagnostics.entries).toHaveLength(0);
  });

  it('re-localizes the diagnostics empty-state on a pure language switch (F2)', () => {
    const { window, panel, translations } = setup();
    panel.initialize();
    const root = panel.root!;
    const details = root.querySelector<HTMLDetailsElement>('details.image-diagnostics')!;
    const output = root.querySelector('output.image-diagnostics-output')!;
    details.open = true;
    details.dispatchEvent(new window.Event('toggle'));
    expect(output.textContent).toBe('No OCR activity in this panel yet.');

    // The empty-state is written imperatively, so only relocalize() re-drives it;
    // render() is guarded by the view key and does not re-run on a language flip.
    translations.set(
      'No OCR activity in this panel yet.',
      'Aún no hay actividad de OCR en esta vista.',
    );
    panel.relocalize();
    expect(output.textContent).toBe('Aún no hay actividad de OCR en esta vista.');
  });

  it('re-localizes the templated method-toggle aria-labels on a pure language switch', () => {
    const { panel, translations } = setup({
      disabledImageReadingMethodIds: ['tesseract'],
    });
    panel.initialize();
    const root = panel.root!;
    const toggles = [...root.querySelectorAll<HTMLInputElement>('.ocr-provider-toggle input')];
    expect(toggles.map((toggle) => toggle.getAttribute('aria-label'))).toEqual([
      'Disable Accessibility text (aria-label / alt)',
      'Disable Chrome TextDetector (platform)',
      'Enable Tesseract.js (local)',
    ]);

    // The aria-label is a filled template written with localizeTemplate, not a
    // data-ui marker, and the list is guarded by the render key; only
    // relocalize() re-drives it after a To-language change.
    translations.set('Disable {0}', 'Desactivar {0}');
    translations.set('Enable {0}', 'Activar {0}');
    translations.set('Accessibility text (aria-label / alt)', 'Texto de accesibilidad (aria-label / alt)');
    panel.relocalize();
    expect(toggles.map((toggle) => toggle.getAttribute('aria-label'))).toEqual([
      'Desactivar Texto de accesibilidad (aria-label / alt)',
      'Desactivar Chrome TextDetector (platform)',
      'Activar Tesseract.js (local)',
    ]);
    // Same nodes: relocalize() must not rebuild the list under the user's focus.
    expect([...root.querySelectorAll('.ocr-provider-toggle input')]).toEqual(toggles);
  });

  it('renders nothing without a compiled image-analysis capability', () => {
    const { document } = parseHTML('<html><body><div id="host"></div></body></html>');
    const panel = new ImageAnalysisPanel({
      document: document as unknown as Document,
      host: document.getElementById('host') as unknown as HTMLElement,
      capabilities: { promptImageLanguage: false, promptImageText: false },
      compiledProviderOrder: () => [],
      hasCompiledCapability: () => false,
      readView: () => {
        throw new Error('should not read the view');
      },
      setUiText: () => undefined,
      setUiAttr: () => undefined,
      localizeUi: (english: string) => english,
      localizeTemplate: (frame: string) => frame,
      changeImageTranslationEnabled: async () => undefined,
      commitPatch: async () => undefined,
    });
    panel.initialize();
    expect(panel.root).toBeUndefined();
    expect(document.getElementById('host')?.childElementCount).toBe(0);
    panel.recordDiagnostic('image-discovered');
    expect(panel.diagnostics.entries).toHaveLength(1);
  });

  it('names methods and scan policies', () => {
    expect(imageReadingMethodName('accessibility-text')).toBe('Accessibility text (aria-label / alt)');
    expect(imageReadingMethodName('tesseract')).toBe('Tesseract.js (local)');
    expect(imageScanPolicyName('visible-only')).toBe('Only when visible');
    expect(imageScanPolicyName('eager-all')).toBe('Everything immediately');
    expect(imageScanPolicyName('visible-first-background-prescan')).toBe('Visible first, then background');
  });
});

describe('the alt text switch (D248)', () => {
  const altSwitch = (root: HTMLElement) => [...root.querySelectorAll<HTMLLabelElement>('label')]
    .find((label) => label.textContent === 'Translate alt text when an image has no text')!;

  it('is on by default, says what alt text is, and saves the setting in the dev edition', () => {
    const { window, panel, commitPatch, setView } = setup({
      imageReadingMethodOrder: ['accessibility-text', 'chrome-text-detector', 'tesseract'],
      disabledImageReadingMethodIds: ['chrome-text-detector'],
    });
    panel.initialize();
    const root = panel.root!;
    const label = altSwitch(root);
    expect(label.getAttribute('title')).toContain('description that a page gives for an image');
    const input = label.querySelector('input')!;
    expect(input.checked).toBe(true);
    input.checked = false;
    input.dispatchEvent(new window.Event('change'));
    // The setting owns alt text; the list keeps only the other methods.
    expect(commitPatch).toHaveBeenLastCalledWith({
      imageAltTextFallback: false,
      disabledImageReadingMethodIds: ['chrome-text-detector'],
    });

    // Off by the setting: the switch and the method row show it off, and
    // another row's change does not write alt text into the list.
    setView({
      imageAltTextFallback: false,
      disabledImageReadingMethodIds: ['accessibility-text', 'chrome-text-detector'],
    });
    panel.render();
    expect(altSwitch(root).querySelector('input')!.checked).toBe(false);
    const rows = [...root.querySelectorAll('.ocr-provider-order li')];
    expect(rows[0]!.querySelector<HTMLInputElement>('input')!.checked).toBe(false);
    const tesseract = rows[2]!.querySelector<HTMLInputElement>('input')!;
    tesseract.checked = false;
    tesseract.dispatchEvent(new window.Event('change'));
    expect(commitPatch).toHaveBeenLastCalledWith({
      disabledImageReadingMethodIds: ['chrome-text-detector', 'tesseract'],
    });
    // The alt text row turns the same setting back on.
    const altRow = rows[0]!.querySelector<HTMLInputElement>('input')!;
    altRow.checked = true;
    altRow.dispatchEvent(new window.Event('change'));
    expect(commitPatch).toHaveBeenLastCalledWith({
      imageAltTextFallback: true,
      disabledImageReadingMethodIds: ['chrome-text-detector'],
    });
  });

  it('saves only the setting in the public edition, whose method list is fixed', () => {
    const { window, panel, commitPatch } = setup({}, 'public');
    panel.initialize();
    const input = altSwitch(panel.root!).querySelector('input')!;
    input.checked = false;
    input.dispatchEvent(new window.Event('change'));
    expect(commitPatch).toHaveBeenCalledWith({ imageAltTextFallback: false });
  });
});

describe('ImageAnalysisPanel in the public edition', () => {
  it('shows only the switch, the alt text switch and the access grant, with the confidence under Advanced', () => {
    const { document, panel, setView } = setup({}, 'public');
    panel.initialize();
    const root = panel.root!;
    const confidence = document.getElementById('confidence')!;

    expect(root.querySelectorAll('input[type="checkbox"]')).toHaveLength(2);
    expect(root.querySelector('.ocr-provider-order')).toBeNull();
    expect(root.querySelector('select')).toBeNull();
    expect(root.querySelector('details.image-diagnostics')).toBeNull();
    expect(root.querySelector('#ocr-minimum-confidence')).toBeNull();
    expect(confidence.querySelectorAll('#ocr-minimum-confidence')).toHaveLength(1);
    const labels = [...root.querySelectorAll<HTMLElement>('[data-ui-label]')]
      .map((element) => element.dataset.uiLabel);
    expect(labels.some((label) => label?.includes('Prompt'))).toBe(false);

    setView({ imageTranslationEnabled: true, imageCaptureAccess: 'missing' });
    panel.render();
    expect(root.querySelector('.image-access-grant')).not.toBeNull();
    expect(confidence.querySelectorAll('#ocr-minimum-confidence')).toHaveLength(1);
  });

  it('keeps no diagnostics, since it has no view of them', () => {
    const { panel } = setup({}, 'public');
    panel.initialize();

    panel.recordDiagnostic('image-discovered');

    expect(panel.diagnostics.entries).toEqual([]);
  });

  it('keeps every image option in the dev edition', () => {
    const { document, panel } = setup({}, 'dev');
    panel.initialize();
    const root = panel.root!;

    expect(root.querySelector('.ocr-provider-order')).not.toBeNull();
    expect(root.querySelector('select')).not.toBeNull();
    expect(root.querySelector('details.image-diagnostics')).not.toBeNull();
    expect(root.querySelector('#ocr-minimum-confidence')).not.toBeNull();
    expect(document.getElementById('confidence')?.childElementCount).toBe(0);
  });
});
