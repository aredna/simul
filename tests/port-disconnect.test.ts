import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, onTestFinished } from 'vitest';

import { acknowledgePortDisconnect } from '../lib/port-disconnect';

const root = fileURLToPath(new URL('..', import.meta.url));

describe('acknowledgePortDisconnect', () => {
  it('reads runtime.lastError, so Chrome does not list the closed Port as an error', () => {
    const global = globalThis as { chrome?: unknown };
    const before = global.chrome;
    onTestFinished(() => {
      global.chrome = before;
    });
    let reads = 0;
    global.chrome = {
      runtime: {
        get lastError() {
          reads += 1;
          return { message: 'Could not establish connection. Receiving end does not exist.' };
        },
      },
    };
    acknowledgePortDisconnect();
    expect(reads).toBe(1);

    // A page script that outlived its extension.
    global.chrome = {
      get runtime() {
        throw new Error('Extension context invalidated.');
      },
    };
    expect(() => acknowledgePortDisconnect()).not.toThrow();
    global.chrome = undefined;
    expect(() => acknowledgePortDisconnect()).not.toThrow();
  });

  it('is called by every onDisconnect listener (D250)', () => {
    const files = ['lib', 'entrypoints'].flatMap((directory) =>
      readdirSync(resolve(root, directory), { recursive: true, encoding: 'utf8' })
        .filter((name) => name.endsWith('.ts'))
        .map((name) => resolve(root, directory, name)));
    const listening = files.filter((file) =>
      readFileSync(file, 'utf8').includes('onDisconnect.addListener('));
    expect(listening.length).toBeGreaterThan(10);
    for (const file of listening) {
      const source = readFileSync(file, 'utf8');
      const listeners = source.split('onDisconnect.addListener(').length - 1;
      const reads = source.split('acknowledgePortDisconnect();').length - 1;
      expect(reads, file).toBe(listeners);
    }
  });
});
