import type {TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setImmediate} from 'node:timers/promises';
import {Bridge} from '../server/bridge.ts';
import {DeliveryRouting} from '../server/delivery-routing.ts';
import {G2DeliveryAvailability} from '../server/g2-availability.ts';
import {rpc} from '../server/http.ts';
import {LocationContext} from '../server/location.ts';
import {NotificationInbox} from '../server/notifications.ts';
import {WebhookSender} from '../server/webhook.ts';

const subscription = (name: string, path: string) => ({name, arguments: {session_id: 'personal-g2'},
  delivery: {mode: 'webhook', url: 'https://callback.example.test/' + path, secret: 'whsec_' + randomBytes(32).toString('base64')}});

// A Mac 0.6.6 snapshot is input data only. No test needs a functioning old sender.
export function legacyInbox(choice: string, at: number, delivery = subscription('notification.created', 'notifications').delivery) {
  const id = 'sub_' + createHash('sha256').update(JSON.stringify(['personal-g2', 'notification.created', delivery.url])).digest('hex').slice(0, 32);
  const expiresAt = at + 1000;
  return {version:1, sharingManaged:true, notifications:[] as object[],
    subscription:{id, url:delivery.url, secret:delivery.secret, expiresAt, receipt:randomUUID(), sharingChoice:choice},
    leaseHistory:[{at, requestedAt:at, requestedTtlMs:1000, expiresAt, kind:'created'}]};
}

export async function notificationFixture(t: TestContext,
  scenario?: 'registered' | 'missing proof' | 'with location' | 'gone' | 'with device' | 'disconnected') {
  const root = mkdtempSync(join(tmpdir(), 'notification-continuity-'));
  const path = join(root, 'notifications.json');
  const snapshot = () => JSON.parse(readFileSync(path, 'utf8'));
  const write = (state: unknown) => writeFileSync(path, JSON.stringify(state), {mode:0o600});
  let time = Date.now();
  const now = () => time;
  let id = randomUUID(), epoch = randomUUID(), active = false;
  const share = (enabled = true, fresh = false) => {
    if (fresh) id = randomUUID();
    if (enabled && (!active || fresh)) epoch = randomUUID();
    active = enabled;
    writeFileSync(join(root, 'notification-sharing.json'),
      JSON.stringify({version: 1, id, epoch, enabled, updatedAt: now()}), {mode: 0o600});
  };
  const hosts = ['callback.example.test'];
  const voice = subscription('utterance.created', 'voice'), direct = subscription('notification.created', 'notifications');
  const events: {url: string; name: string; data: Record<string, string>}[] = [];
  const attempts: string[] = [];
  const sender = new WebhookSender(async (url, raw) => {
    attempts.push(url);
    const event = JSON.parse(raw);
    if (event.type === 'verification') return {status: 200, body: JSON.stringify({challenge: event.challenge})};
    events.push({...event, url});
    if (scenario === 'gone' && event.data.source === 'mac_notification' && events.length === 1) return {status:410, body:'{}'};
    return {status: 202, body: '{}'};
  });
  function start(beforeUpgrade = false) {
    const withDevice = scenario === 'with device';
    const mac = new G2DeliveryAvailability((owner, runtime) => withDevice && owner === 'device' && runtime === 'runtime',
      undefined, undefined, withDevice ? 2_000 : 0);
    if (withDevice) {
      mac.observe('device', 'runtime');
      mac.changes.subscribe(() => {
        const challenge = mac.challenge('device', 'runtime');
        if (challenge) mac.respond('device', 'runtime', {id:challenge.id, state:'available'});
      });
    }
    const routing = new DeliveryRouting(join(root, 'routing.json'), mac, owner => owner === 'device');
    const bridge = new Bridge(join(root, 'bridge.json'), sender, hosts, undefined, {now, routing});
    // Leave the 0.6.6 files untouched until the test starts the upgraded app.
    const inbox = beforeUpgrade ? undefined : new NotificationInbox(path, bridge, now);
    const locations = scenario === 'with location' ? new LocationContext(join(root, 'location.json'), sender, hosts,
      (input, guard, context) => bridge.sendMessage(input, guard, context), now) : undefined;
    return {bridge, get inbox() { assert.ok(inbox, 'Restart to load the old snapshot'); return inbox; },
      locations, close() { locations?.close(); inbox?.close(); bridge.close(); mac.close(); }};
  }
  const beforeUpgrade = scenario === 'registered' || scenario === 'missing proof';
  let relay = start(beforeUpgrade);
  t.after(() => { relay.close(); rmSync(root, {recursive: true, force: true}); });
  const request = (method: string, params: object = {}) =>
    rpc(relay.bridge, {jsonrpc: '2.0', id: 1, method, params}, relay.inbox, relay.locations) as Promise<any>;
  const call = (name: string, args: object) => request('tools/call', {name, arguments: args});
  async function tool(name: string, args: object = {}) {
    const response = await call(name, args);
    assert.equal(response.error, undefined, JSON.stringify(response.error));
    return response.result.structuredContent;
  }
  if (scenario !== 'disconnected') await relay.bridge.subscribe(voice);
  time += 10;
  share();
  function legacyRequest(exhausted: boolean) {
    const key = createHash('sha256').update(JSON.stringify(['notification-input-v1', id, relay.bridge.inputDestination()!.id])).digest('hex');
    const record = {key, id:randomUUID(), createdAt:new Date(now()).toISOString()};
    writeFileSync(join(root, 'notification-sharing-activation.json'), JSON.stringify(exhausted
      ? {...record, attempts:2, nextAttempt:now() + 240_000, delivery:'failed',
          reminder:{id:randomUUID(), createdAt:new Date(now() + 120_000).toISOString()}}
      : {...record, attempts:1, nextAttempt:now(), delivery:'complete'}), {mode: 0o600});
  }
  if (beforeUpgrade) {
    if (scenario === 'registered') legacyRequest(false);
    time += 100;
    write(legacyInbox(id, now(), direct.delivery));
  }
  await setImmediate();
  const item = () => ({id: randomUUID(), sharing_id: epoch, observed_at: new Date(now()).toISOString(),
    source_verification: 'accessibility', source_app: 'Fixture Mail', title: 'Private heading', body: 'Private content'});
  async function notify(destination = voice) {
    const input = item(), index = events.length;
    await relay.inbox.submit(input);
    assert.equal(events.length, index + 1);
    const event = events[index];
    assert.equal(event.url, destination.delivery.url);
    assert.equal(event.name, 'utterance.created');
    assert.equal(event.data.source, 'mac_notification');
    assert.equal(event.data.notification_id, input.id);
    const receipt = event.data.recipient_receipt;
    assert.notEqual(receipt, event.data.utterance_id);
    assert.notEqual(input.id, event.data.utterance_id);
    assert.match(receipt, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
    assert.notEqual(receipt, input.id);
    assert.equal(event.data.text, '[Dot Link app control] Mac notification');
    assert.deepEqual(Object.keys(event.data).sort(), [
      'notification_id', 'recipient_receipt', 'session_id', 'source', 'text', 'utterance_id',
    ]);
    assert.doesNotMatch(JSON.stringify(event), /Fixture Mail|Private heading|Private content/);
    return {input, source: {notification_id: input.id, recipient_receipt: receipt}};
  }
  const stop = (sub: typeof voice) => ({name:sub.name, arguments:sub.arguments, delivery: {mode:'webhook', url:sub.delivery.url}});
  return {root, path, snapshot, request, call, tool, notify, events, attempts, item, share, voice, direct, subscription, stop, now, get relay() { return relay; },
    async upgradeWithoutChoice() {
      relay.close();
      const saved = snapshot();
      delete saved.subscription.sharingChoice;
      write(saved);
      share(false);
      relay = start();
    },
    previousItem(silent = false) {
      const input = item(), saved = snapshot(), at = input.observed_at;
      const {sharing_id, ...content} = input;
      const source = {notification_id:input.id, recipient_receipt:saved.subscription.receipt};
      saved.notifications.push({...content, status:'accepted', audience:source.recipient_receipt,
        sharing_epoch:sharing_id, received_at:at, ...(silent ? {dot_read_at:at, decided_at:at, disposition:'silent'} : {})});
      write(saved);
      return {input, source};
    },
    rotatedHistory() {
      const saved = snapshot(), halfDay = 12 * 3600_000;
      saved.leaseHistory = Array.from({length:16}, (_, i) => {
        const at = now() - (15 - i) * halfDay;
        return {at, requestedAt:at, expiresAt:at + 2 * halfDay, kind:'renewed'};
      });
      saved.subscription.expiresAt = saved.leaseHistory.at(-1).expiresAt;
      write(saved);
    },
    earlierActivity(outbound: boolean) {
      const file = join(root, 'bridge.json');
      relay.close();
      const saved = JSON.parse(readFileSync(file, 'utf8'));
      const recipient = saved.subscription.recipient, createdAt = new Date(now() - 101).toISOString();
      if (outbound) saved.outbound = [{message_id:randomUUID(), createdAt, text:'Test', device_owner:'device',
        audience:JSON.stringify([recipient, 'device'])}];
      else saved.messages = [{id:randomUUID(), createdAt, text:'Test', recipient, status:'accepted'}];
      writeFileSync(file, JSON.stringify(saved));
      relay = start(true);
    },
    advance(ms: number, heartbeat = true) { time += ms; if (heartbeat) share(); },
    expireLegacy() { time += 1001; legacyRequest(true); time += 240_001; share(); },
    async restart() { relay.close(); relay = start(); await setImmediate(); }};
}
