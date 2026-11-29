import {
  access,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  ARTIFACT_EDITIONS,
  PUBLIC_EDITION_FORBIDDEN_MARKERS,
  REQUIRED_ICON_SIZES,
  APPROVED_EXTENSION_PAGE_CSP,
  APPROVED_OCR_PACKAGE_LOCK_METADATA,
  APPROVED_OCR_PERMISSIONS,
  APPROVED_HOST_PERMISSIONS,
  APPROVED_PERMISSIONS,
  DEFAULT_OCR_PROVIDER_IDS,
  FORBIDDEN_LEGACY_REPLICA_BUNDLES,
  MAX_UNPACKED_ARTIFACT_BYTES,
  REQUIRED_OCR_RUNTIME_MARKERS,
  REQUIRED_RELEASE_LEGAL_FILES,
  REQUIRED_ISOLATED_SANDBOX_MARKERS,
  REQUIRED_REPLICA_RUNTIME_MARKERS,
  REQUIRED_UNLISTED_BUNDLES,
  assertOcrProviderDependenciesApproved,
  assertCanonicalSyncTarget,
  buildProductionArtifact,
  canonicalArtifactDirectory,
  checkArtifact,
  compareArtifactDirectories,
  defaultArtifactEditions,
  releaseBuildEnvironment,
  syncArtifact,
  validateArtifact,
} from '../tools/extension-artifact.mjs';

const cleanupDirectories = [];

afterEach(async () => {
  await Promise.all(
    cleanupDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe('validateArtifact', () => {
  it('compares legal files against the caller\'s project root, not the tool\'s checkout', async () => {
    const artifact = await createTemporaryArtifact();
    const reviewedRoot = await createTemporaryDirectory('simul-project-');
    for (const legalFile of REQUIRED_RELEASE_LEGAL_FILES) {
      await cp(
        path.resolve(legalFile.sourcePath),
        path.join(reviewedRoot, legalFile.sourcePath),
      );
    }

    await expect(
      validateArtifact(artifact, { projectRoot: reviewedRoot }),
    ).resolves.toMatchObject({ directory: artifact });

    await writeFile(path.join(reviewedRoot, 'LICENSE'), 'a different reviewed license');
    await expect(
      validateArtifact(artifact, { projectRoot: reviewedRoot }),
    ).rejects.toThrow(/differs from its reviewed source: LICENSE/u);

    await rm(path.join(reviewedRoot, 'LICENSE'));
    await expect(
      validateArtifact(artifact, { projectRoot: reviewedRoot }),
    ).rejects.toThrow(/ENOENT/u);
  });

  it('compares the packaged OCR runtime against the caller\'s vendor manifests', async () => {
    const artifact = await createTemporaryOcrArtifact();
    const reviewedRoot = await createTemporaryDirectory('simul-project-');
    for (const legalFile of REQUIRED_RELEASE_LEGAL_FILES) {
      await cp(
        path.resolve(legalFile.sourcePath),
        path.join(reviewedRoot, legalFile.sourcePath),
      );
    }
    await mkdir(path.join(reviewedRoot, 'vendor/ocr/tesseract'), { recursive: true });
    for (const vendorFile of [
      'vendor/ocr/tesseract/asset-manifest.json',
      'vendor/ocr/THIRD_PARTY_NOTICES.md',
    ]) {
      await cp(path.resolve(vendorFile), path.join(reviewedRoot, vendorFile));
    }

    await expect(
      validateArtifact(artifact, { projectRoot: reviewedRoot }),
    ).resolves.toMatchObject({ ocrEnabled: true });

    await writeFile(
      path.join(reviewedRoot, 'vendor/ocr/tesseract/asset-manifest.json'),
      '{"assets":[]}',
    );
    await expect(
      validateArtifact(artifact, { projectRoot: reviewedRoot }),
    ).rejects.toThrow(/reviewed vendor manifest/u);
  });

  it('accepts a complete, local MV3 artifact with the approved boundary', async () => {
    const artifact = await createTemporaryArtifact();

    const validation = await validateArtifact(artifact);

    expect(validation.manifest).toMatchObject({
      manifest_version: 3,
      minimum_chrome_version: '141',
      permissions: APPROVED_PERMISSIONS,
      host_permissions: APPROVED_HOST_PERMISSIONS,
    });
    expect(validation.files).toContain('manifest.json');
    expect(validation.files).toContain('assets/popup.css');
    for (const legalFile of REQUIRED_RELEASE_LEGAL_FILES) {
      expect(validation.files).toContain(legalFile.artifactPath);
    }
    for (const bundle of REQUIRED_UNLISTED_BUNDLES) {
      expect(validation.files).toContain(bundle);
    }
  });

  it.each([
    ['missing', undefined],
    ['empty', '   '],
    ['a different numeric prefix', '0.2.0 beta'],
  ])('rejects %s version_name identity', async (_case, versionName) => {
    const artifact = await createTemporaryArtifact({
      manifest: { version_name: versionName },
    });

    await expect(validateArtifact(artifact)).rejects.toThrow(
      /version_name must be non-empty and begin with the exact numeric version/u,
    );
  });

  it.each(REQUIRED_RELEASE_LEGAL_FILES)(
    'rejects a missing or changed $artifactPath',
    async (legalFile) => {
      const missingArtifact = await createTemporaryArtifact();
      await rm(path.join(missingArtifact, legalFile.artifactPath));
      await expect(validateArtifact(missingArtifact)).rejects.toThrow(
        /missing required legal file/u,
      );

      const changedArtifact = await createTemporaryArtifact();
      await writeFile(
        path.join(changedArtifact, legalFile.artifactPath),
        'changed legal text',
      );
      await expect(validateArtifact(changedArtifact)).rejects.toThrow(
        /differs from its reviewed source/u,
      );
    },
  );

  it('accepts only the exact packaged Tesseract profile and detects asset drift', async () => {
    const artifact = await createTemporaryOcrArtifact();

    await expect(validateArtifact(artifact)).resolves.toMatchObject({
      ocrEnabled: true,
      ocrProviderIds: DEFAULT_OCR_PROVIDER_IDS,
    });

    await writeFile(
      path.join(artifact, 'ocr/tesseract/licenses/WORKER_THIRD_PARTY.txt'),
      'changed',
    );
    await expect(validateArtifact(artifact)).rejects.toThrow(
      /byte count changed|hash changed/u,
    );
  });

  it('requires the offscreen entry module graph to contain the OCR runtime', async () => {
    const artifact = await createTemporaryOcrArtifact();
    await writeFile(
      path.join(artifact, 'offscreen.html'),
      [
        '<script type="module" src="/offscreen.js"></script>',
        '<link rel="modulepreload" href="/host.js">',
      ].join(''),
    );
    await writeFile(
      path.join(artifact, 'offscreen.js'),
      'console.info("no-op offscreen entry");',
    );

    await expect(validateArtifact(artifact)).rejects.toThrow(
      /OCR compute host is missing required immutable runtime marker/u,
    );
  });

  it.each([
    ['drifted', 'changed notices'],
    ['empty', ''],
  ])('rejects %s packaged third-party notices', async (_label, contents) => {
    const artifact = await createTemporaryOcrArtifact();
    await writeFile(path.join(artifact, 'ocr/THIRD_PARTY_NOTICES.md'), contents);

    await expect(validateArtifact(artifact)).rejects.toThrow(
      'third-party notices differ from the reviewed vendor notices',
    );
  });

  it('requires Chrome 141, the first with a per-window side panel close (D176)', async () => {
    for (const version of ['138', '140', '140.0.7339.80']) {
      const older = await createTemporaryArtifact({
        manifest: { minimum_chrome_version: version },
      });
      await expect(validateArtifact(older), version).rejects.toThrow(
        'manifest.json must require Chrome 141 or newer.',
      );
    }
    const newer = await createTemporaryArtifact({
      manifest: { minimum_chrome_version: '142' },
    });
    await expect(validateArtifact(newer)).resolves.toBeDefined();
  });

  it('rejects excess required permissions and required host permissions', async () => {
    const excess = await createTemporaryArtifact({
      manifest: { permissions: [...APPROVED_PERMISSIONS, 'tabs'] },
    });
    await expect(validateArtifact(excess)).rejects.toThrow(
      'permissions must be exactly',
    );

    const hostAccess = await createTemporaryArtifact({
      manifest: { optional_host_permissions: ['<all_urls>'] },
    });
    await expect(validateArtifact(hostAccess)).rejects.toThrow(
      'must not contain optional_host_permissions',
    );
  });

  it('rejects a toolbar popup that would reintroduce a surface chooser', async () => {
    const artifact = await createTemporaryArtifact({
      manifest: { action: { default_popup: 'popup.html' } },
    });
    await expect(validateArtifact(artifact)).rejects.toThrow(
      'must launch the saved companion surface directly',
    );
  });

  it('requires the complete OCR profile and rejects OCR runtime drift when disabled', async () => {
    const offscreenPermission = await createTemporaryArtifact({
      manifest: { permissions: [...APPROVED_PERMISSIONS, 'offscreen'] },
    });
    await expect(validateArtifact(offscreenPermission)).rejects.toThrow(
      'requires the packaged offscreen.html',
    );

    const relaxedCsp = await createTemporaryOcrArtifact();
    const relaxedManifestPath = path.join(relaxedCsp, 'manifest.json');
    const relaxedManifest = JSON.parse(
      await readFile(relaxedManifestPath, 'utf8'),
    );
    relaxedManifest.content_security_policy.extension_pages =
      `${APPROVED_EXTENSION_PAGE_CSP} connect-src https://example.com`;
    await writeFile(relaxedManifestPath, JSON.stringify(relaxedManifest));
    await expect(validateArtifact(relaxedCsp)).rejects.toThrow(
      'requires the exact extension page CSP',
    );

    for (const filename of [
      'offscreen.html',
      'ocr-worker.js',
      'worker.js',
      'models/latin.onnx',
      'weights/latin.txt',
      'runtime/latin.model',
      'runtime/latin.bin',
      'runtime/latin.ort',
      'runtime/latin.tflite',
      'tessdata/jpn.traineddata',
      'runtime/core.wasm',
      'ocr/readme.md',
      'ocr/NOTICE',
    ]) {
      const artifact = await createTemporaryArtifact();
      const absolutePath = path.join(artifact, filename);
      await mkdir(path.dirname(absolutePath), { recursive: true });
      await writeFile(
        absolutePath,
        /\.m?js$/u.test(filename)
          ? 'console.info("not a real runtime");'
          : 'not a real runtime',
      );
      await expect(validateArtifact(artifact)).rejects.toThrow(
        /OCR runtime|OCR compute-host/u,
      );
    }
  });

  it.each([
    [undefined, 'missing'],
    [['http://*/*', 'https://*/*'], 'legacy wildcard pair'],
    [
      [...APPROVED_HOST_PERMISSIONS, 'https://example.com/*'],
      'excess site access',
    ],
    [
      [
        APPROVED_HOST_PERMISSIONS[0],
        APPROVED_HOST_PERMISSIONS[0],
      ],
      'duplicate access',
    ],
  ])('rejects %s host permissions (%s)', async (permissions) => {
    const artifact = await createTemporaryArtifact({
      manifest: { host_permissions: permissions },
    });

    await expect(validateArtifact(artifact)).rejects.toThrow(
      'host_permissions must be exactly',
    );
  });

  it('rejects optional named permissions outside the approved boundary', async () => {
    const artifact = await createTemporaryArtifact({
      manifest: { optional_permissions: ['tabs'] },
    });

    await expect(validateArtifact(artifact)).rejects.toThrow(
      'must not contain optional_permissions',
    );
  });

  it.each([
    [{ name: '' }, 'name must be a non-empty string'],
    [{ version: '01.2.3' }, 'version must contain'],
    [{ version: '0.0.0' }, 'version must contain'],
    [{ version: '65536' }, 'version must contain'],
  ])('rejects an invalid required manifest identity field', async (manifest, message) => {
    const artifact = await createTemporaryArtifact({ manifest });

    await expect(validateArtifact(artifact)).rejects.toThrow(message);
  });

  it('scans a manifest service worker as executable even without a file extension', async () => {
    const artifact = await createTemporaryArtifact({
      manifest: { background: { service_worker: 'worker' } },
    });
    await writeFile(
      path.join(artifact, 'worker'),
      'import "https://example.com/remote.js";',
    );

    await expect(validateArtifact(artifact)).rejects.toThrow(
      'Remote executable code reference',
    );
  });

  it.each([
    [
      'an unquoted remote script',
      '<script src=https://example.com/app.js></script>',
      'Remote artifact reference',
    ],
    [
      'a missing srcset candidate',
      '<img srcset="/missing-1.png 1x, /missing-2.png 2x">',
      'missing-1.png',
    ],
    [
      'a missing video poster',
      '<video poster="/missing-poster.png"></video>',
      'missing-poster.png',
    ],
    [
      'a missing object resource',
      '<object data="/missing-document.pdf"></object>',
      'missing-document.pdf',
    ],
  ])('rejects HTML containing %s', async (_label, popupHtml, message) => {
    const artifact = await createTemporaryArtifact();
    await writeFile(path.join(artifact, 'popup.html'), popupHtml);

    await expect(validateArtifact(artifact)).rejects.toThrow(message);
  });

  it('rejects maps, environment files, key material, and remote executable code', async () => {
    const mapArtifact = await createTemporaryArtifact();
    await writeFile(path.join(mapArtifact, 'side.js.map'), '{}');
    await expect(validateArtifact(mapArtifact)).rejects.toThrow(
      'Source map is forbidden',
    );

    const mapReferenceArtifact = await createTemporaryArtifact();
    await writeFile(
      path.join(mapReferenceArtifact, 'side.js'),
      `console.info(${JSON.stringify(REQUIRED_REPLICA_RUNTIME_MARKERS[1])});\n//# sourceMappingURL=side.js.map`,
    );
    await expect(validateArtifact(mapReferenceArtifact)).rejects.toThrow(
      'Source map reference is forbidden',
    );

    const inlineMapReferenceArtifact = await createTemporaryArtifact();
    await writeFile(
      path.join(inlineMapReferenceArtifact, 'side.js'),
      `console.info(${JSON.stringify(REQUIRED_REPLICA_RUNTIME_MARKERS[1])}); //# sourceMappingURL=side.js.map`,
    );
    await expect(validateArtifact(inlineMapReferenceArtifact)).rejects.toThrow(
      'Source map reference is forbidden',
    );

    const inertMapSyntaxArtifact = await createTemporaryArtifact();
    await writeFile(
      path.join(inertMapSyntaxArtifact, 'popup.js'),
      'const generatedCss = "/*# sourceMappingURL="; console.info(generatedCss);',
    );
    await expect(validateArtifact(inertMapSyntaxArtifact)).resolves.toBeDefined();

    const environmentArtifact = await createTemporaryArtifact();
    await writeFile(path.join(environmentArtifact, '.env.production'), 'TOKEN=x');
    await expect(validateArtifact(environmentArtifact)).rejects.toThrow(
      'Secret or key file is forbidden',
    );

    const keyArtifact = await createTemporaryArtifact();
    await writeFile(
      path.join(keyArtifact, 'popup.js'),
      '-----BEGIN PRIVATE KEY-----\nnot-a-real-key',
    );
    await expect(validateArtifact(keyArtifact)).rejects.toThrow(
      'Possible credential material',
    );

    const remoteArtifact = await createTemporaryArtifact();
    await writeFile(
      path.join(remoteArtifact, 'popup.html'),
      '<script src="https://example.com/app.js"></script>',
    );
    await expect(validateArtifact(remoteArtifact)).rejects.toThrow(
      'Remote executable code reference',
    );
  });

  it('lets a page link to the privacy policy, and to nothing else remote', async () => {
    const policy = 'https://github.com/aredna/simul/blob/main/PRIVACY.md';
    const validate = async (html) => {
      const artifact = await createTemporaryArtifact();
      await writeFile(path.join(artifact, 'popup.html'), html);
      return validateArtifact(artifact);
    };
    await expect(validate(`<a class="x" href="${policy}" target="_blank">Privacy</a>`))
      .resolves.toBeDefined();
    for (const html of [
      `<a href="https://example.com/">other</a>`,
      `<a href="${policy}?more">not the same address</a>`,
      `<link rel="stylesheet" href="${policy}">`,
      `<script src="${policy}"></script>`,
      `<area href="${policy}">`,
    ]) {
      await expect(validate(html), html).rejects.toThrow('Remote executable code reference');
    }
  });

  it('requires the packaged isolated mirror and local runtime markers', async () => {
    const missingMirror = await createTemporaryArtifact();
    await rm(path.join(missingMirror, REQUIRED_UNLISTED_BUNDLES[0]));
    await expect(validateArtifact(missingMirror)).rejects.toThrow(
      'missing required local bundle',
    );

    const missingViewerBridge = await createTemporaryArtifact();
    await rm(path.join(missingViewerBridge, 'pdf-viewer-bridge.js'));
    await expect(validateArtifact(missingViewerBridge)).rejects.toThrow(
      'missing required local bundle: pdf-viewer-bridge.js',
    );

    const missingMarker = await createTemporaryArtifact();
    await writeFile(path.join(missingMarker, 'side.js'), 'console.info("side");');
    await expect(validateArtifact(missingMarker)).rejects.toThrow(
      'missing required local replica runtime marker',
    );

    const misplacedMirrorMarker = await createTemporaryArtifact();
    await writeFile(
      path.join(misplacedMirrorMarker, REQUIRED_UNLISTED_BUNDLES[0]),
      'console.info("mirror missing");',
    );
    await writeFile(
      path.join(misplacedMirrorMarker, 'side.js'),
      `console.info(${JSON.stringify(REQUIRED_REPLICA_RUNTIME_MARKERS)});`,
    );
    await expect(validateArtifact(misplacedMirrorMarker)).rejects.toThrow(
      REQUIRED_REPLICA_RUNTIME_MARKERS[0],
    );

    const commentOnlyMirrorMarker = await createTemporaryArtifact();
    await writeFile(
      path.join(commentOnlyMirrorMarker, REQUIRED_UNLISTED_BUNDLES[0]),
      `// ${REQUIRED_REPLICA_RUNTIME_MARKERS[0]}\nconsole.info("mirror");`,
    );
    await expect(validateArtifact(commentOnlyMirrorMarker)).rejects.toThrow(
      REQUIRED_REPLICA_RUNTIME_MARKERS[0],
    );

    const commentOnlyIsolatedMarker = await createTemporaryArtifact();
    await writeFile(
      path.join(commentOnlyIsolatedMarker, 'side.js'),
      `// ${REQUIRED_REPLICA_RUNTIME_MARKERS[1]}\nconsole.info("side");`,
    );
    await expect(validateArtifact(commentOnlyIsolatedMarker)).rejects.toThrow(
      REQUIRED_REPLICA_RUNTIME_MARKERS[1],
    );

    const missingSandboxMarker = await createTemporaryArtifact();
    await writeFile(
      path.join(missingSandboxMarker, 'side.js'),
      `console.info(${JSON.stringify([
        REQUIRED_REPLICA_RUNTIME_MARKERS[1],
      ])});`,
    );
    await expect(validateArtifact(missingSandboxMarker)).rejects.toThrow(
      'isolated iframe sandbox/CSP markers',
    );
  });

  it.each(FORBIDDEN_LEGACY_REPLICA_BUNDLES)(
    'rejects the removed replica bundle %s',
    async (bundle) => {
      const artifact = await createTemporaryArtifact();
      await writeFile(path.join(artifact, bundle), 'console.info("legacy");');
      await expect(validateArtifact(artifact)).rejects.toThrow(
        'forbidden legacy replica bundle',
      );
    },
  );

  it.each([
    'fetch("https://cdn.example.test/runtime.wasm")',
    'fetch(`https://cdn.example.test/runtime.wasm`)',
    'fetch("https:" + "//cdn.example.test/runtime.wasm")',
    'new URL("https://cdn.example.test/runtime.js", import.meta.url)',
    'new Worker(`https://cdn.example.test/runtime.js`)',
    'new SharedWorker("https:" + "//cdn.example.test/runtime.js")',
    'new Worker(new URL("./runtime.js", "https://cdn.example.test/"))',
    'importScripts("https:" + "//cdn.example.test/runtime.js")',
    'import("https://cdn.example.test/runtime.js")',
    'import runtime from "https://cdn.example.test/runtime.js"',
    'export { runtime } from "https://cdn.example.test/runtime.js"',
    'new Function(`return import("${"https:" + "//cdn.example.test/runtime.js"}")`)',
    'script["src"]="https://cdn.example.test/runtime.js"',
    'script.setAttribute("src", `https://cdn.example.test/runtime.js`)',
    'script.setAttributeNS(null, "xlink:href", "https://cdn.example.test/runtime.js")',
  ])('rejects a remote executable fallback: %s', async (source) => {
    const artifact = await createTemporaryArtifact();
    await writeFile(
      path.join(artifact, 'side.js'),
      `${source};console.info(${JSON.stringify(REQUIRED_REPLICA_RUNTIME_MARKERS)});`,
    );

    await expect(validateArtifact(artifact)).rejects.toThrow(
      'Remote executable code reference',
    );
  });

  it('rejects symlinks and missing referenced assets', async () => {
    const symlinkArtifact = await createTemporaryArtifact();
    await symlink(
      path.join(symlinkArtifact, 'popup.js'),
      path.join(symlinkArtifact, 'linked.js'),
    );
    await expect(validateArtifact(symlinkArtifact)).rejects.toThrow(
      'Symlink is forbidden',
    );

    const missingArtifact = await createTemporaryArtifact();
    await rm(path.join(missingArtifact, 'assets', 'popup.css'));
    await expect(validateArtifact(missingArtifact)).rejects.toThrow(
      'Referenced artifact file is missing',
    );
  });

  it.each([
    ['production.env', 'SETTING=value'],
    ['.npmrc', '//registry.example.test/:_authToken=value'],
    ['notes.txt', `ghp_${'a'.repeat(36)}`],
    ['settings.txt', `AIza${'a'.repeat(35)}`],
    ['headers.txt', `authorization = Bearer ${'a'.repeat(24)}`],
  ])('rejects private configuration or credential material in %s', async (filename, contents) => {
    const artifact = await createTemporaryArtifact();
    await writeFile(path.join(artifact, filename), contents);

    await expect(validateArtifact(artifact)).rejects.toThrow(
      /Secret or key file|Possible credential material/u,
    );
  });
});

describe('packaged pdf.js', () => {
  it('accepts the exact reviewed pdf.js set with the Wasm CSP', async () => {
    const artifact = await createTemporaryPdfjsArtifact();

    await expect(validateArtifact(artifact)).resolves.toMatchObject({
      pdfjs: true,
      ocrEnabled: false,
    });
  });

  it('requires the exact extension page CSP whenever pdf.js ships', async () => {
    const artifact = await createTemporaryPdfjsArtifact({
      manifest: { content_security_policy: undefined },
    });
    await expect(validateArtifact(artifact)).rejects.toThrow(
      'requires the exact extension page CSP',
    );

    const relaxed = await createTemporaryPdfjsArtifact({
      manifest: {
        content_security_policy: {
          extension_pages: `${APPROVED_EXTENSION_PAGE_CSP} connect-src *`,
        },
      },
    });
    await expect(validateArtifact(relaxed)).rejects.toThrow(
      'requires the exact extension page CSP',
    );
  });

  it('rejects the Wasm CSP when no Wasm runtime ships', async () => {
    const artifact = await createTemporaryArtifact({
      manifest: {
        content_security_policy: { extension_pages: APPROVED_EXTENSION_PAGE_CSP },
      },
    });

    await expect(validateArtifact(artifact)).rejects.toThrow(
      "must use Chrome's default extension page CSP",
    );
  });

  it.each([
    ['a changed byte', 'pdfjs/wasm/openjpeg.wasm', /pdf\.js asset (?:byte count|hash) changed/u],
    ['a missing file', 'pdfjs/cmaps/UniJIS-UTF16-H.bcmap', /missing declared asset/u],
    ['an undeclared file', 'pdfjs/wasm/quickjs-eval.wasm', /Unapproved pdf\.js runtime asset/u],
    ['changed notices', 'pdfjs/THIRD_PARTY_NOTICES.md', /differs from the reviewed vendor copy: pdfjs\/THIRD_PARTY_NOTICES\.md/u],
  ])('rejects %s under pdfjs/', async (label, filePath, message) => {
    const artifact = await createTemporaryPdfjsArtifact();
    const absolutePath = path.join(artifact, filePath);
    if (label === 'a missing file') await rm(absolutePath);
    else await writeFile(absolutePath, 'changed');

    await expect(validateArtifact(artifact)).rejects.toThrow(message);
  });

  it('rejects a same-size change and a missing manifest', async () => {
    const changed = await createTemporaryPdfjsArtifact();
    const wasmPath = path.join(changed, 'pdfjs/wasm/jbig2.wasm');
    const bytes = await readFile(wasmPath);
    bytes[bytes.length - 1] ^= 0xff;
    await writeFile(wasmPath, bytes);
    await expect(validateArtifact(changed)).rejects.toThrow('pdf.js asset hash changed');

    const unlisted = await createTemporaryPdfjsArtifact();
    await rm(path.join(unlisted, 'pdfjs/asset-manifest.json'));
    await expect(validateArtifact(unlisted)).rejects.toThrow(
      'missing required local asset: pdfjs/asset-manifest.json',
    );
  });

  it.each([
    [
      'a repeated CMap',
      (manifest) => {
        const cmaps = manifest.files.filter(({ role }) => role === 'cmap');
        Object.assign(cmaps[1], cmaps[0]);
      },
      /unapproved path, role, source, or ordering/u,
    ],
    [
      'an unreviewed URL in a module',
      (manifest, root) => {
        const shimPath = path.join(root, 'simul-shim.mjs');
        return readFile(shimPath, 'utf8').then(async (text) => {
          const changed = `${text}\nconst notes = "https://example.org/notes";\n`;
          await writeFile(shimPath, changed);
          const entry = manifest.files.find(({ path: assetPath }) => assetPath === 'simul-shim.mjs');
          manifest.totalBytes += Buffer.byteLength(changed) - entry.bytes;
          entry.bytes = Buffer.byteLength(changed);
          entry.sha256 = createHash('sha256').update(changed).digest('hex');
        });
      },
      /unreviewed URLs \(https:\/\/example\.org\/notes\)/u,
    ],
  ])('rejects %s even when the reviewed copy agrees', async (_label, mutate, message) => {
    const reviewedRoot = await createTemporaryProjectRoot('simul-project-');
    const reviewedPdfjs = path.join(reviewedRoot, 'vendor/pdfjs');
    await cp(path.resolve('vendor/pdfjs'), reviewedPdfjs, { recursive: true });
    const manifestPath = path.join(reviewedPdfjs, 'asset-manifest.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    await mutate(manifest, reviewedPdfjs);
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    const artifact = await createTemporaryArtifact({
      manifest: {
        content_security_policy: { extension_pages: APPROVED_EXTENSION_PAGE_CSP },
      },
    });
    await cp(reviewedPdfjs, path.join(artifact, 'pdfjs'), { recursive: true });

    await expect(
      validateArtifact(artifact, { projectRoot: reviewedRoot }),
    ).rejects.toThrow(message);
  });

  it('rejects pdf.js code bundled outside the pinned pdfjs/ files', async () => {
    const artifact = await createTemporaryPdfjsArtifact({
      popupScript: 'function f() { throw new Error("Worker was terminated."); }',
    });

    await expect(validateArtifact(artifact)).rejects.toThrow(
      'pdf.js code must load from the pinned pdfjs/ files, not be bundled: popup.js',
    );
  });

  it('keeps rejecting Wasm and worker files outside the approved pdf.js paths', async () => {
    for (const filename of ['runtime/core.wasm', 'pdf.worker.min.mjs', 'assets/simul-worker.mjs']) {
      const artifact = await createTemporaryPdfjsArtifact();
      const absolutePath = path.join(artifact, filename);
      await mkdir(path.dirname(absolutePath), { recursive: true });
      await writeFile(
        absolutePath,
        /\.m?js$/u.test(filename) ? 'console.info("worker");' : 'not a runtime',
      );
      await expect(validateArtifact(artifact), filename).rejects.toThrow(
        /OCR runtime|OCR compute-host/u,
      );
    }
  });

  it('rejects a pdf.js CDN reference in any executable', async () => {
    const artifact = await createTemporaryPdfjsArtifact({
      popupScript:
        'const base = "https://cdn.jsdelivr.net/npm/pdfjs-dist@6.3.289/build/";',
    });

    await expect(validateArtifact(artifact)).rejects.toThrow(
      'Remote pdf.js runtime reference',
    );
  });

  it('compares pdf.js against the caller\'s vendor copies', async () => {
    const artifact = await createTemporaryPdfjsArtifact();
    const reviewedRoot = await createTemporaryProjectRoot('simul-project-');
    await expect(
      validateArtifact(artifact, { projectRoot: reviewedRoot }),
    ).rejects.toThrow(/ENOENT/u);

    await cp(path.resolve('vendor/pdfjs'), path.join(reviewedRoot, 'vendor/pdfjs'), {
      recursive: true,
    });
    await expect(
      validateArtifact(artifact, { projectRoot: reviewedRoot }),
    ).resolves.toMatchObject({ pdfjs: true });

    await writeFile(
      path.join(reviewedRoot, 'vendor/pdfjs/asset-manifest.json'),
      '{"files":[]}',
    );
    await expect(
      validateArtifact(artifact, { projectRoot: reviewedRoot }),
    ).rejects.toThrow(/differs from the reviewed vendor copy: pdfjs\/asset-manifest\.json/u);
  });

  it('caps every build profile at 42 MiB', async () => {
    const artifact = await createTemporaryArtifact();
    await writeFile(
      path.join(artifact, 'assets', 'large.png'),
      Buffer.alloc(MAX_UNPACKED_ARTIFACT_BYTES),
    );

    await expect(validateArtifact(artifact)).rejects.toThrow(
      /Extension artifact is \d+ bytes; the approved maximum is 44040192 bytes/u,
    );
  });
});

describe('OCR provider package boundary', () => {
  it('requires exact approved provider pins and rejects every unapproved provider', async () => {
    await expect(
      assertOcrProviderDependenciesApproved(),
    ).resolves.toBeUndefined();

    const projectRoot = await createTemporaryDirectory('simul-ocr-deps-');
    const packageJson = {
      dependencies: {
        'tesseract.js': '7.0.0',
        'tesseract.js-core': '7.0.0',
      },
    };
    const packageLock = {
      packages: {
        '': { dependencies: { ...packageJson.dependencies } },
        ...Object.fromEntries(
          Object.entries(APPROVED_OCR_PACKAGE_LOCK_METADATA).map(
            ([name, metadata]) => [
              `node_modules/${name}`,
              { ...metadata },
            ],
          ),
        ),
      },
    };
    await writeFile(
      path.join(projectRoot, 'package.json'),
      JSON.stringify(packageJson),
    );
    await writeFile(
      path.join(projectRoot, 'package-lock.json'),
      JSON.stringify(packageLock),
    );
    await expect(
      assertOcrProviderDependenciesApproved(projectRoot),
    ).resolves.toBeUndefined();

    packageJson.dependencies['tesseract.js'] = '^7.0.0';
    await writeFile(
      path.join(projectRoot, 'package.json'),
      JSON.stringify(packageJson),
    );
    await expect(
      assertOcrProviderDependenciesApproved(projectRoot),
    ).rejects.toThrow('pinned exactly');

    packageJson.dependencies['tesseract.js'] = '7.0.0';
    packageJson.dependencies.localOcr = 'npm:tesseract.js@7.0.0';
    await writeFile(
      path.join(projectRoot, 'package.json'),
      JSON.stringify(packageJson),
    );
    await expect(
      assertOcrProviderDependenciesApproved(projectRoot),
    ).rejects.toThrow('cannot be aliased');

    delete packageJson.dependencies.localOcr;
    packageLock.packages[
      'node_modules/wrapper/node_modules/@xenova/transformers'
    ] = { version: '2.0.0' };
    await writeFile(
      path.join(projectRoot, 'package.json'),
      JSON.stringify(packageJson),
    );
    await writeFile(
      path.join(projectRoot, 'package-lock.json'),
      JSON.stringify(packageLock),
    );
    await expect(
      assertOcrProviderDependenciesApproved(projectRoot),
    ).rejects.toThrow('@xenova/transformers');
  });

  it.each([
    ['a missing resolved URL', 'tesseract.js', 'resolved', undefined],
    [
      'an alternate resolved URL',
      'tesseract.js-core',
      'resolved',
      'https://packages.example.test/tesseract.js-core-7.0.0.tgz',
    ],
    ['a missing integrity', 'tesseract.js', 'integrity', undefined],
    [
      'a changed integrity',
      'tesseract.js-core',
      'integrity',
      'sha512-not-the-reviewed-package',
    ],
  ])('rejects %s for an approved package', async (_label, name, field, value) => {
    const projectRoot = await createTemporaryDirectory('simul-ocr-provenance-');
    const dependencies = {
      'tesseract.js': '7.0.0',
      'tesseract.js-core': '7.0.0',
    };
    const packages = Object.fromEntries(
      Object.entries(APPROVED_OCR_PACKAGE_LOCK_METADATA).map(
        ([packageName, metadata]) => [
          `node_modules/${packageName}`,
          { ...metadata },
        ],
      ),
    );
    const metadata = packages[`node_modules/${name}`];
    if (value === undefined) delete metadata[field];
    else metadata[field] = value;

    await writeFile(
      path.join(projectRoot, 'package.json'),
      JSON.stringify({ dependencies }),
    );
    await writeFile(
      path.join(projectRoot, 'package-lock.json'),
      JSON.stringify({
        packages: {
          '': { dependencies: { ...dependencies } },
          ...packages,
        },
      }),
    );

    await expect(
      assertOcrProviderDependenciesApproved(projectRoot),
    ).rejects.toThrow(`exact approved OCR registry metadata: ${name}@`);
  });
});

describe('disabled OCR production profile', () => {
  it('omits the compute host, permission, and every OCR runtime asset but keeps pdf.js', async () => {
    const temporaryRoot = await createTemporaryDirectory('simul-disabled-build-');
    const artifact = await buildProductionArtifact({
      temporaryRoot,
      ocrEnabled: false,
    });

    const validation = await validateArtifact(artifact);

    expect(validation.ocrEnabled).toBe(false);
    expect(validation.pdfjs).toBe(true);
    expect(validation.manifest.version).toBe('0.7.2');
    expect(validation.manifest.version_name).toBe('0.7.2 beta');
    expect(validation.manifest.permissions).toEqual(APPROVED_PERMISSIONS);
    expect(validation.manifest.content_security_policy).toEqual({
      extension_pages: APPROVED_EXTENSION_PAGE_CSP,
    });
    expect(validation.files).toContain('pdfjs/pdf.min.mjs');
    expect(validation.files).not.toContain('offscreen.html');
    expect(validation.files.some((file) => file.startsWith('ocr/'))).toBe(false);
    const sidepanelHtml = await readFile(
      path.join(artifact, 'sidepanel.html'),
      'utf8',
    );
    expect(sidepanelHtml).toContain('id="build-version"');
    expect(sidepanelHtml).toContain('id="compact-refresh"');
    expect(sidepanelHtml).toContain('id="toolbar-progress"');
    expect(sidepanelHtml).toContain('id="toggle-quick-translate"');
    expect(sidepanelHtml).toContain('id="quick-translator"');
    expect(sidepanelHtml).toContain('id="toolbar-auto-detect"');
    expect(sidepanelHtml).toContain('id="toolbar-size-toggle"');
    expect(sidepanelHtml).toContain('id="toolbar-ocr-toggle"');
    expect(sidepanelHtml).toContain('id="toolbar-tab-follow"');
    const javaScriptSources = await Promise.all(
      validation.files
        .filter((file) => /\.m?js$/u.test(file))
        .map((file) => readFile(path.join(artifact, file), 'utf8')),
    );
    expect(
      javaScriptSources.some((source) =>
        source.includes('[Simul] Companion ready. '),
      ),
    ).toBe(true);
    expect(
      javaScriptSources.some((source) =>
        source.includes('[Simul] Background service worker ready. '),
      ),
    ).toBe(true);
    expect(javaScriptSources.some((source) => source.includes('Build ')))
      .toBe(true);
  }, 20_000);
});

describe('independent OCR production profiles', () => {
  it('uses one bounded production artifact workflow', async () => {
    expect(MAX_UNPACKED_ARTIFACT_BYTES).toBe(42 * 1024 * 1024);

    const packageManifest = JSON.parse(await readFile('package.json', 'utf8'));
    expect(packageManifest.scripts).toMatchObject({
      'artifact:check': 'node tools/extension-artifact.mjs check',
      'artifact:sync': 'node tools/extension-artifact.mjs sync',
      check: 'npm run typecheck && npm test && npm run artifact:check',
    });
  });

  it('builds and validates an asset-free Chrome TextDetector-only profile', async () => {
    const temporaryRoot = await createTemporaryDirectory('simul-text-detector-build-');
    const artifact = await buildProductionArtifact({
      temporaryRoot,
      ocrProviderIds: ['chrome-text-detector'],
    });

    const validation = await validateArtifact(artifact);

    expect(validation.ocrProviderIds).toEqual(['chrome-text-detector']);
    expect(validation.manifest.permissions).toEqual(APPROVED_OCR_PERMISSIONS);
    expect(validation.manifest.content_security_policy).toEqual({
      extension_pages: APPROVED_EXTENSION_PAGE_CSP,
    });
    expect(validation.pdfjs).toBe(true);
    expect(validation.files).toContain('offscreen.html');
    expect(validation.files.some((file) => file.startsWith('ocr/'))).toBe(false);

    const manifestPath = path.join(artifact, 'manifest.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    manifest.sandbox = { pages: ['sidepanel.html'] };
    await writeFile(manifestPath, JSON.stringify(manifest));
    await expect(validateArtifact(artifact)).rejects.toThrow(
      'must not package a sandbox page',
    );
  }, 20_000);

  it('builds and validates a packaged Tesseract-only profile', async () => {
    const temporaryRoot = await createTemporaryDirectory('simul-tesseract-build-');
    const artifact = await buildProductionArtifact({
      temporaryRoot,
      ocrProviderIds: ['tesseract'],
    });

    const validation = await validateArtifact(artifact);

    expect(validation.ocrProviderIds).toEqual(['tesseract']);
    expect(validation.manifest.permissions).toEqual(APPROVED_OCR_PERMISSIONS);
    expect(validation.manifest.content_security_policy).toEqual({
      extension_pages: APPROVED_EXTENSION_PAGE_CSP,
    });
    expect(validation.files).toContain('ocr/tesseract/asset-manifest.json');
    expect(validation.files).toContain('pdfjs/asset-manifest.json');
  }, 20_000);

  it('rejects duplicate or unknown requested providers before building', async () => {
    const temporaryRoot = await createTemporaryDirectory('simul-invalid-ocr-build-');
    await expect(
      buildProductionArtifact({
        temporaryRoot,
        ocrProviderIds: ['tesseract', 'tesseract'],
      }),
    ).rejects.toThrow('must not contain duplicate');
    await expect(
      buildProductionArtifact({
        temporaryRoot,
        ocrProviderIds: ['transformers'],
      }),
    ).rejects.toThrow('Unknown or unimplemented OCR provider ID');
  });
});

describe('compareArtifactDirectories', () => {
  it('reports every missing, unexpected, and byte-different path deterministically', async () => {
    const expected = await createTemporaryArtifact();
    const actual = await createTemporaryArtifact();
    await rm(path.join(actual, 'side.js'));
    await writeFile(path.join(actual, 'unexpected.txt'), 'extra');
    await writeFile(path.join(actual, 'popup.js'), 'changed');

    await expect(compareArtifactDirectories(expected, actual)).resolves.toEqual([
      { kind: 'byte-changed', path: 'popup.js' },
      { kind: 'missing', path: 'side.js' },
      { kind: 'unexpected', path: 'unexpected.txt' },
    ]);
  });
});

describe('artifact orchestration', () => {
  it('checks through a temporary build without mutating the committed artifact and cleans up', async () => {
    const projectRoot = await createTemporaryProjectRoot('simul-project-');
    const committed = canonicalArtifactDirectory(projectRoot);
    await createValidArtifact(committed);
    const before = await readFile(path.join(committed, 'popup.js'));
    let observedTemporaryRoot;

    const result = await checkArtifact({
      projectRoot,
      buildArtifact: async ({ temporaryRoot }) => {
        observedTemporaryRoot = temporaryRoot;
        const built = path.join(temporaryRoot, 'built');
        await createValidArtifact(built);
        return built;
      },
    });

    expect(result).toEqual({ committedDirectory: committed });
    expect(await readFile(path.join(committed, 'popup.js'))).toEqual(before);
    await expect(access(observedTemporaryRoot)).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('fails stale checks actionably without changing the release', async () => {
    const projectRoot = await createTemporaryProjectRoot('simul-stale-');
    const committed = canonicalArtifactDirectory(projectRoot);
    await createValidArtifact(committed, {
      popupScript: 'console.info("committed");',
    });

    await expect(
      checkArtifact({
        projectRoot,
        buildArtifact: async ({ temporaryRoot }) => {
          const built = path.join(temporaryRoot, 'built');
          await createValidArtifact(built, {
            popupScript: 'console.info("fresh build");',
          });
          return built;
        },
      }),
    ).rejects.toThrow(/content changed: popup\.js[\s\S]*artifact:sync/u);
    expect(await readFile(path.join(committed, 'popup.js'), 'utf8')).toBe(
      'console.info("committed");',
    );
  });

  it('reports an unsafe fresh build as a source problem instead of recommending sync', async () => {
    const projectRoot = await createTemporaryProjectRoot('simul-invalid-build-');
    const committed = canonicalArtifactDirectory(projectRoot);
    await createValidArtifact(committed);

    let error;
    try {
      await checkArtifact({
        projectRoot,
        buildArtifact: async ({ temporaryRoot }) => {
          const built = path.join(temporaryRoot, 'built');
          await createValidArtifact(built);
          await writeFile(path.join(built, '.env'), 'SECRET=value');
          return built;
        },
      });
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(Error);
    expect(error.message).toMatch(/Fresh production build is unsafe or invalid/u);
    expect(error.message).toMatch(/Fix the source or build configuration/u);
    expect(error.message).not.toContain('npm run artifact:sync');
  });

  it('synchronizes only the exact canonical directory and preserves unrelated paths', async () => {
    const projectRoot = await createTemporaryProjectRoot('simul-sync-');
    const committed = canonicalArtifactDirectory(projectRoot);
    await createValidArtifact(committed, { popupScript: 'console.info("old");' });
    const unrelated = path.join(projectRoot, 'dist', 'keep.txt');
    await writeFile(unrelated, 'untouched');

    await syncArtifact({
      projectRoot,
      buildArtifact: async ({ temporaryRoot }) => {
        const built = path.join(temporaryRoot, 'built');
        await createValidArtifact(built, { popupScript: 'console.info("new");' });
        return built;
      },
    });

    expect(await readFile(path.join(committed, 'popup.js'), 'utf8')).toBe(
      'console.info("new");',
    );
    expect(await readFile(unrelated, 'utf8')).toBe('untouched');
    await expect(
      assertCanonicalSyncTarget(path.join(projectRoot, 'dist', 'wrong'), projectRoot),
    ).rejects.toThrow('Refusing artifact sync outside exact target');
  });

  it('does not replace the existing release when the new build is unsafe', async () => {
    const projectRoot = await createTemporaryProjectRoot('simul-unsafe-sync-');
    const committed = canonicalArtifactDirectory(projectRoot);
    await createValidArtifact(committed, {
      popupScript: 'console.info("known-good");',
    });

    await expect(
      syncArtifact({
        projectRoot,
        buildArtifact: async ({ temporaryRoot }) => {
          const built = path.join(temporaryRoot, 'built');
          await createValidArtifact(built, {
            popupScript: 'console.info("unsafe replacement");',
          });
          await writeFile(path.join(built, '.env'), 'SECRET=value');
          return built;
        },
      }),
    ).rejects.toThrow('Secret or key file is forbidden');
    expect(await readFile(path.join(committed, 'popup.js'), 'utf8')).toBe(
      'console.info("known-good");',
    );
  });

  it('restores the previous release when post-promotion validation fails', async () => {
    const projectRoot = await createTemporaryProjectRoot('simul-restore-sync-');
    const committed = canonicalArtifactDirectory(projectRoot);
    await createValidArtifact(committed, {
      popupScript: 'console.info("known-good");',
    });

    await expect(
      syncArtifact({
        projectRoot,
        buildArtifact: async ({ temporaryRoot }) => {
          const built = path.join(temporaryRoot, 'built');
          await createValidArtifact(built, {
            popupScript: 'console.info("replacement");',
          });
          return built;
        },
        validatePromotedArtifact: async () => {
          throw new Error('simulated post-promotion corruption');
        },
      }),
    ).rejects.toThrow('previous release was restored');
    expect(await readFile(path.join(committed, 'popup.js'), 'utf8')).toBe(
      'console.info("known-good");',
    );
  });

  it('reports cleanup failure accurately while leaving the new release active', async () => {
    const projectRoot = await createTemporaryProjectRoot('simul-cleanup-sync-');
    const committed = canonicalArtifactDirectory(projectRoot);
    await createValidArtifact(committed, { popupScript: 'console.info("old");' });

    let backupPath;
    await expect(
      syncArtifact({
        projectRoot,
        buildArtifact: async ({ temporaryRoot }) => {
          const built = path.join(temporaryRoot, 'built');
          await createValidArtifact(built, { popupScript: 'console.info("new");' });
          return built;
        },
        removeBackup: async (target) => {
          backupPath = target;
          throw new Error('simulated cleanup failure');
        },
      }),
    ).rejects.toThrow('new validated release is active');
    expect(await readFile(path.join(committed, 'popup.js'), 'utf8')).toBe(
      'console.info("new");',
    );
    await expect(access(backupPath)).resolves.toBeUndefined();
  });
});

describe('public and dev editions', () => {
  it('keeps each edition in its own canonical directory', () => {
    const projectRoot = path.resolve('/project');
    expect(ARTIFACT_EDITIONS).toEqual(['public', 'dev']);
    expect(canonicalArtifactDirectory(projectRoot)).toBe(
      path.join(projectRoot, 'dist', 'chrome-unpacked'),
    );
    expect(canonicalArtifactDirectory(projectRoot, 'public')).toBe(
      path.join(projectRoot, 'dist', 'chrome-unpacked'),
    );
    expect(canonicalArtifactDirectory(projectRoot, 'dev')).toBe(
      path.join(projectRoot, 'dist', 'chrome-dev'),
    );
    expect(() => canonicalArtifactDirectory(projectRoot, 'store')).toThrow(
      'Unknown extension edition',
    );
  });

  it('keeps the dev edition only where the checkout keeps it', async () => {
    const publicCheckout = await createTemporaryDirectory('simul-public-checkout-');
    expect(await defaultArtifactEditions(publicCheckout)).toEqual(['public']);

    const privateCheckout = await createTemporaryDirectory('simul-private-checkout-');
    await mkdir(path.join(privateCheckout, '_dev'));
    await writeFile(path.join(privateCheckout, '_dev', 'public-exclude.txt'), 'dist/chrome-dev\n');
    expect(await defaultArtifactEditions(privateCheckout)).toEqual(['public', 'dev']);

    const devBuildCheckout = await createTemporaryDirectory('simul-edition-dev-checkout-');
    await mkdir(canonicalArtifactDirectory(devBuildCheckout, 'dev'), { recursive: true });
    expect(await defaultArtifactEditions(devBuildCheckout)).toEqual(['public', 'dev']);
  });

  it('never lets a developer environment choose the release edition', () => {
    expect(releaseBuildEnvironment({
      SIMUL_EDITION: 'dev',
      SIMUL_OCR_TESSERACT: '0',
      PATH: '/bin',
    })).toEqual({ PATH: '/bin' });
  });

  it('requires the dev marker on the dev edition only', async () => {
    const devArtifact = await createTemporaryArtifact({
      manifest: { version_name: '0.1.0 test dev' },
    });
    const publicArtifact = await createTemporaryArtifact();

    await expect(validateArtifact(devArtifact, { edition: 'dev' }))
      .resolves.toMatchObject({ directory: devArtifact });
    await expect(validateArtifact(devArtifact, { edition: 'public' }))
      .rejects.toThrow('must not carry the "dev" marker');
    await expect(validateArtifact(publicArtifact, { edition: 'public' }))
      .resolves.toMatchObject({ directory: publicArtifact });
    await expect(validateArtifact(publicArtifact, { edition: 'dev' }))
      .rejects.toThrow('must end with "dev"');
  });

  it.each(PUBLIC_EDITION_FORBIDDEN_MARKERS)(
    'rejects a public artifact that carries the testing switch (%s)',
    async (marker) => {
      const artifact = await createTemporaryArtifact({
        manifest: { version_name: '0.1.0 test' },
        popupScript: `console.info(${JSON.stringify(marker)});`,
      });

      await expect(validateArtifact(artifact, { edition: 'public' }))
        .rejects.toThrow('must not contain a dev-only control');
      await writeFile(
        path.join(artifact, 'manifest.json'),
        JSON.stringify({
          ...JSON.parse(await readFile(path.join(artifact, 'manifest.json'), 'utf8')),
          version_name: '0.1.0 test dev',
        }),
      );
      await expect(validateArtifact(artifact, { edition: 'dev' }))
        .resolves.toMatchObject({ directory: artifact });
    },
  );

  it('syncs and checks the dev edition in its own directory only', async () => {
    const projectRoot = await createTemporaryProjectRoot('simul-edition-dev-sync-');
    const publicDirectory = canonicalArtifactDirectory(projectRoot, 'public');
    await createValidArtifact(publicDirectory, { popupScript: 'console.info("public");' });
    const editions = [];
    const buildArtifact = async ({ temporaryRoot, edition }) => {
      editions.push(edition);
      const built = path.join(temporaryRoot, 'built');
      await createValidArtifact(built, {
        manifest: { version_name: '0.1.0 test dev' },
        popupScript: 'console.info("dev");',
      });
      return built;
    };

    const target = await syncArtifact({ projectRoot, buildArtifact, edition: 'dev' });
    const checked = await checkArtifact({ projectRoot, buildArtifact, edition: 'dev' });

    expect(target).toBe(canonicalArtifactDirectory(projectRoot, 'dev'));
    expect(checked).toEqual({ committedDirectory: target });
    expect(editions).toEqual(['dev', 'dev']);
    expect(await readFile(path.join(target, 'popup.js'), 'utf8')).toBe('console.info("dev");');
    expect(await readFile(path.join(publicDirectory, 'popup.js'), 'utf8'))
      .toBe('console.info("public");');
    await expect(
      assertCanonicalSyncTarget(publicDirectory, projectRoot, 'dev'),
    ).rejects.toThrow('Refusing artifact sync outside exact target');
  });

  it('commits the public edition without the testing switch', async () => {
    const publicManifest = JSON.parse(
      await readFile('dist/chrome-unpacked/manifest.json', 'utf8'),
    );
    expect(publicManifest.version_name).toBe('0.7.2 beta');

    const publicHtml = await readFile('dist/chrome-unpacked/sidepanel.html', 'utf8');
    for (const marker of PUBLIC_EDITION_FORBIDDEN_MARKERS) {
      expect(publicHtml).not.toContain(marker);
    }
    for (const name of await readdir('dist/chrome-unpacked/chunks')) {
      const code = await readFile(`dist/chrome-unpacked/chunks/${name}`, 'utf8');
      for (const marker of PUBLIC_EDITION_FORBIDDEN_MARKERS) {
        expect(code, name).not.toContain(marker);
      }
    }
    expect(publicHtml).toContain('id="read-profile-choices"');
    expect(publicHtml).not.toContain('id="refresh"');
  });

  // The public repository is made without dist/chrome-dev.
  it.skipIf(!existsSync('dist/chrome-dev'))(
    'commits the dev edition with every option and the same boundary',
    async () => {
      const publicManifest = JSON.parse(
        await readFile('dist/chrome-unpacked/manifest.json', 'utf8'),
      );
      const devManifest = JSON.parse(
        await readFile('dist/chrome-dev/manifest.json', 'utf8'),
      );
      expect(devManifest.version_name).toBe('0.7.2 beta dev');
      expect(devManifest.permissions).toEqual(publicManifest.permissions);
      expect(devManifest.host_permissions)
        .toEqual(publicManifest.host_permissions);
      expect(devManifest.content_security_policy)
        .toEqual(publicManifest.content_security_policy);

      const devHtml = await readFile('dist/chrome-dev/sidepanel.html', 'utf8');
      for (const marker of PUBLIC_EDITION_FORBIDDEN_MARKERS) {
        expect(devHtml).toContain(marker);
      }
      expect(devHtml).toContain('id="refresh"');
      expect(devHtml).not.toContain('id="read-profile-choices"');
    },
  );
});

describe('extension icons', () => {
  it('requires a PNG icon for every required size', async () => {
    const missingIcons = await createTemporaryArtifact({ manifest: { icons: undefined } });
    await expect(validateArtifact(missingIcons)).rejects.toThrow(
      'icons must declare a PNG for every required size',
    );
    const missingFile = await createTemporaryArtifact();
    await rm(path.join(missingFile, 'icon', '128.png'));
    await expect(validateArtifact(missingFile)).rejects.toThrow(/icon\/128\.png/u);
  });
});

async function createTemporaryArtifact(options) {
  const root = await createTemporaryDirectory('simul-artifact-');
  await createValidArtifact(root, options);
  return root;
}

async function createTemporaryOcrArtifact() {
  const artifact = await createTemporaryArtifact({
    manifest: {
      permissions: [...APPROVED_OCR_PERMISSIONS],
      content_security_policy: { extension_pages: APPROVED_EXTENSION_PAGE_CSP },
    },
  });
  await mkdir(path.join(artifact, 'ocr'), { recursive: true });
  await cp(
    path.resolve('vendor/ocr/tesseract'),
    path.join(artifact, 'ocr/tesseract'),
    {
      recursive: true,
    },
  );
  await cp(
    path.resolve('vendor/ocr/THIRD_PARTY_NOTICES.md'),
    path.join(artifact, 'ocr/THIRD_PARTY_NOTICES.md'),
    {
      recursive: false,
    },
  );
  await writeFile(
    path.join(artifact, 'offscreen.html'),
    '<script type="module" src="/offscreen.js"></script>',
  );
  await writeFile(
    path.join(artifact, 'offscreen.js'),
    'import "./host.js";',
  );
  await writeFile(
    path.join(artifact, 'host.js'),
    `globalThis.__simulOcrRuntime = Object.freeze(${JSON.stringify(REQUIRED_OCR_RUNTIME_MARKERS)});`,
  );
  return artifact;
}

async function createTemporaryPdfjsArtifact(options = {}) {
  const artifact = await createTemporaryArtifact({
    ...options,
    manifest: {
      content_security_policy: { extension_pages: APPROVED_EXTENSION_PAGE_CSP },
      ...options.manifest,
    },
  });
  await cp(path.resolve('vendor/pdfjs'), path.join(artifact, 'pdfjs'), {
    recursive: true,
  });
  return artifact;
}

async function createTemporaryProjectRoot(prefix) {
  const projectRoot = await createTemporaryDirectory(prefix);
  // A project root carries the reviewed legal files that the validator
  // compares packaged copies against; a root without them fails closed.
  await Promise.all(
    REQUIRED_RELEASE_LEGAL_FILES.map(async (legalFile) =>
      writeFile(
        path.join(projectRoot, legalFile.sourcePath),
        await readFile(legalFile.sourcePath),
      ),
    ),
  );
  return projectRoot;
}

async function createTemporaryDirectory(prefix) {
  const directory = await mkdtemp(path.join(tmpdir(), prefix));
  cleanupDirectories.push(directory);
  return directory;
}

async function createValidArtifact(
  directory,
  { manifest: manifestOverrides = {}, popupScript = 'console.info("popup");' } = {},
) {
  await mkdir(path.join(directory, 'assets'), { recursive: true });
  const manifest = {
    manifest_version: 3,
    name: 'Simul',
    version: '0.1.0',
    version_name: '0.1.0 test',
    minimum_chrome_version: '141',
    permissions: [...APPROVED_PERMISSIONS],
    host_permissions: [...APPROVED_HOST_PERMISSIONS],
    background: { service_worker: 'background.js' },
    action: { default_title: 'Simul' },
    side_panel: { default_path: 'sidepanel.html' },
    icons: Object.fromEntries(
      REQUIRED_ICON_SIZES.map((size) => [String(size), `icon/${size}.png`]),
    ),
    ...manifestOverrides,
  };
  await mkdir(path.join(directory, 'icon'), { recursive: true });
  await Promise.all([
    ...REQUIRED_ICON_SIZES.map((size) =>
      writeFile(
        path.join(directory, 'icon', `${size}.png`),
        Buffer.from('89504e470d0a1a0a', 'hex'),
      ),
    ),
    ...REQUIRED_RELEASE_LEGAL_FILES.map(async (legalFile) =>
      writeFile(
        path.join(directory, legalFile.artifactPath),
        await readFile(legalFile.sourcePath),
      ),
    ),
    writeFile(path.join(directory, 'manifest.json'), JSON.stringify(manifest)),
    writeFile(path.join(directory, 'background.js'), 'console.info("background");'),
    writeFile(
      path.join(directory, 'popup.html'),
      '<script src="/popup.js"></script><link rel="stylesheet" href="/assets/popup.css">',
    ),
    writeFile(path.join(directory, 'popup.js'), popupScript),
    writeFile(path.join(directory, 'assets', 'popup.css'), 'body { color: black; }'),
    writeFile(path.join(directory, 'sidepanel.html'), '<script src="/side.js"></script>'),
    writeFile(
      path.join(directory, 'side.js'),
      `console.info("side", ${JSON.stringify([
        REQUIRED_REPLICA_RUNTIME_MARKERS[1],
        ...REQUIRED_ISOLATED_SANDBOX_MARKERS,
      ])});`,
    ),
    writeFile(
      path.join(directory, REQUIRED_UNLISTED_BUNDLES[0]),
      `console.info(${JSON.stringify(REQUIRED_REPLICA_RUNTIME_MARKERS[0])});`,
    ),
    writeFile(path.join(directory, REQUIRED_UNLISTED_BUNDLES[1]), 'console.info("viewer");'),
  ]);
  return directory;
}
