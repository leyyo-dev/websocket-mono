import {
  type AnyClass,
  type DecoratorDef,
  Input,
  Output,
  registry,
  setupError,
  toNode,
  type TypeInput,
} from '@leyyo/core';
import { wsApiOf } from './ws-api.ts';

/**
 * The check of a `@WsController` that serves a message contract (`@WsApi`), run once as the
 * controllers are mounted, before their handlers are compiled: a controller without a contract is
 * not touched.
 */
interface WsApiCheck {
  /**
   * Checks that the controller serves its contract as declared.
   * @param cls The `@WsController` class.
   * @param messageDef The definition of `@OnMessage`.
   * @throws {DeveloperError} `leyyo.websocket.contract-types` when the contract's `@OnMessage`
   * types are not its `types`; `leyyo.websocket.contract-method` when the controller does not
   * override a method of the contract; `leyyo.websocket.contract-type` when an override takes
   * another type; `leyyo.websocket.contract-io` when it declares another input or output.
   */
  check(cls: AnyClass, messageDef: DecoratorDef<string>): void;
}

class WsApiCheckImpl implements WsApiCheck {
  check(cls: AnyClass, messageDef: DecoratorDef<string>): void {
    const api = wsApiOf(cls);
    if (api === undefined) {
      return;
    }
    const { contract, spec } = api;
    const messages = registry
      .decoratorsOf(contract, { def: messageDef })
      .map((e) => ({ member: e.member ?? '', type: e.options as string }));
    if (spec.types !== undefined) {
      this._checkTypes(contract, spec.types, messages);
    }
    for (const { member, type } of messages) {
      const where = `${cls.name}.${member}`;
      const own: unknown = (cls.prototype as Record<string, unknown>)[member];
      if (own === (contract.prototype as Record<string, unknown>)[member]) {
        throw setupError(
          'leyyo.websocket.contract-method',
          `${cls.name} does not serve ${contract.name}.${member} of ${type}`,
          {
            target: where,
            contract: contract.name,
            type,
            hint: 'A controller that extends a message contract serves every message of it; a method it does not override would answer with leyyo.websocket.not-implemented.',
            fix: `Override ${member} in ${cls.name} with the contract's signature.`,
          },
        );
      }
      const served = registry
        .decoratorsOf(cls, { def: messageDef, member })
        .map((e) => e.options as string);
      if (served.length !== 1 || served[0] !== type) {
        throw setupError(
          'leyyo.websocket.contract-type',
          `${where} takes ${served.join(', ')}, its contract ${contract.name} ${type}`,
          {
            target: where,
            contract: contract.name,
            type,
            served,
            hint: 'The front ends and the API document know the message by the contract; an override that takes another type leaves them sending one nobody takes.',
            fix: `Remove @OnMessage from ${where} (it inherits the contract's), or change the type in the contract and its types package.`,
          },
        );
      }
      for (const [io, name] of [
        [Input, 'input'],
        [Output, 'output'],
      ] as const) {
        const given = this._typeOf(cls, member, io);
        const declared = this._typeOf(contract, member, io);
        if (given !== declared) {
          throw setupError(
            'leyyo.websocket.contract-io',
            `${where} declares another ${name} than its contract ${contract.name}: ${given ?? 'none'}, not ${declared ?? 'none'}`,
            {
              target: where,
              contract: contract.name,
              type,
              io: name,
              given,
              declared,
              hint: 'The input and the output of a message are those of the contract, which the front ends and the API document read.',
              fix: `Remove @${name === 'input' ? 'Input' : 'Output'} from ${where} (it inherits the contract's), or change it in the contract.`,
            },
          );
        }
      }
    }
  }

  /** Throws when the `@OnMessage` types of the contract are not its `types`. */
  private _checkTypes(
    contract: AnyClass,
    types: readonly string[],
    messages: readonly { readonly type: string }[],
  ): void {
    const declared = messages.map((m) => m.type);
    const missing = types.filter((t) => !declared.includes(t));
    const extra = declared.filter((t) => !types.includes(t));
    if (missing.length > 0 || extra.length > 0) {
      throw setupError(
        'leyyo.websocket.contract-types',
        `The messages of ${contract.name} are not the types of its types package: ${[
          ...missing.map((t) => `${t} has no method`),
          ...extra.map((t) => `${t} is not listed`),
        ].join(', ')}`,
        {
          contract: contract.name,
          missing,
          extra,
          hint: 'The types of @WsApi are the literal of the types package that the front ends load; every one has a method of the contract, and no method takes another.',
          fix: `Add the missing methods to ${contract.name} or remove the types from the literal, and add the types the methods take to the literal and the message map of the types package.`,
        },
      );
    }
  }

  /** The type of `@Input` or `@Output` of a member, as comparable text; none without one. */
  private _typeOf(
    cls: AnyClass,
    member: string,
    io: typeof Input | typeof Output,
  ): string | undefined {
    const [entry] = registry.decoratorsOf(cls, { def: registry.get(io), member });
    const type = (entry?.options as { readonly type: TypeInput } | undefined)?.type;
    return type === undefined ? undefined : JSON.stringify(toNode(type));
  }
}

/** The check of controllers that serve a message contract, as they are mounted. */
export const wsApiCheck: WsApiCheck = new WsApiCheckImpl();
