import { afterEach, beforeEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { NoInput, provider, type HandlerContext } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  EntityNotification,
  NOTIFICATION_TOPIC,
  notifier,
  type NotificationContent,
  type NotificationDelivery,
  type NotificationRecipient,
} from '@leyyo/entity';
import { MemoryHttpProvider } from '@leyyo/server';
import { OnConnect, WS_CONNECTION, WsController, wsServer } from '@leyyo/websocket';
import { WsNotificationChannel } from '@leyyo/websocket/notification';
import { FakeWsProvider } from './fake.ts';

class OrderShipped extends EntityNotification {
  readonly name = 'velo.shop.OrderShipped';
  override readonly channels = ['inbox', 'websocket'];

  override render(channel: string, recipient: NotificationRecipient): NotificationContent {
    return channel === 'websocket' ? { text: `Order o-7 shipped, ${recipient.id}` } : this.toData();
  }

  toData(): NotificationContent {
    return { orderId: 'o-7' };
  }
}

/** Joins the room of the user its handshake names (`?user=`), as an `@OnAuthenticate` handler would. */
@WsController()
class UserSocket {
  @OnConnect()
  @NoInput()
  connected(_input: undefined, ctx: HandlerContext): void {
    const connection = ctx.get(WS_CONNECTION);
    const user = connection.handshake.query['user'];
    if (typeof user === 'string') {
      connection.join(`users.${user}`);
    }
  }
}

type Sent = { type: string; data: unknown }[];

/** Opens a connection of a user whose socket records what it is sent. */
async function connect(user: string): Promise<Sent> {
  const sent: Sent = [];
  wsServer.open(
    {
      send: (type, data) => {
        sent.push({ type, data });
      },
      close: () => undefined,
    },
    { path: '/ws', query: { user }, headers: {} },
  );
  await testTool.flush();
  return sent;
}

/** The deliveries of the notification for the websocket channel, as the outbox hands them over. */
const socketDeliveries = (recipients: readonly NotificationRecipient[]): NotificationDelivery[] =>
  notifier
    .eventsOf('velo.shop.Order', recipients, new OrderShipped())
    .map((i) => i.data as unknown as NotificationDelivery)
    .filter((i) => i.channel === 'websocket');

beforeEach(async () => {
  MemoryHttpProvider.create().http({ contextPath: 'app' }).attach();
  FakeWsProvider.create().attach();
  wsServer.mount({ controllers: [UserSocket] });
  await wsServer.connectRelay();
});

afterEach(async () => {
  notifier.$testReset();
  await wsServer.close();
  wsServer.$testReset();
  provider.$testClear('ws');
  provider.$testClear('http-server');
});

describe('WsNotificationChannel', () => {
  test('[websocket-t207] sends a delivery of the notifier to every socket of its recipient, with what the notification renders for it', async () => {
    notifier.use(new WsNotificationChannel());
    const [ada1, ada2, bob] = [await connect('ada'), await connect('ada'), await connect('bob')];
    const [delivery] = socketDeliveries([{ id: 'ada' }]);
    assert.ok(delivery !== undefined);
    await notifier.handle(NOTIFICATION_TOPIC, delivery);
    const expected = [
      {
        type: 'notification',
        data: {
          id: delivery.id,
          notification: 'velo.shop.OrderShipped',
          content: { text: 'Order o-7 shipped, ada' },
          entity: 'velo.shop.Order',
          createdAt: delivery.createdAt,
        },
      },
    ];
    testMatch.same(ada1, expected);
    testMatch.same(ada2, expected);
    testMatch.same(bob, []);
  });

  test('[websocket-t208] sends with the name, message type and room it is given', async () => {
    const channel = new WsNotificationChannel({
      name: 'socket',
      type: 'inbox.arrived',
      roomOf: (r) => `users.${r.id.toLowerCase()}`,
    });
    assert.equal(channel.name, 'socket');
    const ada = await connect('ada');
    const [delivery] = socketDeliveries([{ id: 'ADA' }]);
    assert.ok(delivery !== undefined);
    await channel.send(delivery);
    assert.deepEqual(
      ada.map((i) => i.type),
      ['inbox.arrived'],
    );
  });

  test('[websocket-t209] a recipient without an open socket gets nothing, and the send still passes', async () => {
    const bob = await connect('bob');
    const [delivery] = socketDeliveries([{ id: 'ada' }]);
    assert.ok(delivery !== undefined);
    await new WsNotificationChannel().send(delivery);
    testMatch.same(bob, []);
  });
});
