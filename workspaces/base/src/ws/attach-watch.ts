import { testResets } from '@leyyo/core';
import type { WsProvider } from './provider.ts';

/**
 * Tells the WebSocket host of a server attached after its ready hook mounted (inside a ready hook
 * that runs after it, or while the application runs), so it is mounted and checked too
 * (record-39). Internal to `@leyyo/websocket`.
 */
export interface WsAttachWatch {
  /** Sets who is told of a server attached from now on; the host, at its ready hook. */
  watch(listener: (ws: WsProvider) => void): void;
  /** Ends the watch; the host as it closes the server. */
  unwatch(): void;
  /** Tells the listener of an attached server; the area calls it. Nothing without a listener. */
  added(ws: WsProvider): void;
}

class WsAttachWatchImpl implements WsAttachWatch {
  private _listener: ((ws: WsProvider) => void) | undefined;

  watch(listener: (ws: WsProvider) => void): void {
    this._listener = listener;
  }

  unwatch(): void {
    this._listener = undefined;
  }

  added(ws: WsProvider): void {
    this._listener?.(ws);
  }
}

/** The watch of a server attached after `WsServerHost` mounted. */
export const wsAttachWatch: WsAttachWatch = new WsAttachWatchImpl();

// Back to the start in a test: a host of an earlier test never mounts what a later one attaches.
testResets.register('leyyo.websocket.attach-watch', () => {
  wsAttachWatch.unwatch();
});
