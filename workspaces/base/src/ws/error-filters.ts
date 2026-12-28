import {
  type AnyClass,
  type BaseError,
  builtin,
  type ErrorResponse,
  logger,
  registry,
  testResets,
} from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** An error to answer on a WebSocket, as an error filter sees it. */
export interface WsErrorCase {
  /** The error as it is: its class, its params (sensitive ones too), its causes. */
  readonly error: BaseError;
  /**
   * The standard answer (`ErrorResponse` of `@leyyo/core`): in the language of the message, hidden
   * behind `leyyo.core.InternalError` for 5xx; a filter may answer it with changes.
   */
  readonly body: ErrorResponse;
  /** The type of the message it answers (`orders.create`; `auth` for an authentication). */
  readonly type: string;
}

/**
 * Gives the body of an error answer, or `undefined` to let the next filter answer; the standard
 * answer is the last. It runs synchronously after the handler; one that throws is logged and
 * skipped.
 */
export type WsErrorFilterFunction = (errorCase: WsErrorCase) => ErrorResponse | undefined;

/**
 * The error filters of the WebSocket server, as `httpErrorFilters` of `@leyyo/server` are for HTTP:
 * an application changes the answer of an error class on this transport too.
 */
export interface WsErrorFilters {
  /** The application's filters, in the order they were added. */
  readonly filters: readonly WsErrorFilterFunction[];
  /** Adds a filter for every error answer of the server; asked in the order added. */
  add(filter: WsErrorFilterFunction): void;
  /** The filters of a handler: its own (`@WsErrorFilter` on the method), then its controller's. */
  ofHandler(cls: AnyClass, member: string): readonly WsErrorFilterFunction[];
  /**
   * The body of the first filter that gives one, `own` first (a handler's), then the
   * application's; the standard body when none does.
   */
  answer(errorCase: WsErrorCase, own?: readonly WsErrorFilterFunction[]): ErrorResponse;
  /** Forgets the application's filters. Only for tests. */
  $testReset(): void;
}

const log = logger.named(FQN.of('ErrorFilters'));

const errorFilterDef = builtin(FQN.of('WsErrorFilter'), () =>
  registry.define<readonly WsErrorFilterFunction[]>({
    fqn: FQN.of('WsErrorFilter'),
    targets: ['class', 'method'],
    contexts: ['ws'],
    tags: ['ws'],
  }),
);

/**
 * Error filters of a WebSocket controller (on the class) or of an `@OnMessage` handler (on the
 * method), asked before the application's (`wsErrorFilters`): the handler's first, then its
 * controller's.
 */
export const WsErrorFilter = errorFilterDef.factory((...filters: WsErrorFilterFunction[]) =>
  errorFilterDef.decorate(filters),
);

class WsErrorFiltersImpl implements WsErrorFilters {
  private _filters: WsErrorFilterFunction[] = [];
  /** The filters of each handler, read from the decorators once (they never change). */
  private readonly _byHandler = new WeakMap<
    AnyClass,
    Map<string, readonly WsErrorFilterFunction[]>
  >();

  get filters(): readonly WsErrorFilterFunction[] {
    return this._filters;
  }

  add(filter: WsErrorFilterFunction): void {
    this._filters.push(filter);
  }

  ofHandler(cls: AnyClass, member: string): readonly WsErrorFilterFunction[] {
    const known = this._byHandler.get(cls)?.get(member);
    if (known !== undefined) {
      return known;
    }
    const entries = registry.decoratorsOf(cls, { def: errorFilterDef });
    const of = (isOwn: (m: string | undefined) => boolean): WsErrorFilterFunction[] =>
      entries
        .filter((e) => isOwn(e.member))
        .flatMap((e) => e.options as readonly WsErrorFilterFunction[]);
    const filters = [...of((m) => m === member), ...of((m) => m === undefined)];
    const members = this._byHandler.get(cls) ?? new Map<string, readonly WsErrorFilterFunction[]>();
    members.set(member, filters);
    this._byHandler.set(cls, members);
    return filters;
  }

  answer(errorCase: WsErrorCase, own: readonly WsErrorFilterFunction[] = []): ErrorResponse {
    for (const filter of own.length === 0 ? this._filters : [...own, ...this._filters]) {
      try {
        const body = filter(errorCase);
        if (body !== undefined) {
          return body;
        }
      } catch (e) {
        // Code of the application: an error answer never hides the error, the next one answers.
        log.error('a websocket error filter failed and is skipped', e, {
          error: errorCase.body.name,
          type: errorCase.type,
        });
      }
    }
    return errorCase.body;
  }

  $testReset(): void {
    this._filters = [];
  }
}

/** The error filters of the WebSocket server: `wsErrorFilters.add(filter)`. */
export const wsErrorFilters: WsErrorFilters = new WsErrorFiltersImpl();

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.websocket.error-filters', () => {
  wsErrorFilters.$testReset();
});
