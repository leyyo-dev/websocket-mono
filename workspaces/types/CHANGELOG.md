# Changelog

## 2.0.14 (2026-12-28)

errorI18n of the core (i18n-150); leyyo build and leyyo extract in place of the build chain and leyyo gen (cli-1087)

## 2.0.13 (2026-12-28)

the leyyo files stand in src/leyyo/ and names are FQN.of (fil.2); the system files are the ones every repository shares (tol.3.1); every lint rule of leyyo is on

## 2.0.12 (2026-12-23)

declare the lifecycle events this package reads (prd.11)

## 2.0.11 (2026-12-07)

Bound WebSocket provider close; cancel pending relay starts at stop

- close aborts the upgraded transports left after its budget; a relay start pending at stop is canceled through its signal
- readers take work only after the start succeeded (activationOutcome)
- WsUpgradeSource.addUpgrade may return a disposer; core floor ^2.0.168, server floor ^2.0.78
