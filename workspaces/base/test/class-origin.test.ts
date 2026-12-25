import { describe, onTestFinished, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { fileURLToPath } from 'node:url';
import { packageGuard, setFqn } from '@leyyo/core';
import { classOrigin } from '../src/ws/class-origin.ts';

let count = 0;

/** Whether a class named `leyyo.*` that this stack frame defines counts as Leyyo's. */
function isOfLeyyo(frame: string): boolean {
  const spy = vi.spyOn(Error, 'captureStackTrace').mockImplementation((holder) => {
    // As Node.js loads a module: the frames after its own have no file.
    const stack = `Error\n    at ${frame}\n    at ModuleJob.run (node:internal/modules/job:1:2)`;
    Object.assign(holder, { stack });
  });
  onTestFinished(() => {
    spy.mockRestore();
  });
  class Probe {
    readonly id = count;
  }
  classOrigin.record(Probe, () => undefined);
  count++;
  setFqn(Probe, `leyyo.probe.OriginProbe${String(count)}`);
  return classOrigin.isOfLeyyo(Probe);
}

describe('the origin of a class', () => {
  test('[websocket-t256] a path with parentheses is read whole', () => {
    for (const frame of [
      '/x/proj (1)/src/a.ts:3:1',
      'file:///x/(app)/a.ts:3:1',
      'load (/x/proj (1)/src/a.ts:3:1)',
      'async load (file:///x/(app)/a.ts:3:1)',
      'load (C:\\x (1)\\a.ts:3:1)',
    ]) {
      assert.equal(isOfLeyyo(frame), false, frame);
    }
  });

  test('[websocket-t257] only a file of a package named @leyyo/... is of Leyyo; a guard, a bundle or an unknown file is not', () => {
    const core = fileURLToPath(import.meta.resolve('@leyyo/core'));
    assert.equal(isOfLeyyo(`load (${core}:3:1)`), true);
    assert.equal(isOfLeyyo(new URL('../src/index.ts', import.meta.url).href + ':3:1'), true);
    // A library of the application with a guard, as `leyyo generate` writes one.
    packageGuard.register('@acme/origin-shared', 'file:///srv/shared/dist/guard.js');
    // One bundle that holds the guard of a Leyyo package too.
    packageGuard.register('@leyyo/origin-bundled', 'file:///srv/app/dist/main.js');
    for (const frame of [
      'file:///srv/shared/dist/orders.js:3:1',
      'file:///srv/app/dist/main.js:900:1',
      `eval (webpack-internal:///./src/orders.ts:3:1)\n    at load (${core}:3:1)`,
      'load (<anonymous>)',
      'load (file://host/x/a.ts:3:1)',
    ]) {
      assert.equal(isOfLeyyo(frame), false, frame);
    }
    const limit = Error.stackTraceLimit;
    onTestFinished(() => {
      Error.stackTraceLimit = limit;
    });
    class Silent {
      readonly id = 1;
    }
    Error.stackTraceLimit = 0;
    classOrigin.record(Silent, () => undefined);
    Error.stackTraceLimit = limit;
    setFqn(Silent, 'leyyo.probe.OriginSilent');
    assert.equal(classOrigin.isOfLeyyo(Silent), false);
  });

  test('[websocket-t260] a stack that is no text, as an own Error.prepareStackTrace gives it, is unknown', () => {
    const spy = vi.spyOn(Error, 'captureStackTrace').mockImplementation((holder) => {
      Object.assign(holder, { stack: [{ getFileName: () => '/x/a.js' }] });
    });
    onTestFinished(() => {
      spy.mockRestore();
    });
    class CallSites {
      readonly id = 1;
    }
    classOrigin.record(CallSites, () => undefined);
    setFqn(CallSites, 'leyyo.probe.OriginCallSites');
    assert.equal(classOrigin.isOfLeyyo(CallSites), false);
  });
});
