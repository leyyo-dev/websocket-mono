import type { LiveEventData } from '@leyyo/websocket-types';

/** An event the buffer keeps: its data, its position and when this pod heard it. */
export interface BufferedEvent {
  readonly position: string;
  readonly data: LiveEventData;
  /** Epoch milliseconds. */
  readonly at: number;
}

/** How much the buffer keeps per room. */
export interface LiveBufferLimits {
  /** The most events of one room; the oldest go first. */
  readonly size: number;
  /** How long an event is kept, in milliseconds; `0` keeps none. */
  readonly maxAgeMs: number;
}

/**
 * The last events of each room of this pod (a topic and an isolation), for the `since` of a
 * `subscribe`: memory only, bounded by count and age. It is a cache (`g:cas.1.3`): every pod hears
 * the same events, and an event it no longer has only costs the client a `resync`.
 */
export class LiveBuffer {
  private readonly _rooms = new Map<string, BufferedEvent[]>();

  /** Takes the limits; `now` gives the time (epoch milliseconds), `Date.now` by default. */
  constructor(
    private readonly _limits: LiveBufferLimits,
    private readonly _now: () => number = Date.now,
  ) {}

  /** The number of rooms with events. */
  get rooms(): number {
    return this._rooms.size;
  }

  /**
   * Keeps an event of a room; `false` when the room has it already (the same position, heard
   * twice), so it is not sent again.
   */
  add(room: string, position: string, data: LiveEventData): boolean {
    const events = this._fresh(room);
    if (events.some((e) => e.position === position)) {
      return false;
    }
    if (this._limits.maxAgeMs <= 0) {
      return true;
    }
    events.push({ position, data, at: this._now() });
    if (events.length > this._limits.size) {
      events.splice(0, events.length - this._limits.size);
    }
    this._rooms.set(room, events);
    return true;
  }

  /**
   * The events of a room after `since`, oldest first; `undefined` when the room no longer has the
   * event at `since` (too old, pushed out, or never heard on this pod): the client loads again.
   */
  after(room: string, since: string): readonly BufferedEvent[] | undefined {
    const events = this._fresh(room);
    const index = events.findIndex((e) => e.position === since);
    return index < 0 ? undefined : events.slice(index + 1);
  }

  /** Forgets the events past their age, and the rooms left without one. */
  prune(): void {
    for (const room of [...this._rooms.keys()]) {
      this._fresh(room);
    }
  }

  /** Forgets every event. */
  clear(): void {
    this._rooms.clear();
  }

  /** The events of a room still within their age; a room left without one is forgotten. */
  private _fresh(room: string): BufferedEvent[] {
    const events = this._rooms.get(room);
    if (events === undefined) {
      return [];
    }
    const oldest = this._now() - this._limits.maxAgeMs;
    const first = events.findIndex((e) => e.at > oldest);
    if (first < 0) {
      this._rooms.delete(room);
      return [];
    }
    if (first > 0) {
      events.splice(0, first);
    }
    return events;
  }
}
