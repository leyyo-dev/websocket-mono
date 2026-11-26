import type { WsPlugCatalog, WsPlugMessageSpec } from '@leyyo/websocket';
import { LiveHttpMethodItems } from '@leyyo/websocket-types';
import type { WsLiveTopic } from './live-events.ts';

/** A JSON Schema, plain JSON. */
type Schema = Readonly<Record<string, unknown>>;

/** The longest `since` taken (`MAX_POSITION_LENGTH` of the events). */
const MAX_POSITION_LENGTH = 512;

/** `LiveHttpRequest` of `@leyyo/websocket-types`. */
const HTTP_REQUEST: Schema = {
  type: 'object',
  required: ['method', 'path'],
  properties: {
    method: { type: 'string', enum: [...LiveHttpMethodItems] },
    path: {
      type: 'string',
      description: 'The path as HTTP sees it, the context path included, with its query.',
    },
    headers: {
      type: 'object',
      description: 'Only the headers the service allows; never credentials, cookies or host.',
      additionalProperties: { type: 'string' },
    },
    body: { description: 'Plain JSON; never with GET, HEAD or OPTIONS.' },
  },
};

/** `LiveHttpResponse` of `@leyyo/websocket-types`. */
const HTTP_RESPONSE: Schema = {
  type: 'object',
  required: ['status', 'headers', 'body'],
  properties: {
    status: { type: 'integer' },
    headers: {
      type: 'object',
      additionalProperties: {
        oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }],
      },
    },
    body: { description: 'The body of the route, or the standard error body of HTTP.' },
  },
};

/** `LiveTopics` of `@leyyo/websocket-types`, the answer of `subscribe` and `unsubscribe`. */
const TOPICS: Schema = {
  type: 'object',
  required: ['topics'],
  properties: { topics: { type: 'array', items: { type: 'string' } } },
};

/** `LiveEventData` of `@leyyo/websocket-types`: the record, never its fields. */
const EVENT_DATA: Schema = {
  type: 'object',
  required: ['id', 'revision'],
  properties: { id: { type: 'string' }, revision: { type: 'integer', minimum: 0 } },
};

/** `LiveResync` of `@leyyo/websocket-types`. */
const RESYNC: Schema = {
  type: 'object',
  required: ['topic'],
  properties: { topic: { type: 'string' } },
};

/**
 * The catalog of a Live plug (`WsPlugCatalog` of `@leyyo/websocket`): its messages with the JSON
 * Schemas of `@leyyo/websocket-types`, and the declared topics with their permission and
 * isolation. The AsyncAPI document of leyyo/doc-mono and the call endpoints read it from the
 * plug, so neither imports this package.
 */
export interface LiveCatalog {
  /**
   * The catalog of a plug with calls (`hasCalls`) and the given topics (none without events).
   */
  of(hasCalls: boolean, topics: Readonly<Record<string, WsLiveTopic>> | undefined): WsPlugCatalog;
}

class LiveCatalogImpl implements LiveCatalog {
  of(hasCalls: boolean, topics: Readonly<Record<string, WsLiveTopic>> | undefined): WsPlugCatalog {
    const takes: WsPlugMessageSpec[] = [];
    const sends: WsPlugMessageSpec[] = [];
    if (hasCalls) {
      takes.push({
        type: 'http',
        summary: "Calls an HTTP route of the service as the connection's caller; needs an id",
        payload: HTTP_REQUEST,
        reply: HTTP_RESPONSE,
      });
    }
    if (topics !== undefined) {
      const names = Object.keys(topics);
      const list = {
        type: 'array',
        minItems: 1,
        maxItems: names.length,
        items: { type: 'string', enum: names },
      };
      const position = { type: 'string', minLength: 1, maxLength: MAX_POSITION_LENGTH };
      takes.push(
        {
          type: 'subscribe',
          summary: "Subscribes to topics of the caller's own isolation: all of them or none",
          payload: {
            type: 'object',
            required: ['topics'],
            properties: {
              topics: list,
              since: {
                description: 'The last position seen: one for every topic, or one per topic.',
                oneOf: [position, { type: 'object', additionalProperties: position }],
              },
            },
          },
          reply: TOPICS,
        },
        {
          type: 'unsubscribe',
          summary: 'Leaves topics',
          payload: { type: 'object', required: ['topics'], properties: { topics: list } },
          reply: TOPICS,
        },
      );
      for (const [topic, declared] of Object.entries(topics)) {
        const { action, resource } = declared.permission;
        sends.push({
          type: topic,
          summary:
            'A record changed: its id and revision, with its position in the envelope for since',
          payload: EVENT_DATA,
          isTopic: true,
          details: {
            permission: { action, ...(resource === undefined ? {} : { resource }) },
            isolation: [...(declared.isolation ?? [])],
          },
        });
      }
      sends.push({
        type: 'resync',
        summary: "The events after the client's since are gone: load the screen again",
        payload: RESYNC,
      });
    }
    return { takes, sends };
  }
}

/** The catalog of a Live plug. */
export const liveCatalog: LiveCatalog = new LiveCatalogImpl();
