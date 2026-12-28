// The shared tests of the websocket packages. They need Vitest, so they live in this test-only
// package (a dev dependency), never in a production one.
import './leyyo/guard.ts';

export { wsAuthSuite, wsSuite, type SuiteClient, type SuiteConnect } from './ws-suite.ts';
