import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {rpc} from '../server/http.ts';
import {SharingActivation} from '../server/sharing-activation.ts';
import {notificationFixture as fixture} from './notification-fixture.ts';

test('sharing before the conversation connects needs no activation event or registration', async t => {
  const f = await fixture(t, 'disconnected');
  assert.equal(f.relay.inbox.status().notificationReception, 'unavailable');
  await assert.rejects(f.relay.inbox.submit(f.item()), /connection unavailable/);
  assert.equal(f.relay.inbox.status().notificationCount, 0);
  await f.relay.bridge.subscribe(f.voice);
  assert.equal(f.relay.inbox.status().notificationReception, 'conversation');
  assert.deepEqual(f.events, []);
  assert.deepEqual((await f.tool('get_pending_utterances')).utterances, []);
  const {source} = await f.notify();
  await f.tool('get_pending_notifications', source);
  await f.tool('set_notification_disposition', {...source, disposition:'silent'});
  await f.restart();
  assert.equal(f.events.length, 1);
  assert.equal(existsSync(join(f.root, 'notification-sharing-activation.json')), false);
  for (const key of ['subscription', 'leaseHistory']) assert.equal(Object.hasOwn(f.snapshot(), key), false);
});

for (const previous of [false, true]) {
  test(`a dedicated notification ${previous ? 'renewal' : 'registration'} cannot initiate a callback or alter the saved choice`, async t => {
    const f = await fixture(t, previous ? 'registered' : undefined);
    await f.restart();
    const before = f.snapshot();
    const attempts = f.attempts.length;
    const other = f.subscription('notification.created', 'other');
    for (const receiver of [f.direct, other]) {
      const response = await f.request('events/subscribe', receiver);
      assert.equal(response.error.data.reason, 'event_unavailable');
    }
    assert.deepEqual((await f.request('events/unsubscribe', f.stop(other))).result, {});
    assert.deepEqual(f.snapshot(), before);
    assert.equal(f.attempts.length, attempts);
    f.advance(12 * 3_600_000);
    await f.restart();
    const {source} = await f.notify();
    assert.equal((await f.tool('get_pending_notifications', source)).notifications.length, 1);
    assert.equal(f.events.length, 1);
    assert.ok(f.attempts.every(url => url === f.voice.delivery.url));
    assert.deepEqual(f.snapshot().subscription, before.subscription);
    assert.deepEqual(f.snapshot().leaseHistory, before.leaseHistory);
    const info = f.relay.inbox.deliveryStatus({ids:[]});
    assert.equal('notificationLease' in info, false);
    assert.equal(info.notificationSubscribed, false);
    assert.equal(info.notificationReception, 'conversation');
  });
}

for (const mode of ['stop', 'expired', 'corrupt', 'removed', 'future', 'oversized']) {
  test(`sharing control (${mode}) denies capture, reads and decisions before and after restart`, async t => {
    const f = await fixture(t);
    const {source} = await f.notify();
    assert.equal(f.relay.inbox.pending(source).notifications.length, 1);
    const path = join(f.root, 'notification-sharing.json');
    if (mode === 'stop') f.share(false);
    if (mode === 'expired') f.advance(30_001, false);
    if (mode === 'corrupt') writeFileSync(path, 'invalid');
    if (mode === 'removed') rmSync(path);
    if (mode === 'future') f.advance(-5_001, false);
    if (mode === 'oversized') writeFileSync(path, readFileSync(path, 'utf8') + ' '.repeat(1024));
    for (const restart of [false, true]) {
      if (restart) await f.restart();
      const {inbox} = f.relay;
      assert.equal(inbox.status().notificationReception, 'off');
      await assert.rejects(inbox.submit(f.item()), /sharing is stopped/);
      assert.deepEqual(inbox.pending(source).notifications, []);
      assert.equal(inbox.conversationAction(), undefined);
      await assert.rejects(inbox.decide({...source, disposition:'silent'}), {reason:'notification_unknown'});
      await assert.rejects(inbox.announce({...source, text:'No delivery'}), {reason:'notification_unknown'});
      assert.equal(inbox.status().notificationCount, 1);
    }
    assert.equal(f.events.length, 1);
  });
}

test('a delayed stop for an old registration revokes its unclaimed chat announcement', async t => {
  const f = await fixture(t, 'registered');
  f.expireLegacy();
  await f.restart();
  const {source} = await f.notify();
  await f.tool('get_pending_notifications', source);
  const handoff = await f.tool('announce_notification_to_g2', {...source, text:'Pending update'});
  assert.equal(handoff.action, 'claim_owner_chat_delivery');
  assert.deepEqual((await f.request('events/unsubscribe', f.stop(f.direct))).result, {});
  assert.equal(f.relay.inbox.status().notificationReception, 'stopped');
  const claim = await f.call('claim_owner_chat_delivery', {receipt:handoff.receipt});
  assert.equal(claim.error.data.reason, 'delivery_access_changed');
  assert.deepEqual(f.relay.inbox.history('device'), []);
  assert.deepEqual(f.relay.bridge.history('device'), []);
  assert.equal(f.events.length, 1);
});

test('a persisted stop with no old callback stays in effect until the owner explicitly opts in', async t => {
  const f = await fixture(t, 'registered');
  const {subscription} = f.snapshot();
  writeFileSync(f.path, JSON.stringify({version:1, sharingManaged:true, notifications:[],
    activationStoppedFor:subscription.sharingChoice}));
  await f.restart();
  assert.equal(f.relay.inbox.status().notificationReception, 'stopped');
  await assert.rejects(f.relay.inbox.submit(f.item()));
  assert.deepEqual(f.events, []);
  f.share(false);
  f.share(true, true);
  await f.notify();
  assert.equal(f.snapshot().subscription, undefined);
});

test('a stop from the previous receiver while paused survives heartbeat and restart until a fresh choice', async t => {
  const f = await fixture(t, 'registered');
  await f.restart();
  f.share(false);
  assert.deepEqual((await f.request('events/unsubscribe', f.stop(f.direct))).result, {});
  const choice = f.snapshot().connection.choice;
  assert.equal(f.snapshot().activationStoppedFor, choice);
  f.share();
  f.advance(10_000);
  await f.restart();
  assert.equal(f.relay.inbox.status().notificationReception, 'stopped');
  await assert.rejects(f.relay.inbox.submit(f.item()));
  assert.deepEqual(f.events, []);
  f.share(false);
  f.share(true, true);
  await f.notify();
  assert.notEqual(f.snapshot().connection.choice, choice);
});

test('a failed binding write cannot report a fresh choice as ready or send an uncommitted item', async t => {
  const f = await fixture(t);
  assert.equal(f.relay.inbox.status().notificationReception, 'conversation');
  const before = f.snapshot();
  f.share(false);
  f.share(true, true);
  const obstacle = f.path + '.tmp';
  mkdirSync(obstacle);
  assert.equal(f.relay.inbox.status().notificationReception, 'unavailable');
  await assert.rejects(f.relay.inbox.submit(f.item()), /connection unavailable/);
  assert.deepEqual(f.events, []);
  assert.deepEqual(f.snapshot(), before);
  rmSync(obstacle, {recursive:true});
  await f.notify();
  assert.notEqual(f.snapshot().connection.choice, before.connection.choice);
});

test('legacy Lab probes stay local while sharing is off even with a retained registration', async t => {
  const f = await fixture(t, 'registered');
  f.share(false);
  await f.restart();
  const {sharing_id, ...input} = f.item();
  const probe = {...input, source_app:'Dot Notification Lab', title:'DOT-LAB-1234ABCD',
    source_verification:'synthetic-test-marker', body:'通知の読み取りテスト 1。選択・検知後にDotへ自動送信します。'};
  const {body:_body, ...marker} = probe;
  const {inbox} = f.relay;
  const result = {notification_id:probe.id, status:'local_probe'};
  assert.deepEqual(await inbox.submit({...marker, local_probe:true}), result);
  for (const body of [probe.body, '通知の読み取りテスト 2。外部への送信はありません。']) {
    assert.deepEqual(await inbox.submit({...probe, body}), result);
  }
  for (const invalid of [{sharing_id}, {body:'Private text'}, {source_verification:'accessibility'}, {source_app:'Mail'}]) {
    await assert.rejects(inbox.submit({...probe, ...invalid}), /sharing is stopped/);
  }
  assert.deepEqual(f.events, []);
  assert.deepEqual(inbox.pending().notifications, []);
  assert.equal(inbox.status().notificationCount, 0);
});

test('a notification factor takes no input slot alongside a location control and pending conversation', async t => {
  const f = await fixture(t, 'with location');
  const {bridge, inbox, locations} = f.relay;
  assert.ok(locations);
  const activation = new SharingActivation(join(f.root, 'location-activation.json'), bridge, locations, f.now);
  t.after(() => activation.close());
  locations.control({sharing_id:randomUUID(), enabled:true}, 'device');
  await activation.sync();
  await f.notify();
  for (let i = 0; i < 10; i++) await bridge.submit({id:randomUUID(), text:'Question ' + i}, 'device');
  const request = {jsonrpc:'2.0', id:1, method:'tools/call', params:{name:'get_pending_utterances'}};
  const result:any = await rpc(bridge, request, inbox, locations, undefined, undefined, activation);
  const {utterances, decision_factor} = result.result.structuredContent;
  assert.equal(decision_factor.reader, 'get_pending_notifications');
  assert.equal(utterances.length, 10);
  assert.equal(utterances[0].event, 'location.updated');
  assert.deepEqual(utterances.slice(1).map((row:any) => row.text), Array.from({length:9}, (_, i) => 'Question ' + i));
  assert.equal(bridge.history('device')[9].readAt, undefined);
  f.share(false);
  assert.equal(inbox.conversationAction(), undefined);
  assert.equal(activation.pending().length, 1);
});

for (const fresh of [false, true]) {
  test(`a capture cannot cross a ${fresh ? 'fresh sharing choice' : 'pause'} and retries remain idempotent`, async t => {
    const f = await fixture(t);
    const stale = f.item(), {input} = await f.notify();
    const choice = f.snapshot().connection.choice;
    f.share(false);
    f.share(true, fresh);
    await assert.rejects(f.relay.inbox.submit(stale), /sharing is stopped/);
    const {sharing_id:_id, ...missing} = f.item();
    await assert.rejects(f.relay.inbox.submit(missing), /sharing is stopped/);
    await f.relay.inbox.submit(input);
    assert.equal(f.events.length, 1);
    await f.notify();
    const stored = f.snapshot();
    assert.equal(stored.connection.choice !== choice, fresh);
    assert.ok(stored.notifications.every((item:object) => !Object.hasOwn(item, 'sharing_id')));
  });
}
