import type { ProviderFactory } from '@leyyo/core';
import type { HttpServerProvider } from '@leyyo/server';
import { WsProvider, WsSetup, type WsSetupOptions } from '@leyyo/websocket';

/**
 * A WebSocket provider that opens no socket: `started` keeps the path it was started on, and the
 * tests open connections with `wsServer.open`. With `isUpgrading` it adds an upgrade route that
 * answers nothing, so the HTTP server's refusal of upgrades shows.
 */
export class FakeWsProvider extends WsProvider<undefined> {
  readonly native = undefined;
  readonly library = 'fake';
  /** The path the provider was started on. */
  started: string | undefined;

  static create(name?: string, isUpgrading = false): WsSetup<FakeWsProvider> {
    const factory: ProviderFactory<FakeWsProvider, WsSetupOptions> = (o, n) =>
      new FakeWsProvider(n, o, isUpgrading);
    return new WsSetup(name, factory);
  }

  protected constructor(
    name: string | undefined,
    options: Readonly<WsSetupOptions>,
    private readonly _isUpgrading: boolean,
  ) {
    super('fake', name, options.ws);
  }

  start(http: HttpServerProvider, fullPath: string): void {
    if (this._isUpgrading) {
      http.addUpgrade({ path: fullPath, handle: () => undefined });
    }
    this.started = fullPath;
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}
