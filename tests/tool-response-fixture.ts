import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Bridge } from '../server/bridge.ts';
import { DeliveryRouting } from '../server/delivery-routing.ts';
import { G2DeliveryAvailability } from '../server/g2-availability.ts';
import { NotificationInbox } from '../server/notifications.ts';
import { LocationContext } from '../server/location.ts';
import { WebhookSender } from '../server/webhook.ts';
import { rpc } from '../server/http.ts';

type Cleanup = { after: (fn: () => void) => void };

// Simulate one reachable paired device. Use the actual conversation, status,
// receipt checks and G2 delivery decision for both HTTP and direct tool tests.
export function routedRelay(t: Cleanup, directory: string, owner = 'a'.repeat(64)) {
  const runtime = 'b'.repeat(64);
  const availability = new G2DeliveryAvailability((subject, id) => subject === owner && id === runtime);
  availability.observe(owner, runtime);
  const off = availability.changes.subscribe(() => {
    const challenge = availability.challenge(owner, runtime);
    if (challenge) assert.ok(availability.respond(owner, runtime, {id: challenge.id, state: 'available'}));
  });
  t.after(() => { off(); availability.close(); });
  const routing = new DeliveryRouting(join(directory, 'routing.json'), availability, subject => subject === owner);
  const hosts = ['callback.example.test'];
  const receipts = new Map<string, string>();
  const sender = new WebhookSender(async (_url, body) => {
    const event = JSON.parse(body);
    if (event.data?.source === 'mac_notification') {
      assert.equal(event.name, 'utterance.created');
      receipts.set(event.data.notification_id, event.data.recipient_receipt);
    }
    return { status: 200, body: JSON.stringify(event.type === 'verification' ? { challenge: event.challenge } : {}) };
  });
  const bridgePath = join(directory, 'bridge.json');
  const notificationPath = join(directory, 'notifications.json');
  const bridge = new Bridge(bridgePath, sender, hosts, undefined, {routing});
  const epoch = randomUUID();
  writeFileSync(join(directory, 'notification-sharing.json'),
    JSON.stringify({version: 1, id: randomUUID(), epoch, updatedAt: Date.now(), enabled: true}));
  const inbox = new NotificationInbox(notificationPath, bridge);
  const subscription = { arguments: { session_id: 'personal-g2' },
    delivery: { mode: 'webhook', url: 'https://callback.example.test/events', secret: 'whsec_' + randomBytes(32).toString('base64') } };
  function readNotification(id: string) {
    const receipt = receipts.get(id);
    assert.ok(receipt);
    const args = {notification_id: id, recipient_receipt: receipt};
    assert.deepEqual(inbox.pending(args).notifications.map(n => n.notification_id), [id]);
    return args;
  }
  return {directory, bridgePath, notificationPath, bridge, inbox, sender, hosts, subscription, routing, owner, epoch, readNotification};
}

export async function toolFixture(t: Cleanup) {
  const directory = mkdtempSync(join(tmpdir(), 'dot-tool-reasons-'));
  const relay = routedRelay(t, directory);
  const {bridge, inbox, sender, hosts, subscription} = relay;
  const location = new LocationContext(join(directory, 'location.json'), sender, hosts,
    (input, guard, context) => bridge.sendMessage(input, guard, context));
  t.after(() => { inbox.close(); bridge.close(); location.close(); rmSync(directory, { recursive: true, force: true }); });
  await bridge.subscribe({ ...subscription, name: 'utterance.created' });
  const utterance = randomUUID();
  await bridge.submit({ id: utterance, text: 'Synthetic owner input' });
  const notification = async () => {
    const id = randomUUID();
    await inbox.submit({ id, source_app: 'Fixture', title: 'Synthetic notification', body: 'Fixture body',
      observed_at: new Date().toISOString(), source_verification: 'synthetic-test-marker', sharing_id: relay.epoch });
    return relay.readNotification(id);
  };
  const call = (name: string, args?: unknown) => rpc(bridge,
    { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name, arguments: args, _meta: { progressToken: 'fixture' } } },
    inbox, location) as Promise<any>;
  return { ...relay, location, utterance, notification, call };
}
