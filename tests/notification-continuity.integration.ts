import test, {type TestContext} from 'node:test';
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

async function fixture(t: TestContext, scenario?: 'registered' | 'missing proof' | 'with location' | 'gone') {
  const root = mkdtempSync(join(tmpdir(), 'notification-continuity-'));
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
  const subscription = (name: string, path: string) => ({name, arguments: {session_id: 'personal-g2'},
    delivery: {mode: 'webhook', url: 'https://callback.example.test/' + path, secret: 'whsec_' + randomBytes(32).toString('base64')}});
  const voice = subscription('utterance.created', 'voice'), direct = subscription('notification.created', 'notifications');
  const events: {url: string; name: string; data: Record<string, string>}[] = [];
  const sender = new WebhookSender(async (url, raw) => {
    const event = JSON.parse(raw);
    if (event.type === 'verification') return {status: 200, body: JSON.stringify({challenge: event.challenge})};
    events.push({...event, url});
    if (scenario === 'gone' && event.data.source === 'mac_notification' && events.length === 1) return {status:410, body:'{}'};
    return {status: 202, body: '{}'};
  });
  function start() {
    // This fixture has no connected glasses. Resolve the offline route immediately.
    const mac = new G2DeliveryAvailability(() => false, undefined, undefined, 0);
    const routing = new DeliveryRouting(join(root, 'routing.json'), mac, owner => owner === 'device');
    const bridge = new Bridge(join(root, 'bridge.json'), sender, hosts, undefined, {now, routing});
    const inbox = new NotificationInbox(join(root, 'notifications.json'), sender, hosts, now, routing);
    const locations = scenario === 'with location' ? new LocationContext(join(root, 'location.json'), sender, hosts,
      (input, guard, context) => bridge.sendMessage(input, guard, context), now) : undefined;
    return {bridge, inbox, locations, close() { locations?.close(); inbox.close(); bridge.close(); mac.close(); }};
  }
  let relay: ReturnType<typeof start>;
  t.after(() => { relay?.close(); rmSync(root, {recursive: true, force: true}); });
  relay = start();
  const request = (method: string, params: object = {}) =>
    rpc(relay.bridge, {jsonrpc: '2.0', id: 1, method, params}, relay.inbox, relay.locations) as Promise<any>;
  const call = (name: string, args: object) => request('tools/call', {name, arguments: args});
  async function tool(name: string, args: object = {}) {
    const response = await call(name, args);
    assert.equal(response.error, undefined, JSON.stringify(response.error));
    return response.result.structuredContent;
  }
  await relay.bridge.subscribe(voice);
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
  if (scenario === 'registered' || scenario === 'missing proof') {
    // Reproduce a pre-upgrade relay with a separate receiver and no conversation binding.
    if (scenario === 'registered') legacyRequest(false);
    time += 100;
    await relay.inbox.subscribe({...direct, ttlMs: 1000});
  } else relay.inbox.connectConversation(relay.bridge);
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
  return {request, call, tool, notify, events, item, share, voice, direct, subscription, stop, now, get relay() { return relay; },
    async upgradeWithoutChoice() {
      relay.close();
      const file = join(root, 'notifications.json');
      const saved = JSON.parse(readFileSync(file, 'utf8'));
      delete saved.subscription.sharingChoice;
      writeFileSync(file, JSON.stringify(saved));
      share(false);
      relay = start();
      relay.inbox.connectConversation(relay.bridge);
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
      relay = start();
    },
    advance(ms: number, heartbeat = true) { time += ms; if (heartbeat) share(); },
    expireLegacy() { time += 1001; legacyRequest(true); time += 240_001; share(); },
    async restart() { relay.close(); relay = start(); relay.inbox.connectConversation(relay.bridge); await setImmediate(); }};
}

test('discovery describes the notification workflow only on the shared connection', async t => {
  const f = await fixture(t, 'registered');
  const read = async () => (await Promise.all(['initialize', 'server/discover'].map(method => f.request(method))))
    .map(response => response.result.instructions);
  assert.deepEqual(await read(), [undefined, undefined]);
  await f.restart();
  const [instructions, discovery] = await read();
  assert.equal(discovery, instructions);
  assert.ok(instructions.length <= 512);
  assert.match(instructions, /verified utterance.created.*source=mac_notification.*get_pending_notifications.*notification_id and recipient_receipt/);
  assert.match(instructions, /announce_notification_to_g2 or set_notification_disposition/);
  await f.notify();
  assert.deepEqual(await read(), [instructions, instructions]);
});

test('a native restart preserves the sharing choice but fences old items and confirmation', async t => {
  const f = await fixture(t, 'registered');
  f.expireLegacy();
  await f.restart();
  const prior = await f.notify();
  await f.tool('get_pending_notifications', prior.source);
  await f.tool('set_notification_disposition', {...prior.source, disposition:'later'});
  assert.equal((await f.tool('get_status')).notificationConversation, 'confirmed');
  // The Mac keeps its intent ID. Its first heartbeat starts a new sharing epoch.
  f.share(false);
  await f.restart();
  f.share();
  assert.notEqual(f.item().sharing_id, prior.input.sharing_id);
  assert.equal((await f.tool('get_status')).notificationConversation, 'available');
  assert.deepEqual((await f.tool('get_pending_notifications', {...prior.source, include_deferred:true})).notifications, []);
  const fresh = await f.notify();
  assert.equal((await f.tool('get_status')).notificationConversation, 'unconfirmed');
  assert.equal((await f.tool('get_pending_notifications', fresh.source)).notifications.length, 1);
  await f.tool('set_notification_disposition', {...fresh.source, disposition:'silent'});
  assert.equal((await f.tool('get_status')).notificationConversation, 'confirmed');
  assert.equal(f.events.length, 2);
});

test('a gone notification callback blocks only that lease and never cancels ordinary conversation', async t => {
  const f = await fixture(t, 'gone');
  const voice = f.relay.bridge.inputDestination();
  const failed = await f.notify();
  await f.restart();
  assert.deepEqual(f.relay.bridge.inputDestination(), voice);
  assert.equal((await f.tool('get_status')).notificationReception, 'unavailable');
  await assert.rejects(f.relay.inbox.submit(f.item()), /connection unavailable/);
  const id = randomUUID();
  await f.relay.bridge.submit({id, text:'Still here?'}, 'device');
  assert.equal(f.events.length, 2);
  assert.equal(f.events[1].data.utterance_id, id);
  f.advance(100);
  await f.relay.bridge.subscribe(f.voice);
  assert.deepEqual((await f.tool('get_pending_notifications', failed.source)).notifications, []);
  const fresh = await f.notify();
  assert.equal((await f.tool('get_pending_notifications', fresh.source)).notifications.length, 1);
});

test('first enable uses just the existing conversation while the owner is silent', async t => {
  const f = await fixture(t);
  assert.equal(f.relay.inbox.deliveryStatus({ids:[]}).notificationUpgradeUnconfirmed, undefined);
  assert.deepEqual(f.events, []);
  const {events} = (await f.request('events/list')).result;
  assert.deepEqual(events.map((event: {name: string}) => event.name), ['utterance.created']);
  const status = async (state: string) => {
    const result = await f.tool('get_status');
    assert.equal(result.notificationSubscribed, false);
    assert.equal(result.notificationReception, 'conversation');
    assert.equal(result.notificationConversation, state);
    assert.equal(result.notificationSubscriptionExpired, undefined);
    assert.equal(result.notificationActivation, undefined);
  };
  await status('available');
  assert.deepEqual((await f.tool('get_pending_utterances')).utterances, []);
  const {input, source} = await f.notify();
  const withoutEvent = await f.tool('get_pending_notifications');
  assert.deepEqual(withoutEvent.notifications, []);
  assert.doesNotMatch(withoutEvent.connection_guidance, /update|restart|notification\.created/i);
  await status('unconfirmed');
  assert.deepEqual((await f.tool('get_pending_notifications', {...source, recipient_receipt: randomUUID()})).notifications, []);
  const {notifications} = await f.tool('get_pending_notifications', source);
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].body, input.body);
  await status('unconfirmed');
  await f.tool('set_notification_disposition', {...source, disposition: 'silent'});
  await status('confirmed');
  await f.restart();
  await f.relay.inbox.submit(input);
  assert.equal(f.events.length, 1);
  assert.deepEqual((await f.tool('get_pending_utterances')).utterances, []);
  assert.deepEqual(f.relay.bridge.history(), []);
  assert.deepEqual(f.relay.inbox.history(), []);
});

test('switching notifications off and back on preserves voice and location delivery across restart', async t => {
  const f = await fixture(t, 'with location');
  const location = f.subscription('location.updated', 'location');
  assert.ok((await f.request('events/subscribe', location)).result.id);
  const recipient = f.relay.bridge.notificationAudience();
  assert.ok(recipient);
  const sharing_id = randomUUID();
  const phoneHeartbeat = () => f.relay.locations!.control({sharing_id, enabled:true}, 'device');
  phoneHeartbeat();
  const previous = await f.notify();
  f.share(false);
  const checkDelivery = async (sequence: number, reception: string) => {
    const state = await f.tool('get_status');
    assert.equal(state.notificationReception, reception);
    assert.equal(state.notificationSubscribed, false);
    assert.equal(state.subscribed, true);
    assert.equal(state.locationSubscribed, true);
    assert.equal(state.locationSharing, true);
    assert.equal(f.relay.bridge.notificationAudience(), recipient);
    const id = randomUUID(), before = f.events.length;
    await f.relay.bridge.submit({id, text:'Synthetic question'}, 'device');
    assert.equal(f.events[before].data.utterance_id, id);
    assert.ok((await f.tool('get_pending_utterances')).utterances.some((u: {utterance_id: string}) => u.utterance_id === id));
    const fix = {latitude:10 + sequence / 1000, longitude:20, accuracy:5, measured_at:new Date(f.now()).toISOString()};
    f.relay.locations!.update({sharing_id, sequence, fix}, 'device');
    await setImmediate();
    assert.deepEqual(f.events.slice(before).map(e => [e.name, e.url]), [
      [f.voice.name, f.voice.delivery.url], [location.name, location.delivery.url],
    ]);
    assert.equal((await f.tool('get_location_context')).context.latitude, fix.latitude);
  };
  await assert.rejects(f.relay.inbox.submit(f.item()));
  assert.deepEqual((await f.tool('get_pending_notifications', previous.source)).notifications, []);
  await checkDelivery(1, 'off');
  await f.restart();
  assert.equal((await f.tool('get_status')).notificationReception, 'off');
  // The phone resumes its own lease. Neither event subscription is renewed.
  phoneHeartbeat();
  f.share(true, true);
  await checkDelivery(2, 'conversation');
  const fresh = await f.notify();
  assert.equal((await f.tool('get_pending_notifications', fresh.source)).notifications.length, 1);
  assert.equal(f.events.length, 6);
});

test('a speech-only receiver exiting on an app action stays unconfirmed after expiry and restart', async t => {
  const f = await fixture(t);
  const {input} = await f.notify();
  // This receiver only checks for speech. Seeing an action is not a decision.
  const {utterances} = await f.tool('get_pending_utterances');
  assert.deepEqual(utterances, []);
  assert.equal((await f.tool('get_status')).notificationConversation, 'unconfirmed');
  f.advance(5 * 60_000);
  await f.restart();
  assert.deepEqual((await f.tool('get_pending_utterances')).utterances, []);
  assert.equal((await f.tool('get_status')).notificationConversation, 'unconfirmed');
  const item = f.relay.inbox.deliveryStatus({ids:[input.id]}).notifications[0];
  assert.equal(item.status, 'accepted');
  assert.equal(item.dot_read_at, undefined);
  assert.equal(item.decided_at, undefined);
  assert.equal(item.announced_at, undefined);
  assert.equal(f.events.length, 1);
  assert.deepEqual(f.relay.bridge.history(), []);
});

test('the existing speech workflow answers only the real question while a notification awaits a decision', async t => {
  const f = await fixture(t);
  const {input} = await f.notify();
  const speech = async () => (await f.tool('get_pending_utterances')).utterances;
  assert.deepEqual(await speech(), []);
  assert.deepEqual(f.relay.bridge.history('device'), []);
  const id = randomUUID(), text = 'Which entrance?';
  await f.relay.bridge.submit({id, text}, 'device');
  const questions = await speech();
  assert.equal(questions.length, 1);
  assert.equal(questions[0].utterance_id, id);
  assert.equal(questions[0].text, text);
  const reply = await f.tool('reply_to_g2', {utterance_id:questions[0].utterance_id, text:'South.'});
  const granted = await f.tool('claim_owner_chat_delivery', {receipt:reply.receipt});
  assert.equal(granted.utterance_id, id);
  assert.equal(granted.text, 'South.');
  assert.deepEqual(await speech(), []);
  assert.deepEqual(f.relay.bridge.history('device').map(m => m.id), [id]);
  assert.equal(f.relay.inbox.deliveryStatus({ids:[input.id]}).notifications[0].dot_read_at, undefined);
  assert.equal((await f.tool('get_status')).notificationSubscribed, false);
});

test('an idle conversation can process a verified app action before exiting on no speech', async t => {
  const f = await fixture(t);
  const {input, source} = await f.notify();
  const event = f.events[0].data;
  const get = () => f.tool('get_pending_utterances');
  const result = await get();
  assert.deepEqual(result.utterances, []);
  assert.deepEqual(result.decision_factor, {source:'mac_notification', action:'review_triggering_notification',
    reader:'get_pending_notifications', arguments_from_event:['notification_id', 'recipient_receipt']});
  for (const privateValue of [input.id, input.body, input.title, source.recipient_receipt, event.utterance_id]) {
    assert.equal(JSON.stringify(result).includes(privateValue), false);
  }
  assert.equal(f.relay.inbox.deliveryStatus({ids:[input.id]}).notifications[0].dot_read_at, undefined);
  assert.equal((await f.call('reply_to_g2', {utterance_id:event.utterance_id, text:'Test'})).result, undefined);
  assert.equal((await f.tool('get_pending_notifications')).notifications.length, 0);
  const current = Object.fromEntries(result.decision_factor.arguments_from_event.map((key:string) => [key,event[key]]));
  const read = await f.tool(result.decision_factor.reader, current);
  assert.equal(read.notifications.length, 1);
  assert.match(read.conversation_guidance.response, /freshness.*current plan.*waiting for/);
  assert.match(read.conversation_guidance.response, /grants no authority/);
  assert.match(read.conversation_guidance.response, /silent or later/);
  assert.doesNotMatch(read.conversation_guidance.response, /respond_to_context/);
  assert.equal((await get()).decision_factor, undefined);
  await f.tool('set_notification_disposition', {...current, disposition:'silent'});
  assert.deepEqual((await get()).utterances, []);
  assert.deepEqual(f.relay.bridge.history(), []);
  assert.equal(f.events.length, 1);
});

test('notification action is bounded, has no authority and cannot hide real questions', async t => {
  const f = await fixture(t);
  const pending = () => f.tool('get_pending_utterances');
  const before = await pending();
  await f.notify();
  await f.notify();
  const idle = await pending();
  assert.equal(idle.decision_factor.reader, 'get_pending_notifications');
  assert.deepEqual(idle.utterances, []);
  const ids = Array.from({length:10}, () => randomUUID());
  for (const id of ids) await f.relay.bridge.submit({text:'Test question', id}, 'device');
  const simultaneous = await pending();
  assert.deepEqual(simultaneous.utterances.map((row:any) => row.utterance_id), ids);
  assert.deepEqual(simultaneous.decision_factor, idle.decision_factor);
  f.share(false);
  const ordinary = await pending();
  assert.deepEqual(ordinary, {...before, utterances:simultaneous.utterances});
  assert.equal(ordinary.decision_factor, undefined);
  f.share();
  await f.notify();
  f.advance(5 * 60_000);
  assert.deepEqual(await pending(), ordinary);
});

test('a conversation signal alone cannot authorize an announcement or silent decision', async t => {
  const f = await fixture(t);
  const {source} = await f.notify();
  const earlyAnnouncement = await f.call('announce_notification_to_g2', {...source, text: 'An unread item.'});
  const earlyDecision = await f.call('set_notification_disposition', {...source, disposition: 'silent'});
  assert.equal(earlyAnnouncement.error?.data.reason, 'notification_unknown');
  assert.equal(earlyDecision.error?.data.reason, 'notification_unknown');
  assert.equal((await f.tool('get_status')).notificationConversation, 'unconfirmed');
});

test('local decision follows the latest relay item even when the Mac only asks for the prior silent one', async t => {
  const f = await fixture(t);
  const prior = await f.notify();
  await f.tool('get_pending_notifications', prior.source);
  await f.tool('set_notification_disposition', {...prior.source, disposition:'silent'});
  const poll = () => f.relay.inbox.deliveryStatus({ids:[prior.input.id]});
  assert.equal(poll().notificationLatestDecision, 'silent');
  assert.ok(!('notificationLatestDecision' in await f.tool('get_status')));
  const fresh = await f.notify();
  assert.equal(poll().notificationLatestDecision, undefined);
  await f.tool('get_pending_notifications', fresh.source);
  await f.tool('set_notification_disposition', {...fresh.source, disposition:'later'});
  assert.equal(poll().notificationLatestDecision, 'later');
  const handoff = await f.tool('announce_notification_to_g2', {...fresh.source, text:'Fixture update'});
  assert.equal(poll().notificationConversation, 'unconfirmed');
  assert.equal(poll().notificationLatestDecision, undefined);
  await f.tool('claim_owner_chat_delivery', {receipt: handoff.receipt});
  assert.equal(poll().notificationConversation, 'confirmed');
  assert.equal(poll().notificationLatestDecision, 'handled');
  assert.deepEqual(poll().notifications.map(n => n.disposition), ['silent']);
  assert.ok(!JSON.stringify(poll()).includes(fresh.input.id));
  f.share(false);
  assert.equal(poll().notificationLatestDecision, undefined);
});

test('a read conversation notification authorizes one owner chat announcement across restarts', async t => {
  const f = await fixture(t);
  const {input, source} = await f.notify();
  const announcement = {...source, text: 'The fictional train is delayed.'};
  const read = await f.tool('get_pending_notifications', source);
  assert.equal(read.notifications[0].notification_id, input.id);
  const handoff = await f.tool('announce_notification_to_g2', announcement);
  assert.equal(handoff.destination, 'owner_chat');
  assert.equal(handoff.action, 'claim_owner_chat_delivery');
  assert.equal((await f.tool('get_status')).notificationConversation, 'unconfirmed');
  const local = () => f.relay.inbox.deliveryStatus({ids:[input.id]}).notifications[0];
  assert.equal(local().status, 'chat_handoff');
  assert.equal(local().chat_claimed, undefined);
  const claim = () => f.tool('claim_owner_chat_delivery', {receipt: handoff.receipt});
  const granted = await claim();
  assert.equal(granted.action, 'send_once_in_existing_owner_chat');
  assert.equal(granted.text, announcement.text);
  assert.equal(granted.native_delivery_confirmed, false);
  assert.equal(local().chat_claimed, true);
  assert.equal(local().client_response_at, undefined);
  assert.equal((await f.tool('get_status')).notificationConversation, 'confirmed');
  await f.restart();
  assert.equal((await claim()).action, 'do_not_resend');
  assert.equal((await f.tool('announce_notification_to_g2', announcement)).action, 'do_not_resend');
  assert.deepEqual(f.relay.inbox.history(), []);
  assert.equal(f.events.length, 1);
});

test('a conversation receipt only unlocks its own notification', async t => {
  const f = await fixture(t);
  const first = await f.notify(), next = await f.notify();
  assert.notEqual(first.source.recipient_receipt, next.source.recipient_receipt);
  assert.deepEqual((await f.tool('get_pending_notifications', {recipient_receipt: first.source.recipient_receipt})).notifications, []);
  const mixed = {...next.source, recipient_receipt: first.source.recipient_receipt};
  assert.deepEqual((await f.tool('get_pending_notifications', mixed)).notifications, []);
  const read = await f.tool('get_pending_notifications', first.source);
  assert.deepEqual(read.notifications.map((n: {notification_id: string}) => n.notification_id), [first.input.id]);
});

test('a later decision can be revisited only for this item in the same sharing interval', async t => {
  const f = await fixture(t);
  const {source} = await f.notify();
  const read = async (args: object) => (await f.tool('get_pending_notifications', args)).notifications;
  await read(source);
  await f.tool('set_notification_disposition', {...source, disposition:'later'});
  assert.deepEqual(await read(source), []);
  assert.deepEqual(await read({include_deferred:true, recipient_receipt:source.recipient_receipt}), []);
  const revisit = {...source, include_deferred:true};
  assert.deepEqual((await read(revisit)).map((n: {notification_id:string}) => n.notification_id), [source.notification_id]);
  f.share(false);
  f.share();
  assert.deepEqual(await read(revisit), []);
});

for (const change of ['sharing off', 'stale heartbeat', 'different conversation', 'new conversation at the same address']) {
  test(`conversation notification access ends on ${change}`, async t => {
    const f = await fixture(t);
    const {source} = await f.notify();
    const {bridge} = f.relay;
    if (change === 'sharing off') f.share(false);
    else if (change === 'stale heartbeat') f.advance(30_001, false);
    else {
      await bridge.unsubscribe(f.stop(f.voice));
      await bridge.subscribe(change === 'different conversation' ? f.subscription('utterance.created', 'replacement') : f.voice);
    }
    await f.restart();
    const signal = f.events.find(e => e.data.source === 'mac_notification')!;
    assert.equal((await f.tool('get_pending_notifications', {notification_id:signal.data.utterance_id})).app_control, undefined);
    assert.deepEqual((await f.tool('get_pending_notifications', source)).notifications, []);
    await assert.rejects(f.relay.inbox.submit(f.item()));
    assert.equal(f.events.length, 1);
    const off = change === 'sharing off' || change === 'stale heartbeat';
    assert.equal((await f.tool('get_status')).notificationReception, off ? 'off' : 'recipient_mismatch');
    assert.equal(f.relay.inbox.deliveryStatus({ids:[]}).notificationRecipientChanged, off ? undefined : true);
    assert.equal('notificationRecipientChanged' in await f.tool('get_status'), false);
  });
}

test('only the original app event can resolve a body-free signal when extra fields are unavailable', async t => {
  const f = await fixture(t);
  const {input, source} = await f.notify();
  const lookup = (id: string) => f.tool('get_pending_notifications', {notification_id: id});
  const signal = f.events[0].data.utterance_id;
  const instructions = (await f.tool('get_pending_utterances')).app_control_guidance;
  assert.match(instructions, /verified utterance.created event/);
  assert.match(instructions, /Without a match do nothing/);
  for (const id of [randomUUID(), input.id, source.recipient_receipt]) {
    const missing = await lookup(id);
    assert.deepEqual(missing.notifications, []);
    assert.equal(missing.app_control, undefined);
  }
  assert.equal((await f.tool('get_pending_notifications')).app_control, undefined);
  assert.doesNotMatch(JSON.stringify(await f.tool('get_pending_utterances')), new RegExp(signal + '|' + source.recipient_receipt));
  await f.restart();
  const result = await lookup(signal);
  assert.deepEqual(result.notifications, []);
  assert.doesNotMatch(JSON.stringify(result), /Fixture Mail|Private heading|Private content/);
  const {notification_id, recipient_receipt, source:kind} = result.app_control;
  assert.equal(kind, 'mac_notification');
  assert.deepEqual({notification_id, recipient_receipt}, source);
  assert.equal(f.relay.inbox.deliveryStatus({ids:[input.id]}).notifications[0].dot_read_at, undefined);
  assert.equal((await f.tool('get_pending_notifications', source)).notifications.length, 1);
  await f.tool('set_notification_disposition', {...source, disposition:'silent'});
  assert.equal((await lookup(signal)).app_control, undefined);
});

test('a different conversation needs a fresh sharing choice and cannot read earlier items', async t => {
  const f = await fixture(t);
  const {source} = await f.notify();
  const previous = f.item(), replacement = f.subscription('utterance.created', 'replacement');
  await f.relay.bridge.unsubscribe(f.stop(f.voice));
  await f.relay.bridge.subscribe(replacement);
  await f.restart();
  await assert.rejects(f.relay.inbox.submit(previous));
  f.share(false);
  assert.equal((await f.tool('get_status')).notificationReception, 'off');
  f.share(true, true);
  await f.restart();
  await assert.rejects(f.relay.inbox.submit(previous));
  assert.deepEqual((await f.tool('get_pending_notifications', source)).notifications, []);
  await f.notify(replacement);
  assert.equal(f.events.length, 2);
});

for (const expired of [false, true]) {
  test(`unchanged speech-only receiver stays visibly unverified with an ${expired ? 'expired' : 'active'} old registration`, async t => {
    const f = await fixture(t, 'registered');
    const before = f.item();
    await f.relay.inbox.submit(before);
    const legacy = {notification_id:before.id, recipient_receipt:f.events[0].data.recipient_receipt};
    assert.equal((await f.tool('get_pending_notifications', legacy)).notifications.length, 1);
    await f.tool('set_notification_disposition', {...legacy, disposition:'silent'});
    if (expired) f.expireLegacy();
    const local = () => f.relay.inbox.deliveryStatus({ids:[]});
    for (let i=0; i<2; i++) {
      f.share(false);
      await f.restart();
      assert.equal(local().notificationUpgradeUnconfirmed, undefined);
      f.share();
      assert.equal(local().notificationConversation, 'available');
      assert.equal(local().notificationUpgradeUnconfirmed, true);
      assert.ok(!('notificationUpgradeUnconfirmed' in await f.tool('get_status')));
      const {input} = await f.notify();
      // Reproduce the unchanged exit on no speech. No notification tool is
      // called on its behalf, even though a dedicated receiver worked before.
      const {utterances} = await f.tool('get_pending_utterances');
      assert.ok(utterances.every((u:any) => !u.utterance_id));
      const poll = f.relay.inbox.deliveryStatus({ids:[input.id]});
      assert.equal(poll.notifications[0].status, 'accepted');
      assert.equal(poll.notifications[0].dot_read_at, undefined);
      assert.equal(poll.notificationLatestDecision, undefined);
      assert.equal(poll.notificationUpgradeUnconfirmed, true);
      assert.equal(poll.notificationConversation, 'unconfirmed');
    }
    assert.deepEqual(f.events.map(e => e.name), ['notification.created', 'utterance.created', 'utterance.created']);
  });
}

test('a conversation decision clears the upgrade warning without confirming a later item', async t => {
  const f = await fixture(t, 'registered');
  await f.restart();
  const local = () => f.relay.inbox.deliveryStatus({ids:[]});
  const {source} = await f.notify();
  await f.tool('get_pending_notifications', source);
  assert.equal(local().notificationUpgradeUnconfirmed, true);
  const handoff = await f.tool('announce_notification_to_g2', {...source, text:'Example'});
  assert.equal(local().notificationUpgradeUnconfirmed, true);
  await f.tool('claim_owner_chat_delivery', {receipt:handoff.receipt});
  assert.equal(local().notificationUpgradeUnconfirmed, undefined);
  assert.equal(local().notificationLatestDecision, 'handled');
  f.share(false);
  f.advance(1001);
  await f.restart();
  assert.equal(local().notificationConversation, 'available');
  assert.equal(local().notificationUpgradeUnconfirmed, undefined);
  await f.notify();
  assert.equal(local().notificationConversation, 'unconfirmed');
  assert.equal(local().notificationLatestDecision, undefined);
  assert.equal(local().notificationUpgradeUnconfirmed, undefined);
});

for (const expired of [false, true]) {
  test(`a legacy receiver migrates ${expired ? 'after' : 'before'} expiry without replay or a second route`, async t => {
    const f = await fixture(t, 'registered');
    const previous = f.item();
    await f.relay.inbox.submit(previous);
    assert.equal(f.events[0].name, 'notification.created');
    if (expired) f.expireLegacy();
    await f.restart();
    assert.equal((await f.tool('get_status')).notificationReception, 'conversation');
    const oldSource = {notification_id:previous.id, recipient_receipt:f.events[0].data.recipient_receipt};
    assert.deepEqual((await f.tool('get_pending_notifications', oldSource)).notifications, []);
    await f.relay.inbox.submit(previous);
    const {input, source} = await f.notify();
    assert.equal((await f.tool('get_pending_notifications', source)).notifications[0].notification_id, input.id);
    await f.tool('set_notification_disposition', {...source, disposition:'silent'});
    f.advance(1001);
    assert.equal((await f.request('events/subscribe', f.direct)).error.data.reason, 'event_unavailable');
    await f.restart();
    await f.relay.inbox.submit(input);
    await f.notify();
    assert.deepEqual(f.events.map(e => e.name), ['notification.created', 'utterance.created', 'utterance.created']);
  });
}

for (const renewLegacy of [false, true]) {
  test(`the same conversation migrates after 20 renewals ${renewLegacy ? 'with' : 'without'} legacy notification renewals`, async t => {
    const f = await fixture(t, 'registered');
    f.earlierActivity(renewLegacy);
    if (renewLegacy) await f.relay.inbox.subscribe(f.direct);
    else f.expireLegacy();
    // Roll the original grant out of the 16-entry history before the first upgrade.
    for (let i = 0; i < 20; i++) {
      f.advance(12 * 3600_000);
      await f.relay.bridge.subscribe(f.voice);
      if (renewLegacy) await f.relay.inbox.subscribe(f.direct);
    }
    await f.restart();
    const {input, source} = await f.notify();
    assert.equal(f.events.length, 1);
    assert.equal((await f.tool('get_pending_notifications', source)).notifications[0].notification_id, input.id);
    await f.tool('set_notification_disposition', {...source, disposition:'silent'});
    assert.equal((await f.tool('get_status')).notificationConversation, 'confirmed');
  });
}

test('a legacy unsubscribe stops notification signals until a new sharing choice', async t => {
  const f = await fixture(t, 'registered');
  await f.restart();
  const {source} = await f.notify();
  assert.deepEqual((await f.request('events/unsubscribe', f.stop(f.direct))).result, {});
  assert.equal((await f.request('events/subscribe', f.direct)).error.data.reason, 'event_unavailable');
  await f.restart();
  assert.equal((await f.tool('get_status')).notificationReception, 'stopped');
  await assert.rejects(f.relay.inbox.submit(f.item()));
  assert.equal(f.events.length, 1);
  f.share(false);
  f.share(true, true);
  await f.restart();
  assert.deepEqual((await f.tool('get_pending_notifications', source)).notifications, []);
  await f.notify();
});

test('paused sharing or an expired conversation never falls back to the live legacy destination', async t => {
  const f = await fixture(t, 'registered');
  await f.restart();
  await f.relay.bridge.subscribe({...f.voice, ttlMs: 500});
  const {source} = await f.notify();
  f.share(false);
  await assert.rejects(f.relay.inbox.submit(f.item()));
  f.advance(501);
  assert.equal((await f.tool('get_status')).subscribed, false);
  assert.equal((await f.tool('get_status')).notificationReception, 'unavailable');
  await assert.rejects(f.relay.inbox.submit(f.item()));
  assert.equal(f.events.length, 1);
  await f.relay.bridge.subscribe(f.voice);
  assert.deepEqual((await f.tool('get_pending_notifications', source)).notifications, []);
  await f.notify();
});

test('the same conversation handles new items through 31 days of renewals and restart', async t => {
  const f = await fixture(t);
  for (let day = 0; day < 31; day++) {
    for (let half = 0; half < 2; half++) {
      f.advance(12 * 3600_000);
      await f.relay.bridge.subscribe(f.voice);
    }
    await f.restart();
    const {source} = await f.notify();
    await f.tool('get_pending_notifications', source);
    await f.tool('set_notification_disposition', {...source, disposition:'silent'});
    assert.equal((await f.tool('get_status')).notificationConversation, 'confirmed');
  }
  assert.equal(f.events.length, 31);
});

test('without evidence of the old request, migration stops but a fresh opt-in works', async t => {
  const f = await fixture(t, 'missing proof');
  await f.restart();
  await assert.rejects(f.relay.inbox.submit(f.item()));
  assert.deepEqual(f.events, []);
  assert.equal((await f.tool('get_status')).notificationReception, 'recipient_mismatch');
  assert.equal(f.relay.inbox.deliveryStatus({ids:[]}).notificationRecipientChanged, undefined);
  f.share(false);
  f.share(true, true);
  await f.restart();
  await f.notify();
});

test('an unbound old registration seen before the native heartbeat cannot trap a new opt-in', async t => {
  const f = await fixture(t, 'missing proof');
  await f.upgradeWithoutChoice();
  f.share();
  assert.equal((await f.tool('get_status')).notificationReception, 'recipient_mismatch');
  await assert.rejects(f.relay.inbox.submit(f.item()));
  f.share(false);
  f.share(true, true);
  await f.notify();
  await f.restart();
  await f.notify();
});

test('a diagnostic marker cannot enable sharing or reach a stopped conversation', async t => {
  const f = await fixture(t);
  f.share(false);
  const item = {...f.item(), source_verification:'synthetic-test-marker', source_app:'Dot Notification Lab', title:'DOT-LAB-12345678'};
  await assert.rejects(f.relay.inbox.submit(item));
  assert.equal(f.events.length, 0);
});

test('a late legacy unsubscribe cannot stop a new opt-in that survived restart', async t => {
  const f = await fixture(t, 'registered');
  await f.restart();
  f.share(false);
  f.share(true, true);
  await f.restart();
  await f.notify();
  assert.deepEqual((await f.request('events/unsubscribe', f.stop(f.direct))).result, {});
  await f.notify();
});

test('a replacement at the same URL after expiry cannot adopt the old sharing request', async t => {
  const f = await fixture(t, 'registered');
  f.expireLegacy();
  await f.relay.bridge.unsubscribe(f.stop(f.voice));
  await f.relay.bridge.subscribe(f.voice);
  await f.restart();
  await assert.rejects(f.relay.inbox.submit(f.item()));
  assert.equal((await f.tool('get_status')).notificationConversation, undefined);
  assert.equal((await f.tool('get_status')).notificationReception, 'recipient_mismatch');
});

test('after history rotation a re-created URL cannot inherit sharing even without a prior message', async t => {
  const f = await fixture(t, 'registered');
  f.expireLegacy();
  await f.relay.bridge.unsubscribe(f.stop(f.voice));
  await f.relay.bridge.subscribe(f.voice);
  await f.relay.bridge.submit({text:'Later activity', id:randomUUID()}, 'device');
  for (let i = 0; i < 20; i++) {
    f.advance(12 * 3600_000);
    await f.relay.bridge.subscribe(f.voice);
  }
  await f.restart();
  assert.equal((await f.tool('get_status')).notificationReception, 'recipient_mismatch');
  await assert.rejects(f.relay.inbox.submit(f.item()));
  assert.equal(f.events.filter(e => e.data.source === 'mac_notification').length, 0);
});

test('a retained conversation record vetoes a different generation after lease history rolls over', async t => {
  const f = await fixture(t, 'registered');
  await f.relay.bridge.submit({text:'Synthetic input', id:randomUUID()}, 'device');
  f.expireLegacy();
  await f.relay.bridge.unsubscribe(f.stop(f.voice));
  await f.relay.bridge.subscribe(f.voice);
  for (let i = 0; i < 20; i++) {
    f.advance(12 * 3600_000);
    await f.relay.bridge.subscribe(f.voice);
  }
  await f.restart();
  assert.equal((await f.tool('get_status')).notificationReception, 'recipient_mismatch');
  await assert.rejects(f.relay.inbox.submit(f.item()));
  assert.equal(f.events.filter(e => e.data.source === 'mac_notification').length, 0);
});
