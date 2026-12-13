import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {mkdirSync, mkdtempSync, readFileSync, readdirSync, rmdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {z} from 'zod';
import {Bridge} from '../server/bridge.ts';
import {DeliveryRouting} from '../server/delivery-routing.ts';
import {G2DeliveryAvailability} from '../server/g2-availability.ts';
import {normalize, normalizeProfile} from '../server/health/data.ts';
import {HealthVault} from '../server/health/vault.ts';
import {NotificationInbox} from '../server/notifications.ts';
import {PairingAuthority} from '../server/pairing-authority.ts';
import {WebhookSender} from '../server/webhook.ts';
import {legacyInbox, notificationFixture} from './notification-fixture.ts';

// Freeze the strict per-item format used by Mac 0.6.6. Its top-level reader
// strips unknown fields when it next writes the file.
const uuid = z.string().uuid(), timestamp = z.string().datetime();
const rollback = z.object({
  version: z.literal(1), sharingManaged:z.boolean().optional(),
  notifications:z.array(z.object({
    id:uuid, source_app:z.string(), title:z.string(), body:z.string(), observed_at:timestamp,
    source_verification:z.enum(['synthetic-test-marker', 'accessibility']),
    status:z.enum(['pending', 'accepted', 'failed', 'announced']),
    announcement:z.string().optional(), announced_at:timestamp.optional(),
    received_at:timestamp.optional(), dot_read_at:timestamp.optional(), client_response_at:timestamp.optional(),
    disposition:z.enum(['later', 'silent']).optional(), decided_at:timestamp.optional(),
    audience:uuid.optional(), sharing_epoch:uuid.optional(), device_owner:z.string().optional(),
  }).strict()).max(100),
});

async function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'notification-rollback-'));
  const path = join(dir, 'notification-state.json');
  const read = () => JSON.parse(readFileSync(path, 'utf8'));
  const write = (state: unknown) => writeFileSync(path, JSON.stringify(state));
  const now = Date.now(), epoch = randomUUID(), choice = randomUUID();
  writeFileSync(join(dir, 'notification-sharing.json'), JSON.stringify({
    version:1, id:choice, epoch, enabled:true, updatedAt:now,
  }));
  const hosts = ['callback.example.test'];
  const events: {notification_id:string; recipient_receipt:string; utterance_id:string}[] = [];
  const sender = new WebhookSender(async (_, raw) => {
    const event = JSON.parse(raw);
    if (event.type === 'verification') return {status:200, body:JSON.stringify({challenge:event.challenge})};
    events.push(event.data);
    return {status:202, body:'{}'};
  });
  const mac = new G2DeliveryAvailability(() => false);
  const routing = new DeliveryRouting(join(dir, 'routing.json'), mac, () => false);
  const bridgePath = join(dir, 'bridge-state.json');
  const openBridge = () => new Bridge(bridgePath, sender, hosts, undefined, {now:() => now, routing});
  const start = () => new NotificationInbox(path, bridge, () => now);
  let bridge = openBridge(), inbox = start();
  t.after(() => { inbox.close(); bridge.close(); mac.close(); rmSync(dir, {recursive:true, force:true}); });
  await bridge.subscribe({name:'utterance.created', arguments:{session_id:'personal-g2'},
    delivery:{mode:'webhook', url:'https://callback.example.test/voice', secret:'whsec_' + randomBytes(32).toString('base64')}});
  return {
    dir, path, bridgePath, choice, epoch, read, events, now, get inbox() { return inbox; }, get bridge() { return bridge; },
    restart(state?: unknown) {
      inbox.close();
      bridge.close();
      if (state !== undefined) write(state);
      bridge = openBridge();
      inbox = start();
    },
    async notify() {
      const id = randomUUID();
      const result = await inbox.submit({id, source_app:'Test', title:'Heading', body:'Private example',
        sharing_id:epoch, observed_at:new Date(now).toISOString(), source_verification:'accessibility'});
      assert.equal(result.status, 'accepted');
      const {notification_id, recipient_receipt, utterance_id} = events.at(-1)!;
      assert.equal(notification_id, id);
      return {ticket:{notification_id, recipient_receipt}, lookup:{notification_id:utterance_id}};
    },
  };
}

test('a failed upgrade preserves the legacy inbox and retries with the same Dot, paired device, history and vault', async t => {
  const f = await fixture(t);
  const pairing = join(f.dir, 'pairing'), client = 'http://127.0.0.1:55501';
  const authority = new PairingAuthority(pairing);
  const session = authority.exchange(authority.issue('https://fixture.tailtest.ts.net').code, client)!;
  const owner = authority.subject(session.token, client);
  assert.ok(owner);
  const vault = join(f.dir, 'health/state.enc'), key = randomBytes(32);
  const profile = normalizeProfile({height:171, weight:72}, f.now);
  const observations = normalize('recovery', {recharges:[{date:new Date(f.now).toISOString().slice(0,10), heart_rate_avg:60}]}, f.now);
  assert.ok(profile && observations.length);
  new HealthVault(vault).write(key, {version:1, owner, enabled:true, profile, observations});
  const health = new HealthVault(vault).read(key);
  await f.bridge.submit({id:randomUUID(), text:'Synthetic history entry'}, owner);
  const history = f.bridge.history(owner), recipient = f.bridge.notificationAudience();
  assert.equal(history.length, 1);
  assert.ok(recipient);

  // The old relay stored proof of activation next to a separate notification subscription.
  const proof = JSON.stringify(['notification-input-v1', f.choice, f.bridge.inputDestination()!.id]);
  writeFileSync(join(f.dir, 'notification-sharing-activation.json'), JSON.stringify({
    key:createHash('sha256').update(proof).digest('hex'), id:randomUUID(), createdAt:new Date(f.now).toISOString(),
    attempts:1, nextAttempt:f.now, delivery:'complete',
  }));
  const legacy = legacyInbox(f.choice, f.now);
  const at = new Date(f.now).toISOString();
  legacy.notifications.push({id:randomUUID(), source_app:'Test', title:'Heading', body:'Private example',
    observed_at:at, source_verification:'accessibility', received_at:at, status:'accepted',
    sharing_epoch:f.epoch, audience:legacy.subscription.receipt});
  const original = Buffer.from(JSON.stringify(legacy));
  f.events.length = 0;
  assert.equal(rollback.parse(legacy).notifications.length, 1);
  for (const file of ['location-subscription.json', 'switchbot-consent.json', 'weather-consent.json']) {
    writeFileSync(join(f.dir, file), randomBytes(32));
  }
  // Bridge startup can reorder JSON keys. All other files must remain byte-identical.
  const snapshot = () => new Map(readdirSync(f.dir, {recursive:true, withFileTypes:true})
    .filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name)).filter(path => path !== f.path)
    .map(path => [path, path === f.bridgePath ? JSON.parse(readFileSync(path, 'utf8')) : readFileSync(path)]));
  const before = snapshot();
  const verify = () => {
    assert.ok(isDeepStrictEqual(snapshot(), before), 'only the notification file may change');
    assert.ok(isDeepStrictEqual(new HealthVault(vault).read(key), health));
    assert.equal(new PairingAuthority(pairing).subject(session.token, client), owner);
    assert.deepEqual(f.bridge.history(owner), history);
    assert.equal(f.bridge.notificationAudience(), recipient);
  };

  mkdirSync(f.path + '.tmp'); // Block the atomic write without changing the original file.
  f.restart(legacy);
  assert.equal(f.inbox.status().notificationReception, 'unavailable');
  await assert.rejects(f.notify(), /connection unavailable/);
  assert.deepEqual(f.events, []);
  assert.ok(readFileSync(f.path).equals(original));
  verify();
  rmdirSync(f.path + '.tmp');
  f.restart();
  assert.equal(f.inbox.status().notificationReception, 'conversation');
  assert.ok(isDeepStrictEqual(f.read(), {...legacy, connection:{choice:f.choice, recipient}}),
    'the upgrade must add only the binding and preserve the old registration for rollback');
  verify();
  const {lookup, ticket} = await f.notify();
  f.restart();
  assert.equal(f.events.length, 1);
  assert.equal(f.inbox.status().notificationConversation, 'unconfirmed');
  assert.equal(f.inbox.pending(lookup).app_control?.recipient_receipt, ticket.recipient_receipt);
  verify();
});

for (const state of ['active', 'expired', 'missing receipt']) {
  test(`a pre-receipt item cannot acquire new permission during upgrade or rollback (${state})`, async t => {
    const f = await notificationFixture(t, 'registered');
    const {source} = f.previousItem();
    const old = f.snapshot();
    delete old.notifications[0].audience;
    if (state === 'missing receipt') delete old.subscription.receipt;
    if (state === 'expired') f.expireLegacy();
    writeFileSync(f.path, JSON.stringify(old));
    await f.restart();
    // 0.6.6 authorizes receipt-less rows only for the saved legacyRecipient.
    // A later renewal must not turn an expired or missing receipt into permission.
    const snapshot = f.snapshot();
    assert.equal(snapshot.legacyRecipient, state === 'active' ? source.recipient_receipt : null);
    assert.deepEqual(snapshot.subscription, old.subscription);
    assert.deepEqual(rollback.parse(snapshot).notifications, old.notifications);
    assert.deepEqual(f.relay.inbox.pending(source).notifications, []);
    assert.deepEqual(f.relay.inbox.pending({notification_id:source.notification_id}).notifications, []);
    assert.deepEqual(f.events, []);
  });
}

test('a migration probe and its retries stay local even when a verified conversation can receive notifications', async t => {
  const f = await fixture(t);
  const probe = {local_probe:true, id:randomUUID(), source_app:'Dot Notification Lab', title:'DOT-LAB-12ABCDEF',
    observed_at:new Date(f.now).toISOString(), source_verification:'synthetic-test-marker'};
  const state = f.read();
  assert.equal(f.inbox.status().notificationReception, 'conversation');
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await f.inbox.submit(probe), {notification_id:probe.id, status:'local_probe'});
    assert.deepEqual(f.read(), state);
    assert.equal(f.inbox.conversationAction(), undefined);
    assert.equal(f.inbox.status().notificationConversation, 'available');
    assert.deepEqual(f.inbox.pending({notification_id:probe.id}).notifications, []);
    assert.deepEqual(f.inbox.deliveryStatus({ids:[probe.id]}).notifications, [{id:probe.id,status:'unknown'}]);
    await assert.rejects(f.inbox.decide({notification_id:probe.id, disposition:'silent'}), {reason:'notification_unknown'});
    f.restart();
  }
  assert.deepEqual(f.events, []);
  await f.notify();
  assert.equal(f.events.length, 1);
});

test('only a fixed legacy Lab probe may use the active connection without an epoch', async t => {
  const f = await fixture(t);
  const probe = {id:randomUUID(), source_app:'Dot Notification Lab', title:'DOT-LAB-12ABCDEF',
    observed_at:new Date(f.now).toISOString(), source_verification:'synthetic-test-marker',
    body:'通知の読み取りテスト 1。選択・検知後にDotへ自動送信します。'};
  for (const changes of [{body:'Private content'}, {sharing_id:randomUUID()}, {source_verification:'accessibility'}]) {
    await assert.rejects(f.inbox.submit({...probe, ...changes}), /sharing is stopped/);
  }
  assert.deepEqual(f.events, []);
  assert.deepEqual(await f.inbox.submit(probe), {notification_id:probe.id, status:'accepted'});
  assert.equal(f.events.length, 1);
});

test('a relay restart preserves the one-item grant and the strict 0.6.6 item format', async t => {
  const f = await fixture(t);
  const {ticket, lookup} = await f.notify();
  const snapshot = f.read();
  assert.equal(rollback.parse(snapshot).notifications[0].audience, ticket.recipient_receipt);
  assert.equal(snapshot.signals.length, 1);
  assert.doesNotMatch(JSON.stringify(snapshot.signals), /Private example|Heading/);
  f.restart();
  assert.equal(f.inbox.pending(lookup).app_control?.recipient_receipt, ticket.recipient_receipt);
  assert.equal(f.inbox.pending(ticket).notifications[0].body, 'Private example');
  await f.inbox.decide({...ticket, disposition:'silent'});
  f.restart();
  assert.equal(f.inbox.status().notificationConversation, 'confirmed');
  assert.equal(rollback.parse(f.read()).notifications[0].disposition, 'silent');
});

test('the inline test-build format is rewritten once and a rollback write cannot revive its grants', async t => {
  const f = await fixture(t);
  const {ticket, lookup} = await f.notify();
  const inline = f.read();
  const {conversation, signal_id} = inline.signals[0];
  delete inline.signals;
  Object.assign(inline.notifications[0], {conversation, signal_id});
  assert.equal(rollback.safeParse(inline).success, false);
  f.restart(inline);
  const oldWriter = rollback.parse(f.read());
  assert.equal(f.inbox.pending(lookup).app_control?.recipient_receipt, ticket.recipient_receipt);
  f.restart(oldWriter);
  assert.equal(f.inbox.pending(lookup).app_control, undefined);
  assert.deepEqual(f.inbox.pending(ticket).notifications, []);
  await assert.rejects(f.inbox.decide({...ticket, disposition:'silent'}));
  const next = await f.notify();
  f.restart();
  assert.equal(f.inbox.pending(next.ticket).notifications.length, 1);
  assert.deepEqual(f.inbox.pending(ticket).notifications, []);
  assert.equal(f.read().signals.length, 1);
});

test('mixed, corrupt or ambiguous signal metadata never grants access to a different item', async t => {
  const f = await fixture(t);
  const a = await f.notify(), b = await f.notify();
  const snapshot = f.read();
  for (const scenario of ['receipt', 'signal', 'id', 'duplicate', 'oversized', 'mixed', 'broken']) {
    const state = structuredClone(snapshot);
    const [first, second] = state.signals;
    switch (scenario) {
      case 'receipt': state.notifications[0].audience = b.ticket.recipient_receipt; break;
      case 'signal': [first.signal_id, second.signal_id] = [second.signal_id, first.signal_id]; break;
      case 'id': [first.id, second.id] = [second.id, first.id]; break;
      case 'duplicate': state.signals.push(first); break;
      case 'oversized': state.signals = Array(101).fill(first); break;
      case 'mixed': state.notifications[0].signal_id = first.signal_id; break;
      case 'broken': first.signal_id = 'invalid'; break;
    }
    f.restart(state);
    assert.equal(f.inbox.pending(a.lookup).app_control, undefined, scenario);
    assert.deepEqual(f.inbox.pending(a.ticket).notifications, [], scenario);
    assert.deepEqual(f.inbox.pending({...a.ticket, recipient_receipt:b.ticket.recipient_receipt}).notifications, [], scenario);
  }
});

test('the signal index and inbox evict the same item at 100 notifications', async t => {
  const f = await fixture(t);
  const first = await f.notify();
  for (let i = 0; i < 99; i++) await f.notify();
  const last = await f.notify();
  const snapshot = f.read();
  const items = rollback.parse(snapshot).notifications;
  assert.equal(items.length, 100);
  assert.deepEqual(snapshot.signals.map((s: {id:string}) => s.id), items.map(n => n.id));
  f.restart();
  assert.equal(f.inbox.pending(first.lookup).app_control, undefined);
  assert.deepEqual(f.inbox.pending(first.ticket).notifications, []);
  assert.equal(f.inbox.pending(last.ticket).notifications.length, 1);
});
