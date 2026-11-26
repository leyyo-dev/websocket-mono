// The shared tests (they need Vitest); `@leyyo/websocket/testing` loads without it, so a script or
// an example can take its memory drivers and helpers next to those of other packages.
export { wsAuthSuite, wsSuite, type SuiteClient, type SuiteConnect } from './ws-suite.ts';
