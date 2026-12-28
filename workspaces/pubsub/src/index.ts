// The guard first: a second copy fails before any of its code runs.
import './leyyo/guard.ts';

export { PubsubRelay, pubsubRelay, type PubsubRelayOptions } from './pubsub-relay.ts';
export { WsRelayConfig } from './config/relay.config.ts';
