// leyyo-define:literal
const ITEMS = [
  'record-created',
  'record-updated',
  'record-trashed',
  'record-recovered',
  'record-removed',
] as const;
/**
 * What happened to a record, the last segment of the type of a live event of an entity
 * (`user.record-updated`): the lifecycle topics of leyyo/entity-mono. A client drops the record on
 * `record-removed` and `record-trashed`, fetches it again on `record-updated` when its revision is
 * newer, and fetches it or its list on `record-created` and `record-recovered`.
 */
export type LiveRecordEvent = (typeof ITEMS)[number];
/** Every lifecycle event of a record. */
export const LiveRecordEventItems: readonly [LiveRecordEvent, ...LiveRecordEvent[]] = ITEMS;
