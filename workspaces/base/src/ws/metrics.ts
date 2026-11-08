import { testResets } from '@leyyo/core';

/** A counter of `@leyyo/app-infra`, as far as the WebSocket server uses it. */
interface MetricCounter {
  inc(labels: Readonly<Record<string, string>>, value?: number): void;
}

/** A gauge of `@leyyo/app-infra`, as far as the WebSocket server uses it. */
interface MetricGauge {
  inc(labels: Readonly<Record<string, string>>, value?: number): void;
  dec(labels: Readonly<Record<string, string>>, value?: number): void;
}

/** The part of `metrics` of `@leyyo/app-infra` the WebSocket server needs. */
export interface MetricFactory {
  createCounter(config: {
    name: string;
    help: string;
    labelNames: readonly string[];
  }): MetricCounter;
  createGauge(config: { name: string; help: string; labelNames: readonly string[] }): MetricGauge;
}

/** How the handling of a message ended. */
export type WsMessageResult = 'ok' | 'error';

/**
 * The Prometheus metrics of the WebSocket server. Nothing is measured until the host attaches
 * them, which it does only when the application has imported `@leyyo/app-infra`.
 */
export interface WsMetrics {
  /** Creates the metrics once; later calls do nothing. */
  attach(factory: MetricFactory): void;
  /** A connection of the server `connection` (the provider's name) opened. */
  opened(connection: string): void;
  /** A connection of the server `connection` closed. */
  closed(connection: string): void;
  /**
   * Counts a handled message. `type` is a type declared with `@OnMessage`; a type no handler
   * takes is counted as `unknown`.
   */
  handled(type: string, result: WsMessageResult): void;
  /** Only for tests: forgets the metrics, so another factory can be attached. */
  $testReset(): void;
}

class WsMetricsImpl implements WsMetrics {
  private _connections: MetricGauge | undefined;
  private _messages: MetricCounter | undefined;

  attach(factory: MetricFactory): void {
    if (this._connections !== undefined) {
      return;
    }
    this._connections = factory.createGauge({
      name: 'websocket_connections',
      help: 'Open WebSocket connections',
      labelNames: ['connection'],
    });
    this._messages = factory.createCounter({
      name: 'websocket_messages_total',
      help: 'WebSocket messages handled, by their type and how their handling ended',
      labelNames: ['type', 'result'],
    });
  }

  opened(connection: string): void {
    this._connections?.inc({ connection });
  }

  closed(connection: string): void {
    this._connections?.dec({ connection });
  }

  handled(type: string, result: WsMessageResult): void {
    this._messages?.inc({ type, result });
  }

  $testReset(): void {
    this._connections = undefined;
    this._messages = undefined;
  }
}

/** The metrics of the WebSocket server of the process. */
export const wsMetrics: WsMetrics = new WsMetricsImpl();

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.websocket.metrics', () => {
  wsMetrics.$testReset();
});
