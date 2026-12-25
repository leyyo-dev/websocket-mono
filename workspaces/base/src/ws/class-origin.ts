import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type AnyClass, findByFqn, getFqn, namespaceTool } from '@leyyo/core';

/** The file of a stack frame, a path or a `file:` URL, which may hold parentheses itself. */
const FRAME_FILE = /(?:^|[\s(])((?:file:\/\/|\/|[A-Za-z]:[\\/]).*):\d+:\d+\)?$/;

/** The helper that runs decorators when TypeScript compiles with `importHelpers`. */
const TSLIB = /[\\/]node_modules[\\/]tslib[\\/]/;

/**
 * Who defined a controller: a package of Leyyo or the application. The name alone does not say so: an
 * application may name its classes `leyyo.*` too.
 */
interface ClassOrigin {
  /** Keeps the place that defines the class; `decorate` is the decorator that is running. */
  record(cls: object, decorate: (...args: never[]) => unknown): void;

  /**
   * Whether the class belongs to a package of Leyyo: its FQN begins with `leyyo.` and the
   * package.json above the file that defines it is named `@leyyo/...`. A class that replaces one of
   * a package (`@Overrider`) has its name and counts as it. A class whose file is not known is the
   * application's.
   */
  isOfLeyyo(cls: AnyClass): boolean;
}

class ClassOriginImpl implements ClassOrigin {
  /** The stack, a text unless `Error.prepareStackTrace` was replaced, of each `@WsController`; its text is made only when it is read. */
  private readonly _stacks = new WeakMap<object, { readonly stack?: unknown }>();

  record(cls: object, decorate: (...args: never[]) => unknown): void {
    const holder: { stack?: unknown } = {};
    Error.captureStackTrace(holder, decorate);
    this._stacks.set(cls, holder);
  }

  isOfLeyyo(cls: AnyClass): boolean {
    const fqn = getFqn(cls);
    if (fqn?.startsWith('leyyo.') !== true) {
      return false;
    }
    const file = this._fileOf(this._stacks.get(findByFqn(fqn) ?? cls)?.stack);
    return file !== undefined && namespaceTool.packageOf(file)?.name.startsWith('@leyyo/') === true;
  }

  /**
   * The file of the nearest frame, which ran the decorator: the one that defines the class;
   * `undefined` when that frame has none, never the file of a later one.
   */
  private _fileOf(stack: unknown): string | undefined {
    if (typeof stack !== 'string') {
      return undefined;
    }
    const frame = stack.split('\n').find((l) => /^\s*at /.test(l) && !TSLIB.test(l));
    const found = FRAME_FILE.exec(frame ?? '')?.[1];
    if (found === undefined) {
      return undefined;
    }
    try {
      const file = found.startsWith('file:') ? fileURLToPath(found) : found;
      return isAbsolute(file) ? file : undefined;
    } catch {
      return undefined;
    }
  }
}

/** Who defined the controllers. */
export const classOrigin: ClassOrigin = new ClassOriginImpl();
