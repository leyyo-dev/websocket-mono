# Changelog

## 2.0.29 (2026-12-30)

test: the hub tests run against MemoryHub of @leyyo/common-testing

## 2.0.28 (2026-12-28)

errorI18n of the core (i18n-150); leyyo build and leyyo extract in place of the build chain and leyyo gen (cli-1087)

## 2.0.27 (2026-12-28)

the leyyo files stand in src/leyyo/ and names are FQN.of (fil.2); the system files are the ones every repository shares (tol.3.1); every lint rule of leyyo is on

## 2.0.26 (2026-12-25)

websocket: rooms, streams and sign-in hold; outgoing calls end with the call

## 2.0.25 (2026-12-24)

a hub used late with lazy controllers, tested on ws and Socket.IO (websocket-t240, websocket-t241)

## 2.0.24 (2026-12-23)

websocket-socketio: long polling as an opt-in transport, through the raw path of the HTTP server (websocket-3)

## 2.0.23 (2026-12-17)

Refuse the upgrade with 401 when credentials do not pass

## 2.0.22 (2026-12-07)

Raise the websocket floor of the ws and socket.io drivers to WsUpgradeSource

## 2.0.21 (2026-12-07)

Bound WebSocket provider close; cancel pending relay starts at stop

- close aborts the upgraded transports left after its budget; a relay start pending at stop is canceled through its signal
- readers take work only after the start succeeded (activationOutcome)
- WsUpgradeSource.addUpgrade may return a disposer; core floor ^2.0.168, server floor ^2.0.78
