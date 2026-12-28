import { logger } from '@leyyo/core';
import type * as EntityPackage from '@leyyo/entity';
import { LiveRecordEventItems, type LiveRecordEvent } from '@leyyo/websocket-types';
import { FQN } from './leyyo/namespace.ts';

const log = logger.named(FQN.of('LiveLifecycleNeeds'));

/** What Live uses of `@leyyo/entity`, an optional peer. */
type EntityArea = Pick<typeof EntityPackage, 'entities' | 'entityNames' | 'repositories'>;

/**
 * Declares Live as the reader of the lifecycle events its topics name. A repository of
 * `@leyyo/entity` writes `{entity}.record-*` only when something reads it, and a need of the hub is
 * not known to it; so for every repository of this process, also one made later, the declared
 * topics that are lifecycle topics of its entity are declared with
 * `entities.$leyyo.needLifecycle`, until `stop`. A topic of the service's own, or of an entity
 * another service writes, matches no repository and declares nothing. Without `@leyyo/entity`
 * installed there is no repository and nothing happens.
 */
export class LiveLifecycleNeeds {
  /** What drops each declared need, by the entity's FQN. */
  private readonly _drops = new Map<string, () => void>();
  private _stopAdded: (() => void) | undefined;
  /** Changes with every `start` and `stop`, so a load that ends after a stop declares nothing. */
  private _run = 0;

  /** The entities declared now, sorted. */
  get entities(): readonly string[] {
    return [...this._drops.keys()].sort();
  }

  /**
   * Declares the lifecycle topics among `topics`, for the repositories made so far and those made
   * from now on. Resolves once those made so far are declared.
   */
  async start(topics: readonly string[]): Promise<void> {
    this.stop();
    const run = this._run;
    const wanted = new Set(topics);
    const area = await this._load();
    if (area === undefined || run !== this._run) {
      return;
    }
    this._stopAdded = area.repositories.onAdded((repo) => {
      this._declare(area, repo.definition.fqn, wanted);
    });
    for (const repo of area.repositories.list()) {
      this._declare(area, repo.definition.fqn, wanted);
    }
  }

  /** Drops every declared need. */
  stop(): void {
    this._run++;
    this._stopAdded?.();
    this._stopAdded = undefined;
    for (const drop of this._drops.values()) {
      drop();
    }
    this._drops.clear();
  }

  /** Declares the wanted events of an entity, once. */
  private _declare(area: EntityArea, entity: string, wanted: ReadonlySet<string>): void {
    if (this._drops.has(entity)) {
      return;
    }
    const events: LiveRecordEvent[] = LiveRecordEventItems.filter((event) =>
      wanted.has(area.entityNames.eventTopic(entity, event)),
    );
    if (events.length > 0) {
      this._drops.set(entity, area.entities.$leyyo.needLifecycle(entity, { events }));
      log.debug('live reads the lifecycle events of an entity', { entity, events });
    }
  }

  /** `@leyyo/entity`, or `undefined` when the application does not have it. */
  private async _load(): Promise<EntityArea | undefined> {
    try {
      return await import('@leyyo/entity');
    } catch (e) {
      if ((e as { code?: unknown } | null)?.code !== 'ERR_MODULE_NOT_FOUND') {
        log.warn('@leyyo/entity could not be loaded; live declares no lifecycle reader', {
          error: e,
        });
      }
      return undefined;
    }
  }
}
