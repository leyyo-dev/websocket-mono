// The literals of @leyyo/websocket-types get their FQNs here (the types package has no
// @leyyo/core): their texts are under these FQNs, and they are `literal` stereotypes.
import { defineLiteral } from '@leyyo/core';
import {
  LiveHttpMethodItems,
  LiveMessageTypeItems,
  LiveRecordEventItems,
} from '@leyyo/websocket-types';

defineLiteral(LiveMessageTypeItems, 'leyyo.websocket.LiveMessageType');
defineLiteral(LiveHttpMethodItems, 'leyyo.websocket.LiveHttpMethod');
defineLiteral(LiveRecordEventItems, 'leyyo.websocket.LiveRecordEvent');
