import { defineAslRules, type AslRuleSet } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * What a WebSocket call knows about itself, named after the OpenTelemetry semantic conventions.
 * The connection's context writes `path` and `connectionId`; each message, in a fork of it,
 * inherits them and writes its `event`. None is propagated.
 * @see OpenTelemetry Semantic Conventions
 */
export interface WsCallFields {
  /** The path of the upgrade, e.g. `/orders-api/ws`. */
  readonly path: string;
  /** The id of the connection, unique in the process. */
  readonly connectionId: string;
  /** The type of the running message, e.g. `orders.create`. */
  readonly event: string;
}

/** The WebSocket call of the running `ws` context: `wsCall.connectionId`, `wsCall.event`. */
export const wsCall: AslRuleSet<WsCallFields> = defineAslRules<WsCallFields>(FQN.of('WsCall'), {
  path: { type: 'leyyo.core.PlainText', kinds: ['ws'], attribute: 'url.path' },
  connectionId: { type: 'leyyo.core.PlainText', kinds: ['ws'] },
  event: { type: 'leyyo.core.PlainText', kinds: ['ws'] },
});
