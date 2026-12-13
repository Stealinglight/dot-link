import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Bridge } from '../server/bridge.ts';
import { toolFixture } from './tool-response-fixture.ts';
import { rpc } from '../server/http.ts';
import { MAX_CALLBACK_VERIFICATIONS, WebhookSender } from '../server/webhook.ts';

const secret = 'whsec_' + randomBytes(32).toString('base64');
const voice = (url = 'https://callback.example.test/events') => ({ name: 'utterance.created', arguments: { session_id: 'personal-g2' },
  delivery: { mode: 'webhook', url, secret }, cursor: null });

/** A callback whose verification answers only when the test releases it. */
function harness(t: { after: (fn: () => void) => void }, now = Date.now) {
  const dir = mkdtempSync(join(tmpdir(), 'g2-subscription-verify-'));
  const held: (() => void)[] = [];
  let hold = false, verifications = 0;
  const events: any[] = [];
  const sender = new WebhookSender(async (_url, body) => {
    const payload = JSON.parse(body);
    if (payload.type !== 'verification') { events.push(payload); return { status: 202, body: '{}' }; }
    verifications++;
    const answer = { status: 200, body: JSON.stringify({ challenge: payload.challenge }) };
    if (!hold) return answer;
    return new Promise(resolve => held.push(() => resolve(answer)));
  });
  const hosts = ['callback.example.test'];
  const bridge = new Bridge(join(dir, 'voice.json'), sender, hosts, undefined, { now });
  t.after(() => { for (const release of held.splice(0)) release(); bridge.close(); rmSync(dir, { recursive: true, force: true }); });
  return { bridge, events, held, hold: (value: boolean) => { hold = value; }, verifications: () => verifications,
    releaseAll: () => { for (const release of held.splice(0)) release(); } };
}
const settle = () => new Promise(resolve => setImmediate(resolve));

test('a slow callback verification does not delay utterances, replies or messages', async t => {
  const s = harness(t);
  await s.bridge.subscribe(voice());
  s.hold(true);
  const renewal = s.bridge.subscribe(voice());
  await settle();
  assert.equal(s.held.length, 1, 'renewal verification is in flight');
  const id = randomUUID();
  assert.equal((await s.bridge.submit({ id, text: 'hello' })).status, 'accepted');
  assert.deepEqual(await s.bridge.reply({ utterance_id: id, text: 'reply' }), { utterance_id: id, delivered_to_bridge: true });
  assert.equal((await s.bridge.sendMessage({ message_id: randomUUID(), text: 'proactive' })).stored_for_g2, true);
  s.releaseAll();
  assert.match((await renewal).id, /^sub_/);
});

test('notification decisions continue on the verified conversation during renewal', async t => {
  const f = await toolFixture(t);
  let release!: () => void;
  const verification = new Promise<void>(resolve => { release = resolve; });
  const verify = f.sender.verify.bind(f.sender);
  const attempts = t.mock.method(f.sender, 'verify', async (input: Parameters<typeof verify>[0]) => {
    await verification;
    return verify(input);
  });
  const renewal = f.bridge.subscribe({ ...f.subscription, name: 'utterance.created' });
  try {
    await settle();
    assert.equal(attempts.mock.callCount(), 1);
    const retired = await rpc(f.bridge, {jsonrpc: '2.0', id: 1, method: 'events/subscribe',
      params: {...f.subscription, name: 'notification.created'}}, f.inbox) as any;
    assert.equal(retired.error.data.reason, 'event_unavailable');
    assert.equal(attempts.mock.callCount(), 1, 'a dedicated notification registration must never start verification');
    const source = await f.notification();
    assert.equal((await f.inbox.announce({...source, text: 'announced'})).stored_for_g2, true);
  } finally {
    release();
    await renewal;
  }
});

test('identical concurrent renewals share one verification', async t => {
  const s = harness(t);
  s.hold(true);
  const renewals = [s.bridge.subscribe(voice()), s.bridge.subscribe(voice()), s.bridge.subscribe(voice())];
  await settle();
  assert.equal(s.verifications(), 1);
  s.releaseAll();
  const results = await Promise.all(renewals);
  assert.equal(new Set(results.map(result => result.id)).size, 1);
  assert.equal(s.bridge.status().subscribed, true);
});

test('verifications beyond the process limit are rejected before any network work', async t => {
  const s = harness(t), other = harness(t);
  s.hold(true);
  other.hold(true);
  const running = Array.from({ length: MAX_CALLBACK_VERIFICATIONS }, (_, i) =>
    (i % 2 ? other : s).bridge.subscribe(voice(`https://callback.example.test/${i}`)).catch(error => error));
  await settle();
  assert.equal(s.verifications() + other.verifications(), MAX_CALLBACK_VERIFICATIONS);
  const response = await rpc(s.bridge, { jsonrpc: '2.0', id: 1, method: 'events/subscribe', params: voice('https://callback.example.test/extra') }) as any;
  assert.equal(response.error.data.reason, 'verification_busy');
  assert.equal(s.verifications() + other.verifications(), MAX_CALLBACK_VERIFICATIONS, 'the rejected request sent nothing');
  s.releaseAll(); other.releaseAll(); await Promise.all(running);
  s.hold(false);
  assert.match((await s.bridge.subscribe(voice('https://callback.example.test/0'))).id, /^sub_/, 'capacity returns after completion');
});

test('an unsubscribe during verification is not undone by the late verification result', async t => {
  const s = harness(t);
  const request = voice();
  for (const phase of ['first', 'renewal']) {
    if (phase === 'renewal') { s.hold(false); await s.bridge.subscribe(request); }
    s.hold(true);
    const pending = s.bridge.subscribe(request);
    await settle();
    await s.bridge.unsubscribe({ name: request.name, arguments: request.arguments, delivery: { mode: 'webhook', url: request.delivery.url } });
    s.releaseAll();
    await assert.rejects(pending, (error: any) => error.reason === 'subscription_changed', phase);
    assert.equal(s.bridge.status().subscribed, false, 'conversation stays unsubscribed');
  }
});

test('an utterance sent during the first subscription still waits for it, as before', async t => {
  const s = harness(t);
  s.hold(true);
  const subscribing = s.bridge.subscribe(voice());
  await settle();
  const submitted = s.bridge.submit({ id: randomUUID(), text: 'first words' });
  await settle();
  s.releaseAll(); await subscribing;
  assert.equal((await submitted).status, 'accepted');
  assert.equal(s.events.length, 1);
});

test('removing an expired or different callback never cancels an unrelated pending subscription', async t => {
  let now = Date.now();
  const s = harness(t, () => now);
  const a = voice('https://callback.example.test/a'), b = voice('https://callback.example.test/b');
  await s.bridge.subscribe({ ...a, ttlMs: 1000 });
  now += 2000; // A is stored but expired, so B passes the conflict check.
  s.hold(true);
  const pendingB = s.bridge.subscribe(b);
  await settle();
  await s.bridge.unsubscribe({ name: a.name, arguments: a.arguments, delivery: { mode: 'webhook', url: a.delivery.url } });
  s.releaseAll();
  assert.match((await pendingB).id, /^sub_/);
  assert.equal(s.bridge.status().subscribed, true, 'B stays active');
});
