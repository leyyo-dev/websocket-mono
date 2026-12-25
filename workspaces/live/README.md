<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
                           ░██                                     ░██                  ░██
                           ░██                                     ░██                  ░██
░██    ░██    ░██ ░███████ ░████████  ░███████  ░███████  ░███████ ░██    ░██░███████░████████
░██    ░██    ░██░██    ░██░██    ░██░██       ░██    ░██░██    ░██░██   ░██░██    ░██  ░██
 ░██  ░████  ░██ ░█████████░██    ░██ ░███████ ░██    ░██░██       ░███████ ░█████████  ░██
  ░██░██ ░██░██  ░██       ░███   ░██       ░██░██    ░██░██    ░██░██   ░██░██         ░██
   ░███   ░███    ░███████ ░██░█████  ░███████  ░███████  ░███████ ░██    ░██░███████    ░████

░██░██
░██
░██░██░██    ░██ ░███████
░██░██░██    ░██░██    ░██
░██░██ ░██  ░██ ░█████████
░██░██  ░██░██  ░██
░██░██   ░███    ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 websocket
🟩 live
🟩 stable

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

# @leyyo/websocket-live

Live on the Leyyo WebSocket server, one way of working over one socket in two directions: the
client calls the service's HTTP routes through the socket (up), and the service tells it which
records changed (down), so a screen stays in step with the service without polling. A plug of the
server, not a provider: a server without it works as it did.

```bash
npm install @leyyo/core @leyyo/server @leyyo/common-http @leyyo/websocket @leyyo/websocket-ws @leyyo/websocket-types @leyyo/websocket-live
```

```ts
WsLibProvider.create()
  .ws({
    path: '/ws',
    plugs: [
      wsLive({
        calls: true,
        events: {
          topics: {
            'user.record-updated': {
              permission: { action: 'list', resource: 'app.User' },
              isolation: ['tenant'],
            },
            'user.record-removed': {
              permission: { action: 'list', resource: 'app.User' },
              isolation: ['tenant'],
            },
          },
          isolationOf: () => ({ tenant: asl.find(TENANT) }),
        },
      }),
    ],
  })
  .attach();
```

Live needs an `@OnAuthenticate` handler (`leyyo.websocket.live.no-authenticate` at mount): every
call and subscription runs as the connection's caller, who authenticates with the `auth` message.

## Up: calls

```jsonc
{ "type": "http", "id": "7", "data": { "method": "GET", "path": "/orders-api/users/245566?expand=roles", "headers": { "accept-language": "tr" } } }
{ "type": "http", "replyTo": "7", "data": { "status": 200, "headers": { "etag": "\"3\"" }, "body": { ... } } }
```

- The call goes through `httpServer.dispatch` of `@leyyo/server`: the routes, the input pipeline,
  the middleware, the security and the rate limiters run as for a request (a limiter counts every
  call). An error is the standard error body of HTTP with its status. When the client goes away the
  route's `ctx.signal` and its outgoing calls end with `ClientGoneError`, as over HTTP; a stop of the
  server does not end them (websocket-t266). **Behaviour change (2026-12-25):** before, they ran on.
- `path` is full (the context path included) with its query; `body` is plain JSON. `id` is
  required (`InvalidLiveMessageError` otherwise, as an `error` message).
- **No token, no connection**: a connection that sends `http` before it authenticated is closed
  (`WS_AUTH_CLOSE_CODE`, 1008 by default, reason `unauthenticated call`), unanswered. One sent
  right behind the `auth` message, before its answer, waits for it and runs when it passed
  (`maxAuthWaitMessages` of `@leyyo/websocket`); so does a `subscribe`. `@Public`
  routes are not reachable without a token here either: open calls go over HTTP.
- The caller is the connection: its request's headers, with the credentials of its `auth`
  message. A message may set only the headers of `WS_LIVE_CALL_HEADERS` (`virtualCallHeaders` of
  `@leyyo/common-http`, the rules of a bulk entry); never `authorization`, `cookie`, `host`, the
  forwarding or trace headers (websocket-t187, websocket-t125). The upgrade's cookies reach a call only by
  `WS_LIVE_INHERITED_COOKIES`. The call's `ip` and `peer` are the upgrade socket's address, so
  the routes' address checks (`@leyyo/caller-ip`) see the connection as on HTTP.
- Refused before the route: `GET`, `HEAD`, `OPTIONS` with a body (400,
  `LiveBodyNotAllowedError`); a `content-type` that is not JSON, such as a multipart form (415);
  an `accept` of a stream (406); headers not allowed (400) or too many or too large (431);
  Leyyo's own endpoints under `/leyyo/` (404). A route that answers with a stream (SSE, NDJSON) is
  answered with 406 (`LiveStreamNotAcceptableError`): `dispatch` reads such a stream to its end, so
  an endless one ends only at the server's buffer timeout; keep streams on HTTP.
- The answer keeps only the result headers safe in JSON (`etag`, `location`,
  `content-language`, ...; never `set-cookie`), in lower case (websocket-t128).
- Each call has a correlation id of its own; the connection's id stays in the call fields
  (`connectionId` of `wsCall`).
- At the expiry of the connection's token (`exp` of its claims) no new message is taken, the
  running calls get `WS_LIVE_EXPIRY_GRACE_MS` to answer, then the connection closes
  (`WS_AUTH_CLOSE_CODE`, `credentials expired`). A new `auth` before it moves the expiry.
- The gateway does not see these calls: its per-route rate limits, address lists and access logs
  do not apply; a service that relies on them does the same in its own middleware.

## Down: events

```jsonc
{ "type": "subscribe", "id": "8", "data": { "topics": ["user.record-updated"], "since": "8@245566" } }
{ "type": "user.record-updated", "data": { "id": "245566", "revision": 9 }, "position": "9@245566" }
{ "type": "resync", "data": { "topic": "user.record-updated" } }
```

- Only the declared topics are taken from the hub (`hub.need('websocket', topic)`, every pod, as
  each pod has its own connections) and may be subscribed (`LiveTopicNotFoundError`, 404). The
  application gives the hub where topics are heard (`hub.useTopics(brokerHubTopics(broker))`);
  the lifecycle topics of leyyo/entity-mono's outbox (`{entity}.record-created`, ...) carry the
  record's `id`, `revision` and `isolation`.
- A repository of `@leyyo/entity` writes a lifecycle event only when something reads it. The
  mounted plug declares itself the reader: for every repository of the process, also one made
  after the mount, the declared topics that are lifecycle topics of its entity
  (`entityNames.eventTopic`: `shop.Order` -> `shop.order.record-updated`) are declared, until the
  server closes; nothing is to be set for it. `@leyyo/entity` is an optional peer, loaded at the
  mount when the application has it; a write in the instant before it is loaded leaves no event.
  A topic whose entity another service writes is out of its reach: that service declares the
  reader where it is set up, else its writes leave no event and the rooms stay silent:

  ```ts
  // in the service that writes the records
  entities.hook(
    { lifecycle: { events: ['record-updated', 'record-removed'] } },
    { models: [Order] },
  );
  ```

- An event is thin, `{ id, revision }`; the client fetches the record with a call, whose route
  applies the record and field rules.
- An event that carries an `isolation` on a topic that declares none is dropped, with the developer
  warning `leyyo.websocket.live.isolation.undeclared` once per topic: every tenant would get it.
  Declare its names, or say `isolation: []` when every subscriber may see every tenant's events. A
  topic that declares only some of the names is warned of too, and its events are sent
  (websocket-t250, websocket-t251). **Behaviour change (2026-12-25):** such events were sent to
  every subscriber.
- A subscription is a room per topic and isolation: a connection gets only its own tenant's events
  (`isolationOf` reads its values in its context). A caller that may not list the entity
  (`permissionCheck.has(action, resource)` of `@leyyo/core`) or whose isolation is unknown is
  refused (`LiveSubscriptionForbiddenError`, 403); one that has not authenticated gets 401
  (`UnauthenticatedConnectionError`). All topics of a `subscribe` are taken, or none.
- Every event carries a `position` (opaque: send it back as `since`). `since` (one for every topic,
  or one per topic: `{ "user.record-updated": "8@245566" }`) replays the events after it from a
  short buffer per room, or sends `resync` for a topic whose buffer no longer reaches back so far:
  the client loads its screen again. The buffer is memory per pod, bounded by count and age; every
  pod hears the same events, so losing it only costs a `resync`. An event heard twice is sent once.
  Pods may hear the events of different records in a different order, so a resume on another pod
  may send an event again or, rarely, miss one near `since`; the revision tells the client which
  events are news.
- `unsubscribe` (`{ topics }`) leaves the rooms of the topics.

## The catalog

`wsLive(...).catalog` lists what the plug takes (`http`, `subscribe`, `unsubscribe`, with their
answers) and sends (each declared topic, with its `permission` and `isolation`, and `resync`), the
data of each as a JSON Schema written after `@leyyo/websocket-types`. It is plain JSON on the plug
(`WsPlugCatalog` of `@leyyo/websocket`):

- `@leyyo/doc-asyncapi` (leyyo/doc-mono) writes it on the `ws` channel of the AsyncAPI document,
  reading it from `plugs` of the `ws` provider; neither package imports the other.
- The server reports the types and the topics as call endpoints of its path (`websocket`, role
  `server`, the type in `method`), next to the `@OnMessage` types.

## Settings

Read from `LiveConfig` (`WS_LIVE_*`) once the config is loaded; lists are separated by `;`:

| Key                             | Default                                                                                                                           | What                                                          |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `WS_LIVE_CALL_HEADERS`          | `accept`, `accept-language`, `if-match`, `if-none-match`, `if-modified-since`, `if-unmodified-since`, `idempotency-key`, `prefer` | the headers a call may set itself                             |
| `WS_LIVE_CALL_DENIED_HEADERS`   | none                                                                                                                              | more headers no call may set                                  |
| `WS_LIVE_CALL_MAX_HEADERS`      | `20`                                                                                                                              | the most headers of a call (431 beyond)                       |
| `WS_LIVE_CALL_MAX_HEADER_BYTES` | `8192`                                                                                                                            | the most bytes of a call's headers (431 beyond)               |
| `WS_LIVE_INHERITED_COOKIES`     | none                                                                                                                              | the upgrade's cookies the calls get, by name                  |
| `WS_LIVE_EXPIRY_GRACE_MS`       | `5000`                                                                                                                            | how long the running calls may answer after the token expired |
| `WS_LIVE_BUFFER_SIZE`           | `100`                                                                                                                             | the most events of a room the buffer keeps                    |
| `WS_LIVE_BUFFER_MS`             | `120000`                                                                                                                          | how long the buffer keeps an event; `0` keeps none            |

`WS_AUTH_CLOSE_CODE` of `@leyyo/websocket` (1008 by default, 4401 by choice) closes a connection
for its token. Socket.IO has no close codes: its clients only see the close, and a live event's
`position` comes as the second argument of the event.
