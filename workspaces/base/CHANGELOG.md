# Changelog

## 2.0.64 (2026-12-30)

websocket: the connections of a revoked session or token close, on every pod (websocket-272)

## 2.0.63 (2026-12-30)

test: the hub tests run against MemoryHub of @leyyo/common-testing

## 2.0.62 (2026-12-28)

errorI18n of the core (i18n-150); leyyo build and leyyo extract in place of the build chain and leyyo gen (cli-1087)

## 2.0.61 (2026-12-28)

the leyyo files stand in src/leyyo/ and names are FQN.of (fil.2); the system files are the ones every repository shares (tol.3.1); every lint rule of leyyo is on

## 2.0.60 (2026-12-26)

Close the open connections of a signed-out user on every pod

## 2.0.59 (2026-12-25)

the check of unsecured handlers asks every class, whatever its name or its file; the exception for leyyo.* is gone

## 2.0.58 (2026-12-25)

websocket: rooms, streams and sign-in hold; outgoing calls end with the call

## 2.0.55 (2026-12-24)

a hub used late with lazy controllers, tested on ws and Socket.IO (websocket-t240, websocket-t241)

## 2.0.54 (2026-12-24)

eslint: the key of a developer warning is checked while writing (leyyo/developer-warning-key)

## 2.0.53 (2026-12-23)

messages behind a pending auth wait for it, in order and bounded, instead of being refused

## 2.0.52 (2026-12-23)

a hub attached late reads the endpoints again from the package's own registry (prd.11)

## 2.0.51 (2026-12-23)

a provider attached after the host mounted joins (ws, grpc) or is refused with a named error (api-doc) (record-39)

## 2.0.50 (2026-12-23)

websocket-socketio: long polling as an opt-in transport, through the raw path of the HTTP server (websocket-3)

## 2.0.49 (2026-12-18)

websocket: notification channel for entity notifications (entity-970)

## 2.0.48 (2026-12-17)

Refuse the upgrade with 401 when credentials do not pass

## 2.0.47 (2026-12-16)

@WsErrorFilter on controllers and handlers (websocket-14)

## 2.0.46 (2026-12-16)

wsErrorFilters: the application changes error answers on WebSockets (websocket-14)

## 2.0.45 (2026-12-16)

messageRate: messages per connection per window (websocket-13)

## 2.0.44 (2026-12-14)

Route @Lazy() WebSocket controllers from their records (common-1665)

## 2.0.43 (2026-12-14)

Start the relay in @OnServe, after the checks of the start (common-1774); name the standards with @see tags (common-155)

## 2.0.42 (2026-12-11)

websocket: bounded propagated fields in tests

## 2.0.41 (2026-12-10)

websocket: plug details documented as x-leyyo

## 2.0.40 (2026-12-07)

Bound WebSocket provider close; cancel pending relay starts at stop

- close aborts the upgraded transports left after its budget; a relay start pending at stop is canceled through its signal
- readers take work only after the start succeeded (activationOutcome)
- WsUpgradeSource.addUpgrade may return a disposer; core floor ^2.0.168, server floor ^2.0.78
