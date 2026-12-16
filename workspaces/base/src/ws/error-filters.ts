import { type BaseError, type ErrorResponse, logger, testResets } from '@leyyo/core';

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
export type WsErrorFilter = (errorCase: WsErrorCase) => ErrorResponse | undefined;

/**
 * The error filters of the WebSocket server, as `httpErrorFilters` of `@leyyo/server` are for HTTP:
 * an application changes the answer of an error class on this transport too.
 */
export interface WsErrorFilters {
  /** The application's filters, in the order they were added. */
  readonly filters: readonly WsErrorFilter[];
  /** Adds a filter for every error answer of the server; asked in the order added. */
  add(filter: WsErrorFilter): void;
  /** The body of the first filter that gives one; the standard body when none does. */
  answer(errorCase: WsErrorCase): ErrorResponse;
  /** Forgets the application's filters. Only for tests. */
  $testReset(): void;
}

const log = logger.named('leyyo.websocket.ErrorFilters');

class WsErrorFiltersImpl implements WsErrorFilters {
  private _filters: WsErrorFilter[] = [];

  get filters(): readonly WsErrorFilter[] {
    return this._filters;
  }

  add(filter: WsErrorFilter): void {
    this._filters.push(filter);
  }

  answer(errorCase: WsErrorCase): ErrorResponse {
    for (const filter of this._filters) {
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
