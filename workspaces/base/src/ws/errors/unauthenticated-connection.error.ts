import { ErrorDef, UnauthorizedError } from '@leyyo/core';
import { FQN } from '../../namespace.ts';

/**
 * A message of a connection that has not authenticated yet, while the server requires it
 * (`isAuthRequired`): only `auth` and `ping` are taken before.
 */
@ErrorDef({
  message: 'The connection has not authenticated',
  group: 'security',
  fqn: FQN.of('UnauthenticatedConnectionError'),
})
export class UnauthenticatedConnectionError extends UnauthorizedError {}
