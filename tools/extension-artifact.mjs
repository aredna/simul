import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  access,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { parse } from 'acorn';
import { parseHTML } from 'linkedom';

export const APPROVED_PERMISSIONS = Object.freeze([
  'activeTab',
  'scripting',
  'sidePanel',
  'storage',
]);
export const APPROVED_OCR_PERMISSIONS = Object.freeze([
  ...APPROVED_PERMISSIONS,
  'offscreen',
]);
// Required whenever a packaged Wasm runtime ships (pdf.js in every build,
// Tesseract in OCR builds); Chrome's default CSP applies otherwise.
export const APPROVED_EXTENSION_PAGE_CSP =
  "script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; object-src 'none'; base-uri 'none'; " +
  "require-trusted-types-for 'script'; trusted-types simul-mirror-shell default;";
export const MAX_UNPACKED_ARTIFACT_BYTES = 42 * 1024 * 1024;
// Every site from install (D166); before, the same access was optional.
export const APPROVED_HOST_PERMISSIONS = Object.freeze([
  '<all_urls>',
]);
// The first Chrome with sidePanel.close() (D176).
export const MINIMUM_CHROME_VERSION = 141;
/**
 * Two editions are built from one source (lib/edition.ts): the public one in
 * dist/chrome-unpacked (release zips, Chrome Web Store) and the owner's dev
 * one, with every option, in dist/chrome-dev.
 */
export const ARTIFACT_EDITIONS = Object.freeze(['public', 'dev']);
export const ARTIFACT_EDITION_DIRECTORIES = Object.freeze({
  public: 'chrome-unpacked',
  dev: 'chrome-dev',
});
/** The dev edition's version_name ends with this visible marker. */
export const DEV_EDITION_VERSION_SUFFIX = ' dev';
/**
 * Text the public edition must not carry anywhere: the testing switch that
 * turns every privacy filter off is not reachable in it at all.
 */
export const PUBLIC_EDITION_FORBIDDEN_MARKERS = Object.freeze([
  'mirror-show-everything',
  'Show everything (testing)',
]);
export const REQUIRED_ICON_SIZES = Object.freeze([16, 32, 48, 128]);
export const REQUIRED_UNLISTED_BUNDLES = Object.freeze([
  'page-mirror.js',
  'pdf-viewer-bridge.js',
]);
export const FORBIDDEN_LEGACY_REPLICA_BUNDLES = Object.freeze([
  'page-live-observer.js',
  'page-snapshot.js',
]);
export const REQUIRED_RELEASE_LEGAL_FILES = Object.freeze([
  { artifactPath: 'LICENSE', sourcePath: 'LICENSE' },
  {
    artifactPath: 'THIRD_PARTY_NOTICES.md',
    sourcePath: 'THIRD_PARTY_NOTICES.md',
  },
]);
export const REQUIRED_REPLICA_RUNTIME_MARKERS = Object.freeze([
  'simul:html-mirror-v2:',
  'isolated-html-v1',
]);
export const REQUIRED_ISOLATED_SANDBOX_MARKERS = Object.freeze([
  'simul-isolated-shell',
  'allow-same-origin',
  "script-src 'none'",
  "connect-src 'none'",
]);
export const FORBIDDEN_OCR_FOUNDATION_DEPENDENCIES = Object.freeze([
  '@huggingface/transformers',
  '@xenova/transformers',
  'opencv.js',
]);
export const APPROVED_OCR_PACKAGE_LOCK_METADATA = Object.freeze({
  'tesseract.js': Object.freeze({
    version: '7.0.0',
    resolved:
      'https://registry.npmjs.org/tesseract.js/-/tesseract.js-7.0.0.tgz',
    integrity:
      'sha512-exPBkd+z+wM1BuMkx/Bjv43OeLBxhL5kKWsz/9JY+DXcXdiBjiAch0V49QR3oAJqCaL5qURE0vx9Eo+G5YE7mA==',
  }),
  'tesseract.js-core': Object.freeze({
    version: '7.0.0',
    resolved:
      'https://registry.npmjs.org/tesseract.js-core/-/tesseract.js-core-7.0.0.tgz',
    integrity:
      'sha512-WnNH518NzmbSq9zgTPeoF8c+xmilS8rFIl1YKbk/ptuuc7p6cLNELNuPAzcmsYw450ca6bLa8j3t0VAtq435Vw==',
  }),
});
export const APPROVED_OCR_PROVIDER_DEPENDENCIES = Object.freeze({
  'tesseract.js': APPROVED_OCR_PACKAGE_LOCK_METADATA['tesseract.js'].version,
  'tesseract.js-core':
    APPROVED_OCR_PACKAGE_LOCK_METADATA['tesseract.js-core'].version,
});
export const APPROVED_TESSDATA_FAST_COMMIT =
  '87416418657359cb625c412a48b6e1d6d41c29bd';
export const APPROVED_TESSERACT_LANGUAGE_CODES = Object.freeze([
  'eng',
  'spa',
  'fra',
  'deu',
  'por',
  'ita',
  'vie',
  'jpn',
  'jpn_vert',
  'kor',
  'chi_sim',
  'chi_tra',
  'rus',
  'ukr',
  'ara',
  'heb',
  'hin',
  'mar',
  'ben',
  'kan',
  'tam',
  'tel',
]);
export const APPROVED_TESSERACT_TRAINEDDATA_CODES = Object.freeze([
  'ara',
  'ben',
  'chi_sim',
  'chi_tra',
  'deu',
  'eng',
  'fra',
  'heb',
  'hin',
  'ita',
  'jpn_vert',
  'jpn',
  'kan',
  'kor',
  'mar',
  'por',
  'rus',
  'spa',
  'tam',
  'tel',
  'ukr',
  'vie',
]);
export const APPROVED_TESSERACT_CORE_PATHS = Object.freeze([
  'core/tesseract-core-lstm.wasm.js',
  'core/tesseract-core-relaxedsimd-lstm.wasm.js',
  'core/tesseract-core-simd-lstm.wasm.js',
]);
export const APPROVED_TESSERACT_WORKER_PATH = 'worker/worker.min.js';
/** Simul's worker entry: a Trusted Types policy, then worker.min.js (D161). */
export const APPROVED_TESSERACT_WORKER_ENTRY_PATH = 'worker/simul-worker.js';
export const APPROVED_TESSERACT_LICENSE_PATHS = Object.freeze([
  'licenses/CORE_THIRD_PARTY_NOTICES.txt',
  'licenses/TESSDATA_FAST_APACHE-2.0.txt',
  'licenses/TESSERACT_CORE_APACHE-2.0.txt',
  'licenses/TESSERACT_JS_APACHE-2.0.txt',
  'licenses/WORKER_THIRD_PARTY.txt',
]);
export const REQUIRED_OCR_HOST_RUNTIME_MARKERS = Object.freeze([
  'simul:ocr-v1:run',
]);
export const REQUIRED_TEXT_DETECTOR_RUNTIME_MARKERS = Object.freeze([
  'simul-chrome-text-detector-offscreen-v1',
]);
export const REQUIRED_TESSERACT_RUNTIME_MARKERS = Object.freeze([
  'tesseract.js-7.0.0',
  '/ocr/tesseract/worker/simul-worker.js',
  '/ocr/tesseract/core',
  '/ocr/tesseract/lang',
]);
export const REQUIRED_OCR_RUNTIME_MARKERS = Object.freeze([
  ...REQUIRED_OCR_HOST_RUNTIME_MARKERS,
  ...REQUIRED_TEXT_DETECTOR_RUNTIME_MARKERS,
  ...REQUIRED_TESSERACT_RUNTIME_MARKERS,
]);
export const IMPLEMENTED_OCR_PROVIDER_IDS = Object.freeze([
  'chrome-text-detector',
  'tesseract',
]);
export const DEFAULT_OCR_PROVIDER_IDS = Object.freeze([
  'chrome-text-detector',
  'tesseract',
]);
export const APPROVED_PDFJS_VERSION = '6.3.289';
export const APPROVED_PDFJS_COMMIT = '1c8020a7d4e43668ac287a3ecf9a8dbea17e4c56';
export const APPROVED_PDFJS_PACKAGE_LOCK_METADATA = Object.freeze({
  version: APPROVED_PDFJS_VERSION,
  resolved: 'https://registry.npmjs.org/pdfjs-dist/-/pdfjs-dist-6.3.289.tgz',
  integrity:
    'sha512-ZHjSVpDa3D6izMq8/04lvkhkATUmL9px6ChPaXc1k6nU2Mrhlg1/7F0bdUqCwUjw3NsPTfPZsMDUU6ZIcRaeQw==',
});
export const APPROVED_PDFJS_CMAP_COUNT = 168;
export const APPROVED_PDFJS_STANDARD_FONTS = Object.freeze([
  'FoxitDingbats.pfb',
  'FoxitSymbol.pfb',
]);
export const APPROVED_PDFJS_WASM = Object.freeze([
  'jbig2.wasm',
  'openjpeg.wasm',
  'qcms_bg.wasm',
]);
export const APPROVED_PDFJS_WASM_LICENSES = Object.freeze([
  'LICENSE_JBIG2',
  'LICENSE_OPENJPEG',
  'LICENSE_PDFJS_JBIG2',
  'LICENSE_PDFJS_OPENJPEG',
  'LICENSE_PDFJS_QCMS',
  'LICENSE_QCMS',
]);
export const APPROVED_PDFJS_BROTLI_LICENSE_SOURCE =
  `https://raw.githubusercontent.com/mozilla/pdf.js/${APPROVED_PDFJS_COMMIT}/external/brotli/LICENSE_BROTLI`;
// Every literal http(s), ws(s) or ftp URL in a packaged pdf.js module, in any
// letter case, must be one of these inert strings: XML namespaces, the
// licence link, and base URLs pdf.js parses against (the two `${…}` entries
// are `www.` links it completes at run time). A new pdf.js version that adds
// another literal URL fails until it is reviewed; the general remote-code
// rules still cover URLs built from parts.
export const APPROVED_PDFJS_INERT_URLS = Object.freeze([
  'http://${e}',
  'http://${t}',
  'http://example.com',
  'http://ns.adobe.com/xdp/',
  'http://ns.adobe.com/xdp/pdf/',
  'http://ns.adobe.com/xfdf/',
  'http://ns.adobe.com/xmpmeta/',
  'http://www.apache.org/licenses/LICENSE-2.0',
  'http://www.w3.org/1999/XSL/Transform',
  'http://www.w3.org/1999/xhtml',
  'http://www.w3.org/2000/09/xmldsig#',
  'http://www.w3.org/2000/svg',
  'http://www.xfa.org/schema/xci/',
  'http://www.xfa.org/schema/xdc/',
  'http://www.xfa.org/schema/xfa-connection-set/',
  'http://www.xfa.org/schema/xfa-data/',
  'http://www.xfa.org/schema/xfa-data/1.0/',
  'http://www.xfa.org/schema/xfa-form/',
  'http://www.xfa.org/schema/xfa-locale-set/',
  'http://www.xfa.org/schema/xfa-source-set/',
  'http://www.xfa.org/schema/xfa-template/',
  'https://foo.bar',
]);
// The version literal both pdf.js modules carry (their API version check).
export const REQUIRED_PDFJS_RUNTIME_MARKERS = Object.freeze([
  APPROVED_PDFJS_VERSION,
]);
const PDFJS_ARTIFACT_PREFIX = 'pdfjs/';
const PDFJS_URL_PATTERN = /\b(?:https?|wss?|ftp):\/\/[^\s"'`)\\<>]*/giu;
const PDFJS_CDN_PATTERN =
  /(?:jsdelivr\.net\/(?:npm\/pdfjs-dist|gh\/mozilla\/pdf\.js)|unpkg\.com\/pdfjs-dist|esm\.sh\/pdfjs-dist|skypack\.dev\/pdfjs-dist|cdnjs\.cloudflare\.com\/ajax\/libs\/pdf\.js|mozilla\.github\.io\/pdf\.js|raw\.githubusercontent\.com\/mozilla\/pdf\.js)/iu;
// Literals only pdf.js carries (its display layer and its worker). Simul loads
// pdf.js from pdfjs/ by URL; a copy bundled anywhere else would be unpinned.
const PDFJS_CODE_MARKERS = Object.freeze([
  'Setting up fake worker.',
  'Worker was terminated.',
]);

/** URLs in a pdf.js module text that are not on the reviewed inert list. */
export function findUnreviewedPdfjsUrls(text) {
  return [...new Set(text.match(PDFJS_URL_PATTERN) ?? [])].filter(
    (url) => !APPROVED_PDFJS_INERT_URLS.includes(url),
  );
}

/**
 * The exact ordered path/role/source layout of vendor/pdfjs/asset-manifest.json
 * for the given CMap file names.
 */
export function approvedPdfjsAssetLayout(cmapNames) {
  const npm = (sourcePath) =>
    `npm:pdfjs-dist@${APPROVED_PDFJS_VERSION}/${sourcePath}`;
  const same = (assetPath, role) => ({
    path: assetPath,
    role,
    source: npm(assetPath),
  });
  const layout = [
    same('LICENSE', 'license'),
    {
      path: 'LICENSE_BROTLI',
      role: 'license',
      source: APPROVED_PDFJS_BROTLI_LICENSE_SOURCE,
    },
    ...cmapNames.map((name) => same(`cmaps/${name}`, 'cmap')),
    same('cmaps/LICENSE', 'license'),
    same('iccs/CGATS001Compat-v2-micro.icc', 'icc'),
    same('iccs/LICENSE', 'license'),
    { path: 'pdf.min.mjs', role: 'module', source: npm('build/pdf.min.mjs') },
    {
      path: 'pdf.worker.min.mjs',
      role: 'worker',
      source: npm('build/pdf.worker.min.mjs'),
    },
    {
      path: 'simul-shim.mjs',
      role: 'shim',
      source: 'repo:tools/pdfjs/simul-shim.mjs',
    },
    {
      path: 'simul-worker.mjs',
      role: 'worker-entry',
      source: 'repo:tools/pdfjs/simul-worker.mjs',
    },
    ...APPROVED_PDFJS_STANDARD_FONTS.map((name) =>
      same(`standard_fonts/${name}`, 'standard-font'),
    ),
    same('standard_fonts/LICENSE_FOXIT', 'license'),
    ...APPROVED_PDFJS_WASM.map((name) => same(`wasm/${name}`, 'wasm')),
    ...APPROVED_PDFJS_WASM_LICENSES.map((name) =>
      same(`wasm/${name}`, 'license'),
    ),
  ];
  return layout.sort((left, right) => compareCodeUnits(left.path, right.path));
}

export function compareCodeUnits(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

const TOOL_FILE = fileURLToPath(import.meta.url);
export const PROJECT_ROOT = path.resolve(path.dirname(TOOL_FILE), '..');

const TEXT_EXTENSIONS = new Set([
  '.css',
  '.htm',
  '.html',
  '.js',
  '.json',
  '.md',
  '.mjs',
  '.svg',
  '.txt',
  '.xml',
]);
const EXECUTABLE_EXTENSIONS = new Set(['.htm', '.html', '.js', '.mjs']);
const JAVASCRIPT_EXTENSIONS = new Set(['.js', '.mjs']);
const FORBIDDEN_MODEL_EXTENSIONS = new Set([
  '.bin',
  '.model',
  '.onnx',
  '.ort',
  '.pb',
  '.tflite',
  '.traineddata',
  '.wasm',
  '.weights',
]);
const SECRET_CONTENT_PATTERNS = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/u,
  /\bAKIA[0-9A-Z]{16}\b/u,
  /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/u,
  /\bgh(?:p|o|s|u|r)_[A-Za-z0-9]{36,}\b/u,
  /\bgithub_pat_[A-Za-z0-9_]{50,}\b/u,
  /\bAIza[0-9A-Za-z_-]{35}\b/u,
  /\b(?:access[_-]?token|bearer[_-]?token)\s*[:=]\s*["'`]?(?:Bearer\s+)?[A-Za-z0-9._~+/=-]{20,}/iu,
  /\bauthorization\s*[:=]\s*["'`]?Bearer\s+[A-Za-z0-9._~+/=-]{20,}/iu,
];

export class ArtifactError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = 'ArtifactError';
  }
}

export function assertArtifactEdition(edition) {
  if (!ARTIFACT_EDITIONS.includes(edition)) {
    throw new ArtifactError(
      `Unknown extension edition: ${String(edition)}. Use one of: ${ARTIFACT_EDITIONS.join(', ')}.`,
    );
  }
  return edition;
}

export function canonicalArtifactDirectory(
  projectRoot = PROJECT_ROOT,
  edition = 'public',
) {
  return path.join(
    path.resolve(projectRoot),
    'dist',
    ARTIFACT_EDITION_DIRECTORIES[assertArtifactEdition(edition)],
  );
}

export async function buildProductionArtifact({
  projectRoot = PROJECT_ROOT,
  temporaryRoot,
  ocrEnabled = true,
  ocrProviderIds,
  edition = 'public',
} = {}) {
  if (!temporaryRoot) {
    throw new ArtifactError('A temporary build root is required.');
  }
  assertArtifactEdition(edition);

  const resolvedRoot = path.resolve(projectRoot);
  const enabledOcrProviderIds = normalizeBuildOcrProviderIds(
    ocrProviderIds ?? (ocrEnabled ? DEFAULT_OCR_PROVIDER_IDS : []),
  );
  await assertOcrProviderDependenciesApproved(resolvedRoot);
  const outputBase = path.join(path.resolve(temporaryRoot), 'wxt-output');
  const wxtCli = path.join(resolvedRoot, 'node_modules', 'wxt', 'bin', 'wxt.mjs');
  await access(wxtCli);

  await runProcess(
    process.execPath,
    [wxtCli, 'build', '--browser', 'chrome', '--mode', 'production'],
    {
      cwd: resolvedRoot,
      env: {
        // Developer WXT_*/VITE_* variables must not leak into the release
        // build, or a local .env could commit bytes CI cannot reproduce.
        ...releaseBuildEnvironment(process.env),
        FORCE_COLOR: '0',
        NO_COLOR: '1',
        NODE_ENV: 'production',
        SIMUL_EDITION: edition,
        SIMUL_WXT_OUT_DIR: outputBase,
        SIMUL_OCR_TEXT_DETECTOR:
          enabledOcrProviderIds.includes('chrome-text-detector') ? '1' : '0',
        SIMUL_OCR_TESSERACT:
          enabledOcrProviderIds.includes('tesseract') ? '1' : '0',
        SIMUL_OCR_TRANSFORMERS: '0',
        SIMUL_OCR_SCREEN_AI: '0',
      },
    },
  );

  return path.join(outputBase, 'chrome-mv3');
}

/** The parent environment minus every build-influencing developer variable. */
export function releaseBuildEnvironment(environment) {
  return Object.fromEntries(
    Object.entries(environment).filter(
      ([name]) => !/^(?:WXT_|VITE_|SIMUL_OCR_|SIMUL_EDITION$)/u.test(name),
    ),
  );
}

export async function validateArtifact(
  artifactDirectory,
  { projectRoot = PROJECT_ROOT, edition } = {},
) {
  if (edition !== undefined) assertArtifactEdition(edition);
  const root = path.resolve(artifactDirectory);
  // Reviewed sources (legal files, vendor OCR manifests) are compared from the
  // caller's project root, so a check or sync run for another checkout never
  // validates against this module's own tree.
  const reviewedRoot = path.resolve(projectRoot);
  const rootStat = await safeLstat(root);
  if (!rootStat?.isDirectory() || rootStat.isSymbolicLink()) {
    throw new ArtifactError(
      `Extension artifact is missing or is not a real directory: ${root}`,
    );
  }

  const entries = await collectEntries(root, { rejectSymlinks: true });
  const files = entries.filter((entry) => entry.type === 'file');
  const filePaths = new Set(files.map((entry) => entry.path));
  if (!filePaths.has('manifest.json')) {
    throw new ArtifactError('Extension artifact is missing manifest.json at its root.');
  }
  for (const requiredBundle of REQUIRED_UNLISTED_BUNDLES) {
    if (!filePaths.has(requiredBundle)) {
      throw new ArtifactError(
        `Extension artifact is missing required local bundle: ${requiredBundle}`,
      );
    }
  }
  for (const forbiddenBundle of FORBIDDEN_LEGACY_REPLICA_BUNDLES) {
    if (filePaths.has(forbiddenBundle)) {
      throw new ArtifactError(
        `Extension artifact contains forbidden legacy replica bundle: ${forbiddenBundle}`,
      );
    }
  }
  await assertReleaseLegalFiles(root, filePaths, reviewedRoot);

  const executableTextByPath = new Map();
  let unpackedBytes = 0;

  for (const entry of files) {
    assertSafeArtifactFilename(entry.path);
    const absolutePath = path.join(root, ...entry.path.split('/'));
    const extension = path.posix.extname(entry.path).toLowerCase();
    const contents = await readFile(absolutePath);
    unpackedBytes += contents.byteLength;
    assertNoSecretContent(entry.path, contents);

    if (TEXT_EXTENSIONS.has(extension)) {
      const text = contents.toString('utf8');
      if (hasSourceMapDirective(text, JAVASCRIPT_EXTENSIONS.has(extension))) {
        throw new ArtifactError(
          `Source map reference is forbidden in artifact file: ${entry.path}`,
        );
      }
      if (EXECUTABLE_EXTENSIONS.has(extension)) {
        assertNoRemoteExecutableReference(entry.path, text);
        executableTextByPath.set(entry.path, text);
      }
      if (edition === 'public') assertPublicEditionText(entry.path, text);
      await validateTextReferences(root, entry.path, text, filePaths);
    }
  }

  assertReplicaRuntimeMarkers(executableTextByPath, filePaths);
  if (unpackedBytes > MAX_UNPACKED_ARTIFACT_BYTES) {
    throw new ArtifactError(
      `Extension artifact is ${unpackedBytes} bytes; the approved maximum is ${MAX_UNPACKED_ARTIFACT_BYTES} bytes.`,
    );
  }
  for (const [relativePath, text] of executableTextByPath) {
    if (PDFJS_CDN_PATTERN.test(text)) {
      throw new ArtifactError(
        `Remote pdf.js runtime reference found in artifact: ${relativePath}`,
      );
    }
    if (
      !relativePath.startsWith(PDFJS_ARTIFACT_PREFIX) &&
      PDFJS_CODE_MARKERS.some((marker) => text.includes(marker))
    ) {
      throw new ArtifactError(
        `pdf.js code must load from the pinned pdfjs/ files, not be bundled: ${relativePath}`,
      );
    }
  }
  const pdfjsRuntimePaths = [...filePaths].some((filePath) =>
    filePath.startsWith(PDFJS_ARTIFACT_PREFIX),
  )
    ? await validatePdfjsRuntimeAssets({
        root,
        filePaths,
        executableTextByPath,
        projectRoot: reviewedRoot,
      })
    : new Set();

  const manifestPath = path.join(root, 'manifest.json');
  let manifest;
  try {
    manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  } catch (error) {
    throw new ArtifactError('manifest.json is not valid JSON.', { cause: error });
  }
  const offscreenOcrEnabled = validateManifest(manifest, filePaths);
  if (edition !== undefined) validateManifestEdition(manifest, edition);
  const ocrProviderIds = offscreenOcrEnabled
    ? detectOcrRuntimeProfile(executableTextByPath, filePaths)
    : Object.freeze([]);
  validateExtensionPageCsp(manifest, {
    ocrProviderIds,
    pdfjsPackaged: pdfjsRuntimePaths.size > 0,
  });
  // pdf.js's approved Wasm decoders and worker are the only runtime files
  // outside the OCR rules; everything else still passes them.
  if (
    ocrProviderIds.includes('tesseract')
  ) {
    await validatePackagedOcrRuntimeAssets({
      root,
      files,
      filePaths,
      executableTextByPath,
      providerIds: ocrProviderIds,
      exemptPaths: pdfjsRuntimePaths,
      projectRoot: reviewedRoot,
    });
  } else if (ocrProviderIds.includes('chrome-text-detector')) {
    validateAssetFreeOcrRuntime({
      files,
      filePaths,
      executableTextByPath,
      exemptPaths: pdfjsRuntimePaths,
      requiredRuntimeMarkers: Object.freeze([
        ...REQUIRED_OCR_HOST_RUNTIME_MARKERS,
        ...REQUIRED_TEXT_DETECTOR_RUNTIME_MARKERS,
      ]),
    });
  } else {
    for (const entry of files) {
      if (!pdfjsRuntimePaths.has(entry.path)) assertNoOcrRuntimeArtifact(entry.path);
    }
  }
  await validateManifestSemanticResources(root, manifest, filePaths);

  return {
    directory: root,
    files: [...filePaths].sort(),
    manifest,
    ocrEnabled: ocrProviderIds.length > 0,
    ocrProviderIds,
    pdfjs: pdfjsRuntimePaths.size > 0,
    unpackedBytes,
  };
}

function assertPublicEditionText(relativePath, text) {
  for (const marker of PUBLIC_EDITION_FORBIDDEN_MARKERS) {
    if (text.includes(marker)) {
      throw new ArtifactError(
        `The public edition must not contain a dev-only control (${marker}): ${relativePath}`,
      );
    }
  }
}

function validateManifestEdition(manifest, edition) {
  const versionName = typeof manifest.version_name === 'string'
    ? manifest.version_name.trim()
    : '';
  const marked = versionName.endsWith(DEV_EDITION_VERSION_SUFFIX);
  if (edition === 'dev' && !marked) {
    throw new ArtifactError(
      `The dev edition's manifest version_name must end with "${DEV_EDITION_VERSION_SUFFIX.trim()}".`,
    );
  }
  if (edition === 'public' && marked) {
    throw new ArtifactError(
      `The public edition's manifest version_name must not carry the "${DEV_EDITION_VERSION_SUFFIX.trim()}" marker.`,
    );
  }
}

async function validatePdfjsRuntimeAssets({
  root,
  filePaths,
  executableTextByPath,
  projectRoot,
}) {
  const manifestPath = `${PDFJS_ARTIFACT_PREFIX}asset-manifest.json`;
  const noticesPath = `${PDFJS_ARTIFACT_PREFIX}THIRD_PARTY_NOTICES.md`;
  for (const [artifactPath, reviewedPath] of [
    [manifestPath, 'vendor/pdfjs/asset-manifest.json'],
    [noticesPath, 'vendor/pdfjs/THIRD_PARTY_NOTICES.md'],
  ]) {
    if (!filePaths.has(artifactPath)) {
      throw new ArtifactError(`pdf.js artifact is missing required local asset: ${artifactPath}`);
    }
    const [artifactBytes, reviewedBytes] = await Promise.all([
      readFile(path.join(root, ...artifactPath.split('/'))),
      readFile(path.join(projectRoot, ...reviewedPath.split('/'))),
    ]);
    if (artifactBytes.byteLength === 0 || !artifactBytes.equals(reviewedBytes)) {
      throw new ArtifactError(
        `Packaged pdf.js file differs from the reviewed vendor copy: ${artifactPath}`,
      );
    }
  }

  let assetManifest;
  try {
    assetManifest = JSON.parse(
      await readFile(path.join(root, ...manifestPath.split('/')), 'utf8'),
    );
  } catch (error) {
    throw new ArtifactError('Packaged pdf.js asset manifest is invalid JSON.', {
      cause: error,
    });
  }
  if (
    assetManifest?.schemaVersion !== 1 ||
    assetManifest?.pdfjsVersion !== APPROVED_PDFJS_VERSION ||
    assetManifest?.pdfjsCommit !== APPROVED_PDFJS_COMMIT ||
    !Array.isArray(assetManifest.files)
  ) {
    throw new ArtifactError('Packaged pdf.js asset manifest has unapproved metadata.');
  }
  const cmapNames = assetManifest.files
    .filter((asset) => isRecord(asset) && asset.role === 'cmap')
    .map((asset) => String(asset.path).slice('cmaps/'.length));
  const expectedLayout = approvedPdfjsAssetLayout(cmapNames);
  if (
    cmapNames.length !== APPROVED_PDFJS_CMAP_COUNT ||
    new Set(cmapNames).size !== cmapNames.length ||
    !cmapNames.every((name) => /^[A-Za-z0-9-]+\.bcmap$/u.test(name)) ||
    assetManifest.files.length !== expectedLayout.length ||
    !expectedLayout.every((approved, index) => {
      const candidate = assetManifest.files[index];
      return isRecord(candidate) &&
        candidate.path === approved.path &&
        candidate.role === approved.role &&
        candidate.source === approved.source;
    })
  ) {
    throw new ArtifactError(
      'Packaged pdf.js asset manifest has an unapproved path, role, source, or ordering.',
    );
  }

  const approvedPaths = new Set([manifestPath, noticesPath]);
  let declaredBytes = 0;
  for (const asset of assetManifest.files) {
    if (
      !Number.isSafeInteger(asset.bytes) ||
      asset.bytes < 0 ||
      !/^[a-f0-9]{64}$/u.test(asset.sha256)
    ) {
      throw new ArtifactError('Packaged pdf.js asset manifest contains an invalid entry.');
    }
    const relativePath = `${PDFJS_ARTIFACT_PREFIX}${asset.path}`;
    approvedPaths.add(relativePath);
    if (!filePaths.has(relativePath)) {
      throw new ArtifactError(`pdf.js artifact is missing declared asset: ${relativePath}`);
    }
    const contents = await readFile(path.join(root, ...relativePath.split('/')));
    if (contents.byteLength !== asset.bytes) {
      throw new ArtifactError(`pdf.js asset byte count changed: ${relativePath}`);
    }
    if (createHash('sha256').update(contents).digest('hex') !== asset.sha256) {
      throw new ArtifactError(`pdf.js asset hash changed: ${relativePath}`);
    }
    declaredBytes += contents.byteLength;
  }
  if (declaredBytes !== assetManifest.totalBytes) {
    throw new ArtifactError(
      `pdf.js asset budget mismatch: declared ${assetManifest.totalBytes}, measured ${declaredBytes}.`,
    );
  }
  for (const relativePath of filePaths) {
    if (relativePath.startsWith(PDFJS_ARTIFACT_PREFIX) && !approvedPaths.has(relativePath)) {
      throw new ArtifactError(`Unapproved pdf.js runtime asset: ${relativePath}`);
    }
  }

  for (const modulePath of ['pdf.min.mjs', 'pdf.worker.min.mjs']) {
    const text = executableTextByPath.get(`${PDFJS_ARTIFACT_PREFIX}${modulePath}`);
    for (const marker of REQUIRED_PDFJS_RUNTIME_MARKERS) {
      if (!hasJavaScriptStringMarker(text, marker)) {
        throw new ArtifactError(
          `pdf.js module is missing required runtime marker ${marker}: ${modulePath}`,
        );
      }
    }
  }
  for (const [relativePath, text] of executableTextByPath) {
    if (!relativePath.startsWith(PDFJS_ARTIFACT_PREFIX)) continue;
    const unreviewed = findUnreviewedPdfjsUrls(text);
    if (unreviewed.length > 0) {
      throw new ArtifactError(
        `pdf.js module contains unreviewed URLs (${unreviewed.join(', ')}): ${relativePath}`,
      );
    }
  }
  return approvedPaths;
}

async function assertReleaseLegalFiles(root, filePaths, projectRoot) {
  for (const legalFile of REQUIRED_RELEASE_LEGAL_FILES) {
    if (!filePaths.has(legalFile.artifactPath)) {
      throw new ArtifactError(
        `Extension artifact is missing required legal file: ${legalFile.artifactPath}`,
      );
    }
    const [artifactBytes, reviewedBytes] = await Promise.all([
      readFile(path.join(root, legalFile.artifactPath)),
      readFile(path.join(projectRoot, legalFile.sourcePath)),
    ]);
    if (artifactBytes.byteLength === 0 || !artifactBytes.equals(reviewedBytes)) {
      throw new ArtifactError(
        `Packaged legal file differs from its reviewed source: ${legalFile.artifactPath}`,
      );
    }
  }
}

function assertReplicaRuntimeMarkers(executableTextByPath, filePaths) {
  const [htmlMirrorMarker, isolatedMarker] =
    REQUIRED_REPLICA_RUNTIME_MARKERS;
  const mirrorText = executableTextByPath.get(REQUIRED_UNLISTED_BUNDLES[0]);
  if (!mirrorText || !hasJavaScriptStringMarker(mirrorText, htmlMirrorMarker)) {
    throw new ArtifactError(
      `Extension artifact is missing required local replica runtime marker: ${htmlMirrorMarker}`,
    );
  }
  const sidepanelText = executableTextByPath.get('sidepanel.html');
  // The page's own script only asks for the agreement and then loads the
  // panel (D251), so the scripts it loads count as the page's.
  const sidepanelScripts = sidepanelText
    ? discoverHtmlResourceReferences('sidepanel.html', sidepanelText)
        .map((reference) =>
          assertReferenceExists('sidepanel.html', reference, filePaths),
        )
        .filter((reference) => /\.m?js$/iu.test(reference))
    : [];
  for (let index = 0; index < sidepanelScripts.length; index += 1) {
    const script = sidepanelScripts[index];
    const text = executableTextByPath.get(script);
    if (text === undefined) continue;
    for (const reference of discoverJavaScriptModuleReferences(text)) {
      const loaded = assertReferenceExists(script, reference, filePaths);
      if (loaded && !sidepanelScripts.includes(loaded)) sidepanelScripts.push(loaded);
    }
  }
  if (
    sidepanelScripts.length === 0 ||
    !sidepanelScripts.some((script) => {
      const text = executableTextByPath.get(script);
      return hasJavaScriptStringMarker(text, isolatedMarker);
    })
  ) {
    throw new ArtifactError(
      `Extension artifact is missing required local replica runtime marker: ${isolatedMarker}`,
    );
  }
  const isolatedRuntime = sidepanelScripts.find((script) => {
    const text = executableTextByPath.get(script);
    return REQUIRED_ISOLATED_SANDBOX_MARKERS.every(
      (marker) => hasJavaScriptStringMarker(text, marker),
    );
  });
  if (!isolatedRuntime) {
    throw new ArtifactError(
      `Extension artifact is missing isolated iframe sandbox/CSP markers: ${REQUIRED_ISOLATED_SANDBOX_MARKERS.join(', ')}`,
    );
  }
}

export async function compareArtifactDirectories(expectedDirectory, actualDirectory) {
  const expectedRoot = path.resolve(expectedDirectory);
  const actualRoot = path.resolve(actualDirectory);
  const [expectedEntries, actualEntries] = await Promise.all([
    collectEntries(expectedRoot, { rejectSymlinks: true }),
    collectEntries(actualRoot, { rejectSymlinks: true }),
  ]);
  const expected = new Map(expectedEntries.map((entry) => [entry.path, entry]));
  const actual = new Map(actualEntries.map((entry) => [entry.path, entry]));
  const allPaths = [...new Set([...expected.keys(), ...actual.keys()])].sort();
  const differences = [];

  for (const relativePath of allPaths) {
    const expectedEntry = expected.get(relativePath);
    const actualEntry = actual.get(relativePath);
    if (!actualEntry) {
      differences.push({ kind: 'missing', path: relativePath });
      continue;
    }
    if (!expectedEntry) {
      differences.push({ kind: 'unexpected', path: relativePath });
      continue;
    }
    if (expectedEntry.type !== actualEntry.type) {
      differences.push({ kind: 'type-changed', path: relativePath });
      continue;
    }
    if (expectedEntry.type !== 'file') continue;

    const [expectedBytes, actualBytes] = await Promise.all([
      readFile(path.join(expectedRoot, ...relativePath.split('/'))),
      readFile(path.join(actualRoot, ...relativePath.split('/'))),
    ]);
    if (!expectedBytes.equals(actualBytes)) {
      differences.push({ kind: 'byte-changed', path: relativePath });
    }
  }

  return differences;
}

export async function checkArtifact({
  projectRoot = PROJECT_ROOT,
  buildArtifact = buildProductionArtifact,
  edition = 'public',
} = {}) {
  const resolvedRoot = path.resolve(projectRoot);
  const committedDirectory = canonicalArtifactDirectory(resolvedRoot, edition);

  return withTemporaryDirectory(async (temporaryRoot) => {
    let builtDirectory;
    try {
      builtDirectory = await buildArtifact({
        projectRoot: resolvedRoot,
        temporaryRoot,
        edition,
      });
      await validateArtifact(builtDirectory, { projectRoot: resolvedRoot, edition });
    } catch (error) {
      throw new ArtifactError(
        [
          `Fresh production build is unsafe or invalid: ${errorMessage(error)}`,
          'Fix the source or build configuration. The committed release was not changed, and artifact sync will reject this build.',
        ].join('\n'),
        { cause: error },
      );
    }

    try {
      await validateArtifact(committedDirectory, { projectRoot: resolvedRoot, edition });
      const differences = await compareArtifactDirectories(
        builtDirectory,
        committedDirectory,
      );
      if (differences.length > 0) {
        throw new ArtifactError(
          [
            `Committed Chrome artifact (${edition} edition) differs from the production build:`,
            ...formatDifferences(differences),
            'Run `npm run artifact:sync` to intentionally refresh it.',
          ].join('\n'),
        );
      }
    } catch (error) {
      if (
        error instanceof ArtifactError &&
        error.message.includes('artifact:sync')
      ) {
        throw error;
      }
      throw new ArtifactError(
        `${errorMessage(error)}\nRun \`npm run artifact:sync\` to intentionally refresh it.`,
        { cause: error },
      );
    }

    return { committedDirectory };
  });
}

export async function syncArtifact({
  projectRoot = PROJECT_ROOT,
  buildArtifact = buildProductionArtifact,
  validatePromotedArtifact = validateArtifact,
  removeBackup = removeDirectory,
  edition = 'public',
} = {}) {
  const resolvedRoot = path.resolve(projectRoot);
  const target = canonicalArtifactDirectory(resolvedRoot, edition);
  await assertCanonicalSyncTarget(target, resolvedRoot, edition);

  return withTemporaryDirectory(async (temporaryRoot) => {
    const builtDirectory = await buildArtifact({
      projectRoot: resolvedRoot,
      temporaryRoot,
      edition,
    });
    await validateArtifact(builtDirectory, { projectRoot: resolvedRoot, edition });
    await replaceCanonicalDirectory({
      projectRoot: resolvedRoot,
      sourceDirectory: builtDirectory,
      targetDirectory: target,
      validatePromotedArtifact,
      removeBackup,
      edition,
    });
    return target;
  });
}

export async function assertCanonicalSyncTarget(
  targetDirectory,
  projectRoot = PROJECT_ROOT,
  edition = 'public',
) {
  const root = path.resolve(projectRoot);
  const expected = canonicalArtifactDirectory(root, edition);
  const target = path.resolve(targetDirectory);
  if (target !== expected) {
    throw new ArtifactError(
      `Refusing artifact sync outside exact target: ${expected}`,
    );
  }

  const dist = path.dirname(expected);
  if (path.dirname(dist) !== root || path.basename(dist) !== 'dist') {
    throw new ArtifactError('Canonical artifact parent failed its path guard.');
  }
  const distStat = await safeLstat(dist);
  if (distStat && (!distStat.isDirectory() || distStat.isSymbolicLink())) {
    throw new ArtifactError('Refusing artifact sync through a non-directory or symlinked dist path.');
  }
  const targetStat = await safeLstat(expected);
  if (targetStat && (!targetStat.isDirectory() || targetStat.isSymbolicLink())) {
    throw new ArtifactError('Refusing to replace a non-directory or symlinked canonical artifact.');
  }
  return expected;
}

async function replaceCanonicalDirectory({
  projectRoot,
  sourceDirectory,
  targetDirectory,
  validatePromotedArtifact,
  validateStagedArtifact = validateArtifact,
  removeBackup,
  edition,
}) {
  await assertCanonicalSyncTarget(targetDirectory, projectRoot, edition);
  const distDirectory = path.dirname(targetDirectory);
  await mkdir(distDirectory, { recursive: true });

  const nonce = `${process.pid}-${randomUUID()}`;
  const name = path.basename(targetDirectory);
  const stage = path.join(distDirectory, `.${name}-stage-${nonce}`);
  const backup = path.join(distDirectory, `.${name}-backup-${nonce}`);
  let backupPresent = false;
  let targetPromoted = false;
  let backupCleanupFailed = false;

  try {
    await cp(sourceDirectory, stage, {
      recursive: true,
      errorOnExist: true,
      force: false,
      preserveTimestamps: false,
    });
    await validateStagedArtifact(stage, { projectRoot, edition });

    if (await safeLstat(targetDirectory)) {
      await rename(targetDirectory, backup);
      backupPresent = true;
    }

    try {
      await rename(stage, targetDirectory);
      targetPromoted = true;
    } catch (error) {
      if (backupPresent && !(await safeLstat(targetDirectory))) {
        await rename(backup, targetDirectory);
        backupPresent = false;
      }
      throw new ArtifactError(
        'Artifact promotion failed; the previous release was restored.',
        { cause: error },
      );
    }

    try {
      await validatePromotedArtifact(targetDirectory, { projectRoot, edition });
    } catch (error) {
      await rm(targetDirectory, { recursive: true, force: true });
      targetPromoted = false;
      if (backupPresent) {
        await rename(backup, targetDirectory);
        backupPresent = false;
        throw new ArtifactError(
          'Promoted artifact failed validation; the previous release was restored.',
          { cause: error },
        );
      }
      throw new ArtifactError(
        'Promoted artifact failed validation and was removed; no previous release existed.',
        { cause: error },
      );
    }

    if (backupPresent) {
      try {
        await removeBackup(backup);
        backupPresent = false;
      } catch (error) {
        backupCleanupFailed = true;
        throw new ArtifactError(
          `The new validated release is active, but the previous-release backup could not be removed: ${backup}`,
          { cause: error },
        );
      }
    }
  } finally {
    await rm(stage, { recursive: true, force: true });
    if (backupPresent && !targetPromoted && !backupCleanupFailed) {
      await rm(backup, { recursive: true, force: true });
    }
  }
}

async function collectEntries(rootDirectory, { rejectSymlinks }) {
  const root = path.resolve(rootDirectory);
  const rootStat = await safeLstat(root);
  if (!rootStat?.isDirectory() || rootStat.isSymbolicLink()) {
    throw new ArtifactError(`Directory cannot be inspected: ${root}`);
  }
  const entries = [];

  async function walk(absoluteDirectory, relativeDirectory) {
    const children = await readdir(absoluteDirectory, { withFileTypes: true });
    children.sort((left, right) => left.name.localeCompare(right.name, 'en'));
    for (const child of children) {
      const relativePath = relativeDirectory
        ? `${relativeDirectory}/${child.name}`
        : child.name;
      const absolutePath = path.join(absoluteDirectory, child.name);
      const childStat = await lstat(absolutePath);
      if (childStat.isSymbolicLink()) {
        if (rejectSymlinks) {
          throw new ArtifactError(`Symlink is forbidden in artifact: ${relativePath}`);
        }
        entries.push({ path: relativePath, type: 'symlink' });
      } else if (childStat.isDirectory()) {
        entries.push({ path: relativePath, type: 'directory' });
        await walk(absolutePath, relativePath);
      } else if (childStat.isFile()) {
        entries.push({ path: relativePath, type: 'file' });
      } else {
        throw new ArtifactError(`Unsupported filesystem entry in artifact: ${relativePath}`);
      }
    }
  }

  await walk(root, '');
  return entries;
}

function validateManifest(manifest, filePaths) {
  if (!isRecord(manifest) || manifest.manifest_version !== 3) {
    throw new ArtifactError('manifest.json must declare Manifest V3.');
  }
  if (typeof manifest.name !== 'string' || !manifest.name.trim()) {
    throw new ArtifactError('manifest.json name must be a non-empty string.');
  }
  if (!isValidChromeExtensionVersion(manifest.version)) {
    throw new ArtifactError(
      'manifest.json version must contain 1-4 numeric components from 0 to 65535 without leading zeros.',
    );
  }
  const versionName = typeof manifest.version_name === 'string'
    ? manifest.version_name.trim()
    : '';
  if (!versionName.startsWith(`${manifest.version} `)) {
    throw new ArtifactError(
      'manifest.json version_name must be non-empty and begin with the exact numeric version followed by a space.',
    );
  }
  const chromeVersion = manifest.minimum_chrome_version;
  const minimumVersion =
    typeof chromeVersion === 'string' && /^\d+(?:\.\d+){0,3}$/u.test(chromeVersion)
      ? Number(chromeVersion.split('.')[0])
      : Number.NaN;
  if (!Number.isFinite(minimumVersion) || minimumVersion < MINIMUM_CHROME_VERSION) {
    throw new ArtifactError(
      `manifest.json must require Chrome ${MINIMUM_CHROME_VERSION} or newer.`,
    );
  }

  // Chrome falls back to these for the toolbar action; the Web Store rejects
  // a listing without them.
  const icons = isRecord(manifest.icons) ? manifest.icons : undefined;
  for (const size of REQUIRED_ICON_SIZES) {
    const iconPath = icons?.[String(size)];
    if (typeof iconPath !== 'string' || !/\.png$/iu.test(iconPath)) {
      throw new ArtifactError(
        `manifest.json icons must declare a PNG for every required size: ${REQUIRED_ICON_SIZES.join(', ')}.`,
      );
    }
    assertReferenceExists('manifest.json', iconPath, filePaths);
  }

  const permissions = Array.isArray(manifest.permissions)
    ? manifest.permissions
    : [];
  const ocrEnabled = permissions.includes('offscreen');
  const approvedPermissions = ocrEnabled
    ? APPROVED_OCR_PERMISSIONS
    : APPROVED_PERMISSIONS;
  if (
    permissions.length !== approvedPermissions.length ||
    new Set(permissions).size !== approvedPermissions.length ||
    !approvedPermissions.every((permission) => permissions.includes(permission))
  ) {
    throw new ArtifactError(
      `manifest.json permissions must be exactly one approved profile: ${APPROVED_PERMISSIONS.join(', ')} or ${APPROVED_OCR_PERMISSIONS.join(', ')}.`,
    );
  }
  const hostPermissions = Array.isArray(manifest.host_permissions)
    ? manifest.host_permissions
    : [];
  if (
    hostPermissions.length !== APPROVED_HOST_PERMISSIONS.length ||
    new Set(hostPermissions).size !== APPROVED_HOST_PERMISSIONS.length ||
    !APPROVED_HOST_PERMISSIONS.every((permission) =>
      hostPermissions.includes(permission),
    )
  ) {
    throw new ArtifactError(
      `manifest.json host_permissions must be exactly: ${APPROVED_HOST_PERMISSIONS.join(', ')}.`,
    );
  }
  for (const field of ['optional_host_permissions', 'optional_permissions']) {
    if (field in manifest) {
      throw new ArtifactError(`manifest.json must not contain ${field}.`);
    }
  }
  if ('content_scripts' in manifest) {
    throw new ArtifactError('Static content scripts are outside the approved release boundary.');
  }
  if (!isRecord(manifest.action)) {
    throw new ArtifactError('manifest.json is missing the direct toolbar action.');
  }
  if ('default_popup' in manifest.action) {
    throw new ArtifactError(
      'manifest.json toolbar action must launch the saved companion surface directly without a popup chooser.',
    );
  }

  const requiredReferences = [
    ['background.service_worker', manifest.background?.service_worker],
    ['side_panel.default_path', manifest.side_panel?.default_path],
  ];
  for (const [label, reference] of requiredReferences) {
    if (typeof reference !== 'string' || !reference) {
      throw new ArtifactError(`manifest.json is missing ${label}.`);
    }
    assertReferenceExists('manifest.json', reference, filePaths);
  }

  if (ocrEnabled) {
    if (!filePaths.has('offscreen.html')) {
      throw new ArtifactError(
        'The OCR profile requires the packaged offscreen.html compute host.',
      );
    }
  }

  for (const reference of collectManifestReferences(manifest)) {
    assertReferenceExists('manifest.json', reference, filePaths);
  }
  return ocrEnabled;
}

function normalizeBuildOcrProviderIds(providerIds) {
  if (!Array.isArray(providerIds)) {
    throw new ArtifactError('ocrProviderIds must be an array of implemented provider IDs.');
  }
  if (new Set(providerIds).size !== providerIds.length) {
    throw new ArtifactError('ocrProviderIds must not contain duplicate provider IDs.');
  }
  for (const providerId of providerIds) {
    if (
      typeof providerId !== 'string' ||
      !IMPLEMENTED_OCR_PROVIDER_IDS.includes(providerId)
    ) {
      throw new ArtifactError(
        `Unknown or unimplemented OCR provider ID: ${String(providerId)}.`,
      );
    }
  }
  return Object.freeze(
    IMPLEMENTED_OCR_PROVIDER_IDS.filter((providerId) =>
      providerIds.includes(providerId),
    ),
  );
}

function detectOcrRuntimeProfile(executableTextByPath, filePaths) {
  const offscreenResources = collectStaticJavaScriptModuleClosure(
    'offscreen.html',
    executableTextByPath,
    filePaths,
  );
  assertOcrRuntimeMarkers(
    offscreenResources,
    executableTextByPath,
    REQUIRED_OCR_HOST_RUNTIME_MARKERS,
  );

  const detected = [];
  for (const [providerId, markers] of [
    ['chrome-text-detector', REQUIRED_TEXT_DETECTOR_RUNTIME_MARKERS],
    ['tesseract', REQUIRED_TESSERACT_RUNTIME_MARKERS],
  ]) {
    const markerPresence = markers.map((marker) =>
      [...offscreenResources].some((modulePath) =>
        hasJavaScriptStringMarker(executableTextByPath.get(modulePath), marker),
      ),
    );
    // The protocol intentionally retains Tesseract's result-version literal in
    // every build. Asset path markers are the provider-specific anchors.
    const providerSpecificPresence = providerId === 'tesseract'
      ? markerPresence.slice(1)
      : markerPresence;
    if (
      providerSpecificPresence.some(Boolean) &&
      !markerPresence.every(Boolean)
    ) {
      throw new ArtifactError(
        `OCR compute host contains a partial ${providerId} runtime marker set.`,
      );
    }
    if (
      providerSpecificPresence.length > 0 &&
      providerSpecificPresence.every(Boolean) &&
      markerPresence.every(Boolean)
    ) {
      detected.push(providerId);
    }
  }
  if (detected.length === 0) {
    throw new ArtifactError(
      'OCR compute host does not contain an implemented provider runtime.',
    );
  }
  return Object.freeze(detected);
}

function validateExtensionPageCsp(manifest, { ocrProviderIds, pdfjsPackaged }) {
  if ('sandbox' in manifest) {
    throw new ArtifactError(
      'The production artifact must not package a sandbox page.',
    );
  }
  if (pdfjsPackaged || ocrProviderIds.includes('tesseract')) {
    if (
      !isRecord(manifest.content_security_policy) ||
      !sameOrderedStrings(
        Object.keys(manifest.content_security_policy).sort(),
        ['extension_pages'],
      ) ||
      manifest.content_security_policy.extension_pages !==
        APPROVED_EXTENSION_PAGE_CSP
    ) {
      throw new ArtifactError(
        `The packaged Wasm runtime (pdf.js or Tesseract) requires the exact extension page CSP: ${APPROVED_EXTENSION_PAGE_CSP}`,
      );
    }
    return;
  }
  if ('content_security_policy' in manifest) {
    throw new ArtifactError(
      'manifest.json must use Chrome\'s default extension page CSP when it packages no Wasm runtime.',
    );
  }
}

async function validateManifestSemanticResources(root, manifest, filePaths) {
  const resources = [
    {
      path: manifest.background?.service_worker,
      type: 'javascript',
    },
    {
      path: manifest.side_panel?.default_path,
      type: 'html',
    },
  ];
  const scanned = new Set();

  for (const resource of resources) {
    const relativePath = assertReferenceExists(
      'manifest.json',
      resource.path,
      filePaths,
    );
    const scanKey = `${resource.type}:${relativePath}`;
    if (scanned.has(scanKey)) continue;
    scanned.add(scanKey);

    const text = await readFile(
      path.join(root, ...relativePath.split('/')),
      'utf8',
    );
    if (hasSourceMapDirective(text, resource.type === 'javascript')) {
      throw new ArtifactError(
        `Source map reference is forbidden in artifact file: ${relativePath}`,
      );
    }
    assertNoRemoteExecutableReference(relativePath, text);
    await validateTextReferences(
      root,
      relativePath,
      text,
      filePaths,
      resource.type,
    );
  }
}

function collectManifestReferences(manifest) {
  const references = [];
  const add = (value) => {
    if (typeof value === 'string') references.push(value);
    else if (Array.isArray(value)) value.forEach(add);
    else if (isRecord(value)) Object.values(value).forEach(add);
  };

  add(manifest.icons);
  add(manifest.action?.default_icon);
  add(manifest.chrome_url_overrides);
  add(manifest.options_page);
  add(manifest.options_ui?.page);
  add(manifest.devtools_page);
  add(manifest.sandbox?.pages);
  if (Array.isArray(manifest.web_accessible_resources)) {
    for (const resourceGroup of manifest.web_accessible_resources) {
      add(resourceGroup?.resources);
    }
  }
  return references;
}

function discoverHtmlResourceReferences(sourcePath, text) {
  let document;
  try {
    ({ document } = parseHTML(text));
  } catch (error) {
    throw new ArtifactError(`HTML resource cannot be parsed: ${sourcePath}`, {
      cause: error,
    });
  }

  const references = [];
  for (const element of document.querySelectorAll('[src]')) {
    references.push(element.getAttribute('src'));
  }
  for (const element of document.querySelectorAll('[srcset]')) {
    references.push(...parseSrcset(element.getAttribute('srcset') ?? ''));
  }
  for (const element of document.querySelectorAll('[poster]')) {
    references.push(element.getAttribute('poster'));
  }
  for (const element of document.querySelectorAll('object[data]')) {
    references.push(element.getAttribute('data'));
  }
  for (const link of document.querySelectorAll('link[href]')) {
    const relations = new Set(
      (link.getAttribute('rel') ?? '')
        .toLowerCase()
        .split(/\s+/u)
        .filter(Boolean),
    );
    if (
      ['icon', 'modulepreload', 'preload', 'stylesheet'].some((relation) =>
        relations.has(relation),
      )
    ) {
      references.push(link.getAttribute('href'));
    }
  }
  return references.filter(
    (reference) => typeof reference === 'string' && reference.length > 0,
  );
}

function discoverHtmlScriptReferences(sourcePath, text) {
  let document;
  try {
    ({ document } = parseHTML(text));
  } catch (error) {
    throw new ArtifactError(`HTML resource cannot be parsed: ${sourcePath}`, {
      cause: error,
    });
  }
  return [...document.querySelectorAll('script[src]')]
    .map((script) => script.getAttribute('src'))
    .filter((reference) =>
      typeof reference === 'string' && reference.length > 0,
    );
}

function parseSrcset(value) {
  const references = [];
  let position = 0;

  while (position < value.length) {
    while (position < value.length && /[\s,]/u.test(value[position])) {
      position += 1;
    }
    if (position >= value.length) break;

    const start = position;
    while (position < value.length && !/\s/u.test(value[position])) {
      position += 1;
    }
    let reference = value.slice(start, position);
    const trailingCommas = reference.match(/,+$/u)?.[0].length ?? 0;
    if (trailingCommas > 0) {
      reference = reference.slice(0, -trailingCommas);
    }
    if (reference) references.push(reference);

    if (trailingCommas === 0) {
      let parentheses = 0;
      while (position < value.length) {
        const character = value[position];
        if (character === '(') parentheses += 1;
        else if (character === ')' && parentheses > 0) parentheses -= 1;
        else if (character === ',' && parentheses === 0) {
          position += 1;
          break;
        }
        position += 1;
      }
    }
  }
  return references;
}

async function validateTextReferences(
  root,
  sourcePath,
  text,
  filePaths,
  semanticType,
) {
  const extension = path.posix.extname(sourcePath).toLowerCase();
  const resourceType =
    semanticType ??
    (extension === '.html' || extension === '.htm'
      ? 'html'
      : extension === '.css'
        ? 'css'
        : extension === '.js' || extension === '.mjs'
          ? 'javascript'
          : 'other');
  const references = [];
  if (resourceType === 'html') {
    references.push(...discoverHtmlResourceReferences(sourcePath, text));
  } else if (resourceType === 'css') {
    for (const match of text.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/giu)) {
      references.push(match[1]);
    }
    for (const match of text.matchAll(/@import\s*["']([^"']+)["']/giu)) {
      references.push(match[1]);
    }
  } else if (resourceType === 'javascript') {
    references.push(...discoverJavaScriptResourceReferences(text));
  }

  for (const reference of references) {
    if (!reference || reference.startsWith('#') || reference.startsWith('data:')) {
      continue;
    }
    assertReferenceExists(sourcePath, reference, filePaths);
  }

  // Keep the root parameter part of this boundary so callers cannot validate
  // a reference list detached from the directory they already inspected.
  if (!path.isAbsolute(root)) {
    throw new ArtifactError('Artifact reference validation requires an absolute root.');
  }
}

function discoverJavaScriptResourceReferences(text) {
  const references = [];
  const stack = [parseJavaScript(text)];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node || typeof node !== 'object') continue;
    if (Array.isArray(node)) {
      stack.push(...node);
      continue;
    }
    if (
      node.type === 'ImportDeclaration' ||
      node.type === 'ExportNamedDeclaration' ||
      node.type === 'ExportAllDeclaration'
    ) {
      const reference = staticStringValue(node.source);
      if (reference !== undefined) references.push(reference);
    } else if (node.type === 'ImportExpression') {
      const reference = staticStringValue(node.source);
      if (reference !== undefined) references.push(reference);
    } else if (
      node.type === 'CallExpression' &&
      expressionName(node.callee) === 'importScripts'
    ) {
      for (const argument of node.arguments) {
        const reference = staticStringValue(argument);
        if (reference !== undefined) references.push(reference);
      }
    } else if (node.type === 'NewExpression') {
      const constructor = expressionName(node.callee);
      if (constructor === 'Worker' || constructor === 'SharedWorker') {
        const reference = staticUrlValue(node.arguments[0]);
        if (reference !== undefined) references.push(reference);
      } else if (constructor === 'URL') {
        const reference = staticStringValue(node.arguments[0]);
        if (reference !== undefined && reference !== '.' && reference !== './') {
          references.push(reference);
        }
      }
    }
    for (const value of Object.values(node)) {
      if (value && typeof value === 'object') stack.push(value);
    }
  }
  return references;
}

function discoverJavaScriptModuleReferences(text) {
  const references = [];
  const stack = [parseJavaScript(text)];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node || typeof node !== 'object') continue;
    if (Array.isArray(node)) {
      stack.push(...node);
      continue;
    }
    if (
      node.type === 'ImportDeclaration' ||
      node.type === 'ExportNamedDeclaration' ||
      node.type === 'ExportAllDeclaration'
    ) {
      const reference = staticStringValue(node.source);
      if (reference !== undefined) references.push(reference);
    } else if (node.type === 'ImportExpression') {
      const reference = staticStringValue(node.source);
      if (reference !== undefined) references.push(reference);
    }
    for (const value of Object.values(node)) {
      if (value && typeof value === 'object') stack.push(value);
    }
  }
  return references;
}

function assertReferenceExists(sourcePath, rawReference, filePaths) {
  if (typeof rawReference !== 'string' || !rawReference) return;
  if (/^(?:https?:)?\/\//iu.test(rawReference)) {
    throw new ArtifactError(`Remote artifact reference is forbidden in ${sourcePath}: ${rawReference}`);
  }
  if (/^[a-z][a-z0-9+.-]*:/iu.test(rawReference)) {
    throw new ArtifactError(`Non-local artifact reference is forbidden in ${sourcePath}: ${rawReference}`);
  }

  const withoutSuffix = rawReference.split(/[?#]/u, 1)[0];
  let decoded;
  try {
    decoded = decodeURIComponent(withoutSuffix);
  } catch {
    throw new ArtifactError(`Invalid encoded artifact reference in ${sourcePath}: ${rawReference}`);
  }
  const sourceDirectory = path.posix.dirname(sourcePath);
  const resolved = decoded.startsWith('/')
    ? path.posix.normalize(decoded.slice(1))
    : path.posix.normalize(path.posix.join(sourceDirectory, decoded));
  if (
    !resolved ||
    resolved === '.' ||
    resolved === '..' ||
    resolved.startsWith('../') ||
    path.posix.isAbsolute(resolved)
  ) {
    throw new ArtifactError(`Artifact reference escapes its root in ${sourcePath}: ${rawReference}`);
  }
  if (!filePaths.has(resolved)) {
    throw new ArtifactError(`Referenced artifact file is missing: ${resolved} (from ${sourcePath})`);
  }
  return resolved;
}

function assertSafeArtifactFilename(relativePath) {
  const lowerPath = relativePath.toLowerCase();
  const base = path.posix.basename(lowerPath);
  const segments = lowerPath.split('/');
  if (lowerPath.endsWith('.map')) {
    throw new ArtifactError(`Source map is forbidden in artifact: ${relativePath}`);
  }
  if (
    segments.some(
      (segment) => segment === '.env' || segment.startsWith('.env.'),
    ) ||
    segments.some(
      (segment) =>
        segment === '.npmrc' ||
        segment === '.envrc' ||
        /(?:^|\.)env(?:\.|$)/u.test(segment),
    ) ||
    /\.(?:jks|key|keystore|p12|pem|pfx)$/u.test(base) ||
    /(?:^|[-_.])(?:api[-_.]?keys?|auth[-_.]?tokens?|client[-_.]?secrets?|credentials?|id_ed25519|id_rsa|secrets?|service[-_.]?accounts?|tokens?)(?:[._-]|$)/u.test(
      base,
    )
  ) {
    throw new ArtifactError(`Secret or key file is forbidden in artifact: ${relativePath}`);
  }
}

function assertNoOcrRuntimeArtifact(relativePath) {
  const lowerPath = relativePath.toLowerCase();
  const extension = path.posix.extname(lowerPath);
  if (lowerPath === 'ocr' || lowerPath.startsWith('ocr/')) {
    throw new ArtifactError(
      `OCR runtime asset is forbidden when the OCR runtime is not packaged: ${relativePath}`,
    );
  }
  if (FORBIDDEN_MODEL_EXTENSIONS.has(extension)) {
    throw new ArtifactError(
      `OCR runtime or model asset is forbidden outside the approved pdf.js and OCR paths: ${relativePath}`,
    );
  }
  if (
    /(?:^|\/)offscreen(?:[._/-]|$)/u.test(lowerPath) ||
    /(?:^|\/)(?:models?|weights?|tessdata|ocr-models?|onnx-models?)(?:\/|$)/u.test(lowerPath) ||
    /^(?:worker|worker[-_.][a-z0-9_-]+|[a-z0-9_-]+[._-]worker(?:[-_.][a-z0-9_-]+)?)\.m?js$/u.test(
      path.posix.basename(lowerPath),
    ) ||
    /(?:ocr|tesseract|transformers|paddle|onnx|opencv|text-detector|screen-ai)[-_.].*worker|worker.*(?:ocr|tesseract|transformers|paddle|onnx|opencv|text-detector|screen-ai)/u.test(
      path.posix.basename(lowerPath),
    )
  ) {
    throw new ArtifactError(
      `OCR compute-host, Worker, or model artifact is forbidden outside the approved pdf.js and OCR paths: ${relativePath}`,
    );
  }
}

async function validatePackagedOcrRuntimeAssets({
  root,
  files,
  filePaths,
  executableTextByPath,
  providerIds,
  exemptPaths,
  projectRoot,
}) {
  const approvedRuntimePaths = new Set();
  if (providerIds.includes('tesseract')) {
    for (const assetPath of await validateTesseractRuntimeAssets({
      root,
      filePaths,
      projectRoot,
    })) approvedRuntimePaths.add(assetPath);
  }
  for (const relativePath of filePaths) {
    if (relativePath.startsWith('ocr/') && !approvedRuntimePaths.has(relativePath)) {
      throw new ArtifactError(`Unapproved OCR runtime asset: ${relativePath}`);
    }
  }

  const offscreenResources = collectStaticJavaScriptModuleClosure(
    'offscreen.html',
    executableTextByPath,
    filePaths,
  );
  const requiredRuntimeMarkers = Object.freeze([
    ...REQUIRED_OCR_HOST_RUNTIME_MARKERS,
    ...(providerIds.includes('chrome-text-detector')
      ? REQUIRED_TEXT_DETECTOR_RUNTIME_MARKERS
      : []),
    ...(providerIds.includes('tesseract')
      ? REQUIRED_TESSERACT_RUNTIME_MARKERS
      : []),
  ]);
  assertOcrRuntimeMarkers(
    offscreenResources,
    executableTextByPath,
    requiredRuntimeMarkers,
  );
  for (const entry of files) {
    if (
      entry.path === 'offscreen.html' ||
      offscreenResources.has(entry.path) ||
      approvedRuntimePaths.has(entry.path) ||
      exemptPaths.has(entry.path)
    ) {
      continue;
    }
    assertNoOcrRuntimeArtifact(entry.path);
  }

  const remoteRuntimePattern =
    /(?:cdn\.jsdelivr\.net|unpkg\.com)\/(?:npm\/)?(?:@tesseract\.js-data|tesseract\.js(?:-core)?)(?:@|\/)|raw\.githubusercontent\.com\/tesseract-ocr\/tessdata/iu;
  for (const [relativePath, text] of executableTextByPath) {
    if (remoteRuntimePattern.test(text)) {
      throw new ArtifactError(
        `Remote OCR runtime fallback found in artifact: ${relativePath}`,
      );
    }
  }
}

async function validateTesseractRuntimeAssets({
  root,
  filePaths,
  projectRoot,
}) {
  const manifestPath = 'ocr/tesseract/asset-manifest.json';
  const noticesPath = 'ocr/THIRD_PARTY_NOTICES.md';
  for (const requiredPath of [manifestPath, noticesPath]) {
    if (!filePaths.has(requiredPath)) {
      throw new ArtifactError(`OCR artifact is missing required local asset: ${requiredPath}`);
    }
  }

  const artifactManifestBytes = await readFile(
    path.join(root, ...manifestPath.split('/')),
  );
  const approvedManifestBytes = await readFile(
    path.join(projectRoot, 'vendor', 'ocr', 'tesseract', 'asset-manifest.json'),
  );
  if (!artifactManifestBytes.equals(approvedManifestBytes)) {
    throw new ArtifactError(
      'Packaged Tesseract asset manifest differs from the reviewed vendor manifest.',
    );
  }
  const artifactNoticesBytes = await readFile(
    path.join(root, ...noticesPath.split('/')),
  );
  const approvedNoticesBytes = await readFile(
    path.join(projectRoot, 'vendor', 'ocr', 'THIRD_PARTY_NOTICES.md'),
  );
  if (
    artifactNoticesBytes.byteLength === 0 ||
    !artifactNoticesBytes.equals(approvedNoticesBytes)
  ) {
    throw new ArtifactError(
      'Packaged OCR third-party notices differ from the reviewed vendor notices.',
    );
  }

  let assetManifest;
  try {
    assetManifest = JSON.parse(artifactManifestBytes.toString('utf8'));
  } catch (error) {
    throw new ArtifactError('Packaged Tesseract asset manifest is invalid JSON.', {
      cause: error,
    });
  }
  if (
    assetManifest?.schemaVersion !== 1 ||
    assetManifest?.tesseractVersion !== APPROVED_OCR_PROVIDER_DEPENDENCIES['tesseract.js'] ||
    assetManifest?.tesseractCoreVersion !== APPROVED_OCR_PROVIDER_DEPENDENCIES['tesseract.js-core'] ||
    assetManifest?.tessdataFastCommit !== APPROVED_TESSDATA_FAST_COMMIT ||
    assetManifest?.preprocessingVersion !== 'visible-crop-v2' ||
    !sameOrderedStrings(
      assetManifest?.languageCodes,
      APPROVED_TESSERACT_LANGUAGE_CODES,
    ) ||
    !Array.isArray(assetManifest.files)
  ) {
    throw new ArtifactError('Packaged Tesseract asset manifest has unapproved metadata.');
  }
  assertApprovedTesseractAssetLayout(assetManifest.files);

  const approvedRuntimePaths = new Set([manifestPath, noticesPath]);
  let declaredBytes = 0;
  for (const asset of assetManifest.files) {
    if (
      !isRecord(asset) ||
      typeof asset.path !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/u.test(asset.path) ||
      asset.path.split('/').includes('..') ||
      !Number.isSafeInteger(asset.bytes) ||
      asset.bytes < 0 ||
      !/^[a-f0-9]{64}$/u.test(asset.sha256)
    ) {
      throw new ArtifactError('Packaged Tesseract asset manifest contains an invalid entry.');
    }
    const relativePath = `ocr/tesseract/${asset.path}`;
    if (approvedRuntimePaths.has(relativePath)) {
      throw new ArtifactError(`Packaged Tesseract asset manifest repeats: ${relativePath}`);
    }
    approvedRuntimePaths.add(relativePath);
    if (!filePaths.has(relativePath)) {
      throw new ArtifactError(`OCR artifact is missing declared asset: ${relativePath}`);
    }
    const contents = await readFile(path.join(root, ...relativePath.split('/')));
    if (contents.byteLength !== asset.bytes) {
      throw new ArtifactError(`OCR asset byte count changed: ${relativePath}`);
    }
    const digest = createHash('sha256').update(contents).digest('hex');
    if (digest !== asset.sha256) {
      throw new ArtifactError(`OCR asset hash changed: ${relativePath}`);
    }
    declaredBytes += contents.byteLength;
  }
  if (
    declaredBytes !== assetManifest.totalBytes ||
    declaredBytes > MAX_UNPACKED_ARTIFACT_BYTES
  ) {
    throw new ArtifactError(
      `Tesseract asset budget mismatch: declared ${assetManifest.totalBytes}, measured ${declaredBytes}.`,
    );
  }

  return approvedRuntimePaths;
}

function validateAssetFreeOcrRuntime({
  files,
  filePaths,
  executableTextByPath,
  exemptPaths,
  requiredRuntimeMarkers,
}) {
  const offscreenResources = collectStaticJavaScriptModuleClosure(
    'offscreen.html',
    executableTextByPath,
    filePaths,
  );
  assertOcrRuntimeMarkers(
    offscreenResources,
    executableTextByPath,
    requiredRuntimeMarkers,
  );
  for (const entry of files) {
    if (
      entry.path === 'offscreen.html' ||
      offscreenResources.has(entry.path) ||
      exemptPaths.has(entry.path)
    ) {
      continue;
    }
    assertNoOcrRuntimeArtifact(entry.path);
  }
}

function assertApprovedTesseractAssetLayout(files) {
  const expected = [
    ...APPROVED_TESSERACT_CORE_PATHS.map((assetPath) => ({
      path: assetPath,
      role: 'wasm-core-loader',
      source: `npm:tesseract.js-core@7.0.0/${path.posix.basename(assetPath)}`,
    })),
    ...APPROVED_TESSERACT_TRAINEDDATA_CODES.map((code) => ({
      path: `lang/${code}.traineddata.gz`,
      role: 'traineddata',
      source: `https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/${APPROVED_TESSDATA_FAST_COMMIT}/${code}.traineddata`,
    })),
    {
      path: APPROVED_TESSERACT_LICENSE_PATHS[0],
      role: 'license',
      source: 'repo:legal/tesseract-core-v7-third-party-notices.txt',
    },
    {
      path: APPROVED_TESSERACT_LICENSE_PATHS[1],
      role: 'license',
      source: `https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/${APPROVED_TESSDATA_FAST_COMMIT}/LICENSE`,
    },
    {
      path: APPROVED_TESSERACT_LICENSE_PATHS[2],
      role: 'license',
      source: 'npm:tesseract.js-core@7.0.0/LICENSE',
    },
    {
      path: APPROVED_TESSERACT_LICENSE_PATHS[3],
      role: 'license',
      source: 'npm:tesseract.js@7.0.0/LICENSE.md',
    },
    {
      path: APPROVED_TESSERACT_LICENSE_PATHS[4],
      role: 'license',
      source: 'npm:tesseract.js@7.0.0/dist/worker.min.js.LICENSE.txt',
    },
    {
      path: APPROVED_TESSERACT_WORKER_ENTRY_PATH,
      role: 'worker-entry',
      source: 'repo:tools/tesseract-simul-worker.js',
    },
    {
      path: APPROVED_TESSERACT_WORKER_PATH,
      role: 'worker',
      source: 'npm:tesseract.js@7.0.0/dist/worker.min.js',
    },
  ];
  if (
    files.length !== expected.length ||
    !expected.every((approved, index) => {
      const candidate = files[index];
      return isRecord(candidate) &&
        candidate.path === approved.path &&
        candidate.role === approved.role &&
        candidate.source === approved.source;
    })
  ) {
    throw new ArtifactError(
      'Packaged Tesseract asset manifest has an unapproved path, role, source, or ordering.',
    );
  }
}

function collectStaticJavaScriptModuleClosure(
  htmlPath,
  executableTextByPath,
  filePaths,
) {
  const htmlText = executableTextByPath.get(htmlPath);
  if (typeof htmlText !== 'string') {
    throw new ArtifactError(`OCR compute host is unreadable: ${htmlPath}`);
  }
  const pending = discoverHtmlScriptReferences(htmlPath, htmlText).map(
    (reference) => assertReferenceExists(htmlPath, reference, filePaths),
  ).filter((reference) => /\.m?js$/iu.test(reference));
  if (pending.length === 0) {
    throw new ArtifactError(
      'OCR compute host must load at least one local JavaScript module.',
    );
  }

  const closure = new Set();
  while (pending.length > 0) {
    const modulePath = pending.pop();
    if (closure.has(modulePath)) continue;
    const moduleText = executableTextByPath.get(modulePath);
    if (typeof moduleText !== 'string') {
      throw new ArtifactError(`OCR compute host module is unreadable: ${modulePath}`);
    }
    closure.add(modulePath);
    for (const reference of discoverJavaScriptModuleReferences(moduleText)) {
      const importedPath = assertReferenceExists(
        modulePath,
        reference,
        filePaths,
      );
      if (/\.m?js$/iu.test(importedPath) && !closure.has(importedPath)) {
        pending.push(importedPath);
      }
    }
  }
  return closure;
}

function assertOcrRuntimeMarkers(
  modulePaths,
  executableTextByPath,
  markers = REQUIRED_OCR_RUNTIME_MARKERS,
) {
  for (const marker of markers) {
    const present = [...modulePaths].some((modulePath) =>
      hasJavaScriptStringMarker(executableTextByPath.get(modulePath), marker),
    );
    if (!present) {
      throw new ArtifactError(
        `OCR compute host is missing required immutable runtime marker: ${marker}`,
      );
    }
  }
}

function sameOrderedStrings(candidate, approved) {
  return Array.isArray(candidate) &&
    candidate.length === approved.length &&
    approved.every((value, index) => candidate[index] === value);
}

export async function assertOcrProviderDependenciesApproved(
  projectRoot = PROJECT_ROOT,
) {
  const root = path.resolve(projectRoot);
  const packagePath = path.join(root, 'package.json');
  const lockPath = path.join(root, 'package-lock.json');
  let packageJson;
  try {
    packageJson = JSON.parse(await readFile(packagePath, 'utf8'));
  } catch (error) {
    throw new ArtifactError('package.json is missing or invalid.', { cause: error });
  }
  const directDependencies = isRecord(packageJson?.dependencies)
    ? packageJson.dependencies
    : {};
  for (const [name, version] of Object.entries(
    APPROVED_OCR_PROVIDER_DEPENDENCIES,
  )) {
    if (directDependencies[name] !== version) {
      throw new ArtifactError(
        `Approved OCR provider dependency must be pinned exactly: ${name}@${version}.`,
      );
    }
  }
  for (const field of [
    'dependencies',
    'devDependencies',
    'optionalDependencies',
    'peerDependencies',
  ]) {
    const dependencies = packageJson?.[field];
    if (!isRecord(dependencies)) continue;
    if (field !== 'dependencies') {
      for (const name of Object.keys(APPROVED_OCR_PROVIDER_DEPENDENCIES)) {
        if (name in dependencies) {
          throw new ArtifactError(
            `Approved OCR provider dependency must be a production dependency: ${name}.`,
          );
        }
      }
    }
    assertDependencyRecordAbsent(
      dependencies,
      `package.json ${field}`,
      'OCR provider dependency is forbidden before its approved provider checkpoint',
    );
  }

  let lockJson;
  try {
    lockJson = JSON.parse(await readFile(lockPath, 'utf8'));
  } catch (error) {
    throw new ArtifactError('package-lock.json is missing or invalid.', { cause: error });
  }
  const packages = isRecord(lockJson?.packages) ? lockJson.packages : {};
  const lockRootDependencies = isRecord(packages['']?.dependencies)
    ? packages[''].dependencies
    : {};
  for (const [name, version] of Object.entries(
    APPROVED_OCR_PROVIDER_DEPENDENCIES,
  )) {
    if (
      lockRootDependencies[name] !== version
    ) {
      throw new ArtifactError(
        `package-lock.json must pin the approved OCR provider exactly: ${name}@${version}.`,
      );
    }
    assertApprovedOcrLockMetadata(packages, name);
  }
  for (const [packagePath, metadata] of Object.entries(packages)) {
    const pathDependency = forbiddenDependencyFromPackagePath(packagePath);
    if (pathDependency) throwLockDependencyError(pathDependency);
    if (!isRecord(metadata)) continue;
    const metadataDependency = forbiddenDependencyName(metadata.name);
    if (metadataDependency) throwLockDependencyError(metadataDependency);
    for (const field of [
      'dependencies',
      'devDependencies',
      'optionalDependencies',
      'peerDependencies',
      'requires',
    ]) {
      if (!isRecord(metadata[field])) continue;
      assertDependencyRecordAbsent(
        metadata[field],
        `package-lock.json packages.${packagePath}.${field}`,
        'OCR provider dependency leaked into package-lock.json before approval',
      );
    }
  }
  inspectLegacyLockDependencies(lockJson?.dependencies);
}

function assertApprovedOcrLockMetadata(packages, name) {
  const expected = APPROVED_OCR_PACKAGE_LOCK_METADATA[name];
  const actual = packages[`node_modules/${name}`];
  if (
    !isRecord(expected) ||
    !isRecord(actual) ||
    actual.version !== expected.version ||
    actual.resolved !== expected.resolved ||
    actual.integrity !== expected.integrity
  ) {
    throw new ArtifactError(
      `package-lock.json must pin exact approved OCR registry metadata: ${name}@${expected?.version ?? 'unknown'}.`,
    );
  }
}

function assertDependencyRecordAbsent(dependencies, context, prefix) {
  for (const [name, specifier] of Object.entries(dependencies)) {
    const forbidden = forbiddenDependencyName(name) ??
      forbiddenDependencyFromAlias(specifier);
    if (forbidden) {
      throw new ArtifactError(`${prefix}: ${forbidden} (${context})`);
    }
    const approvedAlias = dependencyFromAlias(
      specifier,
      Object.keys(APPROVED_OCR_PROVIDER_DEPENDENCIES),
    );
    if (approvedAlias && name !== approvedAlias) {
      throw new ArtifactError(
        `Approved OCR provider dependency cannot be aliased: ${approvedAlias} (${context}).`,
      );
    }
  }
}

function inspectLegacyLockDependencies(dependencies) {
  if (!isRecord(dependencies)) return;
  for (const [name, metadata] of Object.entries(dependencies)) {
    const forbidden = forbiddenDependencyName(name);
    if (forbidden) throwLockDependencyError(forbidden);
    if (!isRecord(metadata)) continue;
    const aliased = forbiddenDependencyFromAlias(metadata.version) ??
      forbiddenDependencyName(metadata.name);
    if (aliased) throwLockDependencyError(aliased);
    for (const field of [
      'requires',
      'optionalDependencies',
      'peerDependencies',
    ]) {
      if (!isRecord(metadata[field])) continue;
      assertDependencyRecordAbsent(
        metadata[field],
        `package-lock.json dependencies.${name}.${field}`,
        'OCR provider dependency leaked into package-lock.json before approval',
      );
    }
    inspectLegacyLockDependencies(metadata.dependencies);
  }
}

function forbiddenDependencyFromPackagePath(packagePath) {
  if (typeof packagePath !== 'string') return undefined;
  const normalized = packagePath.replaceAll('\\', '/').replace(/^\.\//u, '');
  for (const dependency of FORBIDDEN_OCR_FOUNDATION_DEPENDENCIES) {
    const marker = `node_modules/${dependency}`;
    if (normalized === marker || normalized.endsWith(`/${marker}`)) {
      return dependency;
    }
  }
  return undefined;
}

function forbiddenDependencyFromAlias(specifier) {
  return dependencyFromAlias(specifier, FORBIDDEN_OCR_FOUNDATION_DEPENDENCIES);
}

function dependencyFromAlias(specifier, dependencies) {
  if (typeof specifier !== 'string' || !specifier.startsWith('npm:')) {
    return undefined;
  }
  const alias = specifier.slice(4);
  const name = alias.startsWith('@')
    ? alias.match(/^(@[^/]+\/[^@]+)(?:@|$)/u)?.[1]
    : alias.match(/^([^@]+)(?:@|$)/u)?.[1];
  return dependencies.includes(name) ? name : undefined;
}

function forbiddenDependencyName(name) {
  return typeof name === 'string' &&
    FORBIDDEN_OCR_FOUNDATION_DEPENDENCIES.includes(name)
    ? name
    : undefined;
}

function throwLockDependencyError(name) {
  throw new ArtifactError(
    `OCR provider dependency leaked into package-lock.json before approval: ${name}`,
  );
}

function assertNoSecretContent(relativePath, contents) {
  const text = contents.toString('utf8');
  for (const pattern of SECRET_CONTENT_PATTERNS) {
    if (pattern.test(text)) {
      throw new ArtifactError(`Possible credential material found in artifact: ${relativePath}`);
    }
  }
}

/**
 * The addresses an extension page may link to: a plain `<a>` opens a tab of
 * the reader's own and loads nothing into the page. Anything else with a
 * remote address, and any other link, is refused.
 */
const APPROVED_EXTERNAL_LINKS = Object.freeze([
  'https://github.com/aredna/simul/blob/main/PRIVACY.md',
]);

function withoutApprovedExternalLinks(html) {
  return html.replace(/<a\s[^>]*>/giu, (tag) =>
    APPROVED_EXTERNAL_LINKS.reduce(
      (rest, address) => rest.replace(` href="${address}"`, ''),
      tag,
    ));
}

function assertNoRemoteExecutableReference(relativePath, source) {
  const text = /\.html?$/iu.test(relativePath)
    ? withoutApprovedExternalLinks(source)
    : source;
  const patterns = [
    /<script\b[^>]*\bsrc\s*=\s*["'`]\s*(?:https?:)?\/\//iu,
    /\bimport\s*["'`]\s*(?:https?:)?\/\//iu,
    /\b(?:import|importScripts)\s*\(\s*["'`]\s*(?:https?:)?\/\//iu,
    /\bfrom\s*["'`]\s*(?:https?:)?\/\//iu,
    /\b(?:SharedWorker|Worker)\s*\(\s*["'`]\s*(?:https?:)?\/\//iu,
    /\bnew\s+URL\s*\(\s*["'`]\s*(?:https?:)?\/\//iu,
    /\b(?:eval|Function)\s*\(\s*["'`][^"'`]*(?:https?:)?\/\//iu,
    /\bfetch\s*\(\s*["'`]\s*(?:https?:)?\/\//iu,
    /\b(?:src|href)\s*=\s*["'`]\s*(?:https?:)?\/\//iu,
  ];
  if (
    patterns.some((pattern) => pattern.test(text)) ||
    (/\.m?js$/iu.test(relativePath) && hasRemoteExecutableSyntax(text))
  ) {
    throw new ArtifactError(`Remote executable code reference found in artifact: ${relativePath}`);
  }
}

function hasSourceMapDirective(text, parseAsJavaScript = false) {
  const embeddedLineDirective =
    /(?:^|\r?\n)[\t ]*\/\/[#@][\t ]*sourceMappingURL[\t ]*=/u.test(text);
  if (parseAsJavaScript) {
    const comments = [];
    parseJavaScript(text, comments);
    if (
      comments.some((comment) =>
        /^[\t ]*[#@][\t ]*sourceMappingURL[\t ]*=/u.test(comment.value),
      )
    ) return true;
    // A line directive inside a JavaScript string could become active when
    // evaluated by a local Worker, so retain this narrow raw check.
    return embeddedLineDirective;
  }

  // CSS directives are comments in their own grammar, not JavaScript comments.
  return (
    /\/\*[#@][\t ]*sourceMappingURL[\t ]*=/u.test(text) ||
    embeddedLineDirective
  );
}

function hasRemoteExecutableSyntax(text) {
  const source = parseJavaScript(text);
  const stack = [source];

  while (stack.length > 0) {
    const node = stack.pop();
    if (!node || typeof node !== 'object') continue;
    if (Array.isArray(node)) {
      stack.push(...node);
      continue;
    }

    if (isRemoteExecutableNode(node)) return true;
    for (const value of Object.values(node)) {
      if (value && typeof value === 'object') stack.push(value);
    }
  }
  return false;
}

function isRemoteExecutableNode(node) {
  if (
    (node.type === 'ImportDeclaration' ||
      node.type === 'ExportNamedDeclaration' ||
      node.type === 'ExportAllDeclaration') &&
    isRemoteReference(staticStringValue(node.source))
  ) return true;

  if (
    node.type === 'ImportExpression' &&
    isRemoteReference(staticUrlValue(node.source))
  ) return true;

  if (node.type === 'CallExpression') {
    const callee = expressionName(node.callee);
    const first = staticUrlValue(node.arguments[0]);
    if (
      (callee === 'fetch' || callee === 'importScripts') &&
      isRemoteReference(first)
    ) return true;
    if (
      (callee === 'eval' || callee === 'Function') &&
      containsRemoteReference(staticStringValue(node.arguments[0]))
    ) return true;
    if (callee === 'URL' && isRemoteReference(staticUrlConstructorValue(node.arguments))) {
      return true;
    }
    if (callee === 'setAttribute' || callee === 'setAttributeNS') {
      const nameIndex = callee === 'setAttribute' ? 0 : 1;
      const valueIndex = callee === 'setAttribute' ? 1 : 2;
      const attribute = staticStringValue(node.arguments[nameIndex])?.toLowerCase();
      if (
        isExecutableUrlAttribute(attribute) &&
        isRemoteReference(staticUrlValue(node.arguments[valueIndex]))
      ) return true;
    }
  }

  if (node.type === 'NewExpression') {
    const constructor = expressionName(node.callee);
    if (
      constructor === 'Function' &&
      node.arguments.some((argument) =>
        containsRemoteReference(staticStringValue(argument)),
      )
    ) return true;
    if (
      (constructor === 'Worker' || constructor === 'SharedWorker') &&
      isRemoteReference(staticUrlValue(node.arguments[0]))
    ) return true;
    if (
      constructor === 'URL' &&
      isRemoteReference(staticUrlConstructorValue(node.arguments))
    ) return true;
  }

  if (
    node.type === 'AssignmentExpression' &&
    isExecutableUrlAttribute(memberPropertyName(node.left)?.toLowerCase()) &&
    isRemoteReference(staticUrlValue(node.right))
  ) return true;

  return false;
}

function hasJavaScriptStringMarker(text, marker) {
  if (typeof text !== 'string') return false;
  const stack = [parseJavaScript(text)];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node || typeof node !== 'object') continue;
    if (Array.isArray(node)) {
      stack.push(...node);
      continue;
    }
    if (
      node.type === 'Literal' &&
      typeof node.value === 'string' &&
      node.value.includes(marker)
    ) return true;
    if (
      node.type === 'TemplateLiteral' &&
      staticStringValue(node)?.includes(marker)
    ) return true;
    for (const value of Object.values(node)) {
      if (value && typeof value === 'object') stack.push(value);
    }
  }
  return false;
}

function parseJavaScript(text, comments) {
  return parse(text, {
    ecmaVersion: 'latest',
    sourceType: 'module',
    allowHashBang: true,
    ...(comments ? { onComment: comments } : {}),
  });
}

function staticUrlValue(node) {
  if (
    node &&
    (node.type === 'NewExpression' || node.type === 'CallExpression') &&
    expressionName(node.callee) === 'URL'
  ) return staticUrlConstructorValue(node.arguments);
  return staticStringValue(node);
}

function staticUrlConstructorValue(argumentsList = []) {
  const reference = staticStringValue(argumentsList[0]);
  const base = staticStringValue(argumentsList[1]);
  if (reference === undefined || base === undefined) return reference;
  try {
    return new URL(reference, base).href;
  } catch {
    return reference;
  }
}

function staticStringValue(node) {
  if (!node) return undefined;
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node.type === 'ParenthesizedExpression' || node.type === 'ChainExpression') {
    return staticStringValue(node.expression);
  }
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    const left = staticStringValue(node.left);
    const right = staticStringValue(node.right);
    return left === undefined || right === undefined ? undefined : left + right;
  }
  if (node.type === 'TemplateLiteral') {
    let value = '';
    for (let index = 0; index < node.quasis.length; index += 1) {
      value += node.quasis[index].value.cooked ?? node.quasis[index].value.raw;
      if (index >= node.expressions.length) continue;
      const expression = staticStringValue(node.expressions[index]);
      if (expression === undefined) return undefined;
      value += expression;
    }
    return value;
  }
  return undefined;
}

function expressionName(node) {
  if (node?.type === 'Identifier') return node.name;
  return memberPropertyName(node);
}

function memberPropertyName(node) {
  if (node?.type !== 'MemberExpression') return undefined;
  if (!node.computed && node.property.type === 'Identifier') {
    return node.property.name;
  }
  return staticStringValue(node.property);
}

function isExecutableUrlAttribute(value) {
  return value === 'src' || value === 'href' || value?.endsWith(':href');
}

function isRemoteReference(value) {
  return typeof value === 'string' && /^(?:https?:)?\/\//iu.test(value.trim());
}

function containsRemoteReference(value) {
  return typeof value === 'string' && /(?:https?:)?\/\//iu.test(value);
}

function formatDifferences(differences) {
  const labels = {
    missing: 'missing',
    unexpected: 'unexpected',
    'type-changed': 'type changed',
    'byte-changed': 'content changed',
  };
  return differences.map(
    (difference) => `- ${labels[difference.kind] ?? difference.kind}: ${difference.path}`,
  );
}

async function withTemporaryDirectory(callback) {
  const temporaryRoot = await mkdtemp(
    path.join(tmpdir(), 'simul-extension-artifact-'),
  );
  try {
    return await callback(temporaryRoot);
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
}

async function runProcess(command, args, options) {
  await new Promise((resolve, reject) => {
    const child = spawn(command, args, { ...options, stdio: 'inherit' });
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      if (code === 0) resolve();
      else {
        reject(
          new ArtifactError(
            `Production extension build failed${signal ? ` (${signal})` : ` (exit ${code ?? 'unknown'})`}.`,
          ),
        );
      }
    });
  });
}

async function safeLstat(target) {
  try {
    return await lstat(target);
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined;
    throw error;
  }
}

async function removeDirectory(target) {
  await rm(target, { recursive: true, force: true });
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidChromeExtensionVersion(value) {
  if (typeof value !== 'string') return false;
  const components = value.split('.');
  return (
    components.length >= 1 &&
    components.length <= 4 &&
    components.some((component) => Number(component) !== 0) &&
    components.every(
      (component) =>
        /^(?:0|[1-9]\d*)$/u.test(component) && Number(component) <= 65_535,
    )
  );
}

function errorMessage(error) {
  return error instanceof Error && error.message
    ? error.message
    : 'Unknown artifact verification error.';
}

/**
 * The editions a checkout keeps. The private working repository keeps both;
 * the public repository is made without dist/chrome-dev and without _dev/
 * (_dev/public-exclude.txt), so there only the public edition is built and
 * checked. A checkout that has dist/chrome-dev always checks it.
 */
export async function defaultArtifactEditions(projectRoot = PROJECT_ROOT) {
  const root = path.resolve(projectRoot);
  const keepsDevEdition =
    (await safeLstat(canonicalArtifactDirectory(root, 'dev'))) !== undefined ||
    (await safeLstat(path.join(root, '_dev', 'public-exclude.txt'))) !== undefined;
  return keepsDevEdition ? ARTIFACT_EDITIONS : Object.freeze(['public']);
}

async function main() {
  const command = process.argv[2];
  // Every edition this checkout keeps; `check public` or `sync dev` limits
  // it to one.
  const editions = process.argv[3]
    ? [assertArtifactEdition(process.argv[3])]
    : await defaultArtifactEditions();
  if (command === 'check') {
    for (const edition of editions) {
      const { committedDirectory } = await checkArtifact({ edition });
      console.log(
        `Verified committed Chrome artifact (${edition} edition): ${committedDirectory}`,
      );
    }
    return;
  }
  if (command === 'sync') {
    for (const edition of editions) {
      const target = await syncArtifact({ edition });
      console.log(
        `Synchronized validated Chrome artifact (${edition} edition): ${target}`,
      );
    }
    return;
  }
  throw new ArtifactError(
    'Usage: node tools/extension-artifact.mjs <check|sync> [public|dev]',
  );
}

const invokedPath = process.argv[1]
  ? pathToFileURL(path.resolve(process.argv[1])).href
  : '';
if (import.meta.url === invokedPath) {
  main().catch((error) => {
    console.error(`Artifact error: ${errorMessage(error)}`);
    process.exitCode = 1;
  });
}
