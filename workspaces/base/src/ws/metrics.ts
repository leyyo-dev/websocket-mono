import { metricFactory, testResets, type MetricCounter, type MetricGauge } from '@leyyo/core';

/** How the handling of a message ended. */
export type WsMessageResult = 'ok' | 'error';

/**
 * The Prometheus metrics of the WebSocket server, created through `metricFactory` of `@leyyo/core`
 * at their first use. Nothing is measured until the application plugs a metrics package into the
 * core.
 */
export interface WsMetrics {
  /** A connection of the server `connection` (the provider's name) opened. */
  opened(connection: string): void;
  /** A connection of the server `connection` closed. */
  closed(connection: string): void;
  /**
   * Counts a handled message. `type` is a type declared with `@OnMessage`; a type no handler
   * takes is counted as `unknown`.
   */
  handled(type: string, result: WsMessageResult): void;
  /** Only for tests: forgets the metrics, so they are created again at their next use. */
  $testReset(): void;
}

class WsMetricsImpl implements WsMetrics {
  private _connections: MetricGauge | undefined;
  private _messages: MetricCounter | undefined;

  opened(connection: string): void {
    this._gauge().inc({ connection });
  }

  closed(connection: string): void {
    this._gauge().dec({ connection });
  }

  handled(type: string, result: WsMessageResult): void {
    this._messages ??= metricFactory.createCounter({
      name: 'websocket_messages_total',
      help: 'WebSocket messages handled, by their type and how their handling ended',
      labelNames: ['type', 'result'],
    });
    this._messages.inc({ type, result });
  }

  $testReset(): void {
    this._connections = undefined;
    this._messages = undefined;
  }

  /** The gauge of the open connections, created at its first use. */
  private _gauge(): MetricGauge {
    this._connections ??= metricFactory.createGauge({
      name: 'websocket_connections',
      help: 'Open WebSocket connections',
      labelNames: ['connection'],
    });
    return this._connections;
  }
}

/** The metrics of the WebSocket server of the process. */
export const wsMetrics: WsMetrics = new WsMetricsImpl();

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.websocket.metrics', () => {
  wsMetrics.$testReset();
});
