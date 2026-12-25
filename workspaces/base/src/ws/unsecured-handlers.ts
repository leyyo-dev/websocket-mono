import {
  type AnyClass,
  config,
  deployment,
  DeveloperError,
  developerTodos,
  developerWarnings,
  type Environment,
  type HandlerPlan,
  registry,
  settings,
  suppressions,
  WarningSettings,
} from '@leyyo/core';
import { WsConfig } from '../config/ws.config.ts';
import { classOrigin } from './class-origin.ts';

/** An `@OnMessage` handler as `unsecuredHandlers.check` looks at it. */
interface CheckedHandler {
  /** The `@WsController` class. */
  readonly cls: AnyClass;
  readonly member: string;
  /** The message type it takes: `orders.create`. */
  readonly type: string;
  /** The compiled handler, whose middleware is its chain (the app's, the class's, the method's). */
  readonly plan: Pick<HandlerPlan, 'middleware'>;
  /**
   * Whether the connections are secured before any message: the server requires them to
   * authenticate (`isAuthRequired`) with a secured `@OnAuthenticate` handler (or one trusted,
   * `isAuthTrusted`), or an `@OnConnect` handler has a security middleware.
   */
  readonly isConnectionSecured: boolean;
}

/** The environments where a handler without security is closed; elsewhere it is a warning. */
const CLOSING_ENVIRONMENTS: readonly Environment[] = ['production', 'staging'];

/**
 * The check of an `@OnMessage` handler without security, run once as the controllers are mounted
 * (common-1363), as `@leyyo/server` checks its routes: a handler none of whose middleware (the
 * app's of the `ws` context, its class's, its method's) carries the `security` tag, that has no
 * decorator tagged `opens-security` (`@Public` of `@leyyo/security`) on its method or its class,
 * and whose connections are not secured before (`isAuthRequired` with a secured
 * `@OnAuthenticate`, a secured `@OnConnect`), is a
 * `DeveloperWarning` (`leyyo.websocket.handler.unsecured`), also written to `.TODO.md` on a
 * developer machine. In production and staging it is closed too: its messages are answered with a
 * developer error. The handlers of Leyyo's own controllers (`classOrigin`) are not
 * checked. `@Suppress(key, reason)` on the controller or the handler, or `suppress` of
 * `WarningSettings`, silences the warning and keeps the handler open.
 */
interface UnsecuredHandlers {
  /**
   * Checks a handler and warns when it has no security.
   * @returns The developer error to close it with; `undefined` when it runs (it has security, is
   * `@Public`, is Leyyo's own, the warning is silenced, or `shouldClose` is off).
   */
  check(handler: CheckedHandler): DeveloperError | undefined;
  /**
   * Whether the `@OnAuthenticate` handlers of a server with `isAuthRequired`, none of which has a
   * security middleware, are trusted to verify the credentials in their body: the developer
   * suppressed `leyyo.websocket.authenticate.unsecured` on one of them (or in `WarningSettings`).
   * Otherwise warns with that key: an empty handler would let every connection authenticate.
   */
  isAuthTrusted(handlers: readonly { readonly cls: AnyClass; readonly member: string }[]): boolean;
  /**
   * Whether a handler without security is closed: in production and staging
   * (`deployment.environment` of leyyo/core, `production` until `DEPLOY_ENV` or `NODE_ENV` states
   * it) unless `WS_SHOULD_CLOSE_UNSECURED_HANDLERS=false`; in a stated development or test
   * environment and before the config is loaded, it is a warning only.
   */
  readonly shouldClose: boolean;
}

class UnsecuredHandlersImpl implements UnsecuredHandlers {
  check(handler: CheckedHandler): DeveloperError | undefined {
    const { cls, member, type } = handler;
    if (
      handler.isConnectionSecured ||
      handler.plan.middleware.some((m) => m.def.tags.includes('security'))
    ) {
      return undefined;
    }
    const opens = registry.decoratorsOf(cls, { tags: ['opens-security'] });
    if (opens.some((e) => e.member === undefined || e.member === member)) {
      return undefined;
    }
    if (classOrigin.isOfLeyyo(cls)) {
      return undefined;
    }
    const where = `${cls.name}.${member}`;
    const key = 'leyyo.websocket.handler.unsecured';
    const message = `The WebSocket handler ${where} of ${type} has neither security nor @Public`;
    const params = {
      type,
      target: where,
      hint: 'Every message handler says who may send it: a security middleware (@Authenticate, a permission rule, an app-wide one of the ws context), connections that must authenticate (WS_IS_AUTH_REQUIRED with a secured @OnAuthenticate, a secured @OnConnect), or @Public for a message open to everyone. In production and staging, and while DEPLOY_ENV (or NODE_ENV) states no environment, a handler that says nothing is closed (its messages are answered with a developer error) unless WS_SHOULD_CLOSE_UNSECURED_HANDLERS=false.',
      fix: `Put a security decorator of @leyyo/security on ${where} or its controller (or add one for the app, or require connections to authenticate), or @Public() when the message is open on purpose.`,
    };
    const target = { cls, member };
    // eslint-disable-next-line leyyo/developer-warning-key -- the literal above, also used to read its suppression
    developerWarnings.warn(key, message, params, target);
    if (
      suppressions.reasonOf(key, target) !== undefined ||
      (settings.isLoaded && Object.hasOwn(settings.get(WarningSettings).suppress, key))
    ) {
      return undefined;
    }
    const error = new DeveloperError('leyyo.websocket.unsecured-handler', message, params);
    developerTodos.write(error);
    return this.shouldClose ? error : undefined;
  }

  isAuthTrusted(handlers: readonly { readonly cls: AnyClass; readonly member: string }[]): boolean {
    const key = 'leyyo.websocket.authenticate.unsecured';
    if (settings.isLoaded && Object.hasOwn(settings.get(WarningSettings).suppress, key)) {
      return true;
    }
    if (handlers.some((h) => suppressions.reasonOf(key, h) !== undefined)) {
      return true;
    }
    const [first] = handlers;
    const targets = handlers.map((h) => `${h.cls.name}.${h.member}`);
    developerWarnings.warn(
      'leyyo.websocket.authenticate.unsecured',
      `Connections must authenticate, but no @OnAuthenticate handler has a security decorator: ${targets.join(', ')}`,
      {
        targets,
        hint: 'isAuthRequired lets a connection in once its @OnAuthenticate handlers pass; one that checks nothing lets everyone in. So isAuthRequired alone does not count as the security of the message handlers here: each is checked on its own, and closed in production and staging when it has none.',
        fix: `Put a security decorator of @leyyo/security (@Authenticate()) on ${targets[0] ?? 'the @OnAuthenticate handler'}. When its body verifies the credentials itself and throws when they are wrong, say so: @Suppress('${key}', 'verifies the token itself').`,
      },
      first,
    );
    return false;
  }

  get shouldClose(): boolean {
    return (
      config.isLoaded &&
      CLOSING_ENVIRONMENTS.includes(deployment.environment) &&
      config.get(WsConfig).shouldCloseUnsecuredHandlers
    );
  }
}

/** The check of `@OnMessage` handlers without security, as the controllers are mounted. */
export const unsecuredHandlers: UnsecuredHandlers = new UnsecuredHandlersImpl();
