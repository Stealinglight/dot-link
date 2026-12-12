import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {request} from 'node:http';
import {once} from 'node:events';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Bridge} from '../server/bridge.ts';
import {LatencyLog, type TimingRow} from '../server/latency.ts';
import {DeliveryRouting} from '../server/delivery-routing.ts';
import {RoutingDiagnostics} from '../server/routing-diagnostics.ts';
import {G2DeliveryAvailability} from '../server/g2-availability.ts';
import {bridgeServer, rpc as relayRpc} from '../server/http.ts';
import {deviceServer} from '../server/device.ts';
import {NotificationInbox} from '../server/notifications.ts';
import {CallbackNotSentError, WebhookSender} from '../server/webhook.ts';
import {GlassesAvailability, type DeliveryAvailability} from '../src/g2-availability.ts';
import {CHAT_HANDOFF_MEDIA_TYPE, TERMINAL_SEND_FAILURE_MEDIA_TYPE} from '../src/relay-connection.ts';
import {message} from '../src/i18n.ts';

const owner = 'a'.repeat(64), otherOwner = 'b'.repeat(64), runtime = 'c'.repeat(64);
const deviceHeaders = {'X-G2-Location-Owner': owner, 'X-G2-Paired-Runtime': runtime, 'X-G2-Companion-Version': '0.4.7 Beta'};
const scope = {session_id: 'personal-g2'};

async function fixture(t: TestContext, allowedOwner = owner, holdMs = 1500, brokenDiagnosticStorage = false) {
  const directory = mkdtempSync(join(tmpdir(), 'dot-delivery-'));
  const path = join(directory, 'chat-handoffs.json');
  let now = Date.now(), currentRuntime = runtime;
  const tokens = {mcp: 'm'.repeat(43), device: 'd'.repeat(43), notification: 'n'.repeat(43)};
  const hosts = ['callback.example.test'];
  const events: {name: string; data: {notification_id?: string; recipient_receipt?: string}}[] = [];
  const sender = new WebhookSender(async (_url, body) => {
    const event = JSON.parse(body);
    if (event.type === 'verification') return {status: 200, body: JSON.stringify({challenge: event.challenge})};
    events.push(event);
    return {status: 202, body: '{}'};
  });
  const mac = new G2DeliveryAvailability((subject, id) => subject === allowedOwner && id === currentRuntime, () => performance.now(), 1200, holdMs, 50);
  const diagnostics = new RoutingDiagnostics(join(directory, brokenDiagnosticStorage ? 'missing/decisions' : 'decisions'), '0.5.11 Beta (133)');
  const routing = new DeliveryRouting(path, mac, subject => subject === allowedOwner, diagnostics);
  const timing = new LatencyLog(join(directory, 'timing.jsonl'));
  const bridge = new Bridge(join(directory, 'bridge.json'), sender, hosts, timing, {now: () => now, routing});
  const notifications = new NotificationInbox(join(directory, 'notifications.json'), sender, hosts, () => now, routing);
  const server = bridgeServer(bridge, tokens, notifications, undefined, undefined, undefined, undefined, undefined, undefined, mac);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address === 'object');
  const base = 'http://127.0.0.1:' + address.port;
  t.after(async () => {
    mac.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(directory, {recursive: true, force: true});
  });
  async function http(path: string, key: keyof typeof tokens, body?: unknown, headers: Record<string,string> = {}, signal?: AbortSignal) {
    const response = await fetch(base + path, {method: body === undefined ? 'GET' : 'POST',
      headers: {Authorization: 'Bearer ' + tokens[key], 'Content-Type': 'application/json', ...headers}, signal,
      ...(body === undefined ? {} : {body: JSON.stringify(body)})});
    return {status: response.status, data: await response.json()};
  }
  async function rpc(method: string, params: object = {}) {
    return (await http('/mcp', 'mcp', {jsonrpc: '2.0', id: 1, method, params})).data;
  }
  const tool = (name: string, args: object = {}) => rpc('tools/call', {name, arguments: args});
  async function result(name: string, args: object = {}) {
    const response = await tool(name, args);
    assert.equal(response.error, undefined, JSON.stringify(response.error));
    return response.result.structuredContent;
  }
  const delivery = (name: string) => ({mode: 'webhook', url: 'https://callback.example.test/' + name,
    secret: 'whsec_' + randomBytes(32).toString('base64')});
  const subscribe = async (name: string, callback = name) => {
    const response = await rpc('events/subscribe', {name, arguments: scope, delivery: delivery(callback)});
    assert.ok(response.result, JSON.stringify(response.error));
  };
  await subscribe('utterance.created');
  await subscribe('notification.created');
  const fetchUpdates = (headers: Record<string,string> = deviceHeaders, signal?: AbortSignal) => http('/api/updates', 'device', undefined, headers, signal);
  async function nextChallenge(headers = deviceHeaders) {
    const signal = AbortSignal.timeout(6000);
    let snapshot = (await fetchUpdates(headers, signal)).data;
    while (!snapshot.availabilityChallenge) {
      snapshot = (await fetchUpdates({...headers, 'X-G2-Revision': snapshot.revision}, signal)).data;
    }
    return snapshot.availabilityChallenge as {id: string};
  }
  const history = async (subject = owner) => (await http('/api/messages', 'device', undefined, {'X-G2-Location-Owner': subject})).data;
  async function decide(send: () => Promise<any>, state: DeliveryAvailability, beforeReply?: () => Promise<void>) {
    await fetchUpdates();
    let notify!: () => void;
    const ready = new Promise<void>(resolve => {notify = resolve;});
    const unsubscribe = mac.changes.subscribe(notify);
    const decision = send();
    try {
      await Promise.race([ready, decision.then(() => {throw Error('Decision finished before checking the G2');})]);
      const challenge = (await fetchUpdates()).data.availabilityChallenge;
      assert.ok(challenge);
      if (beforeReply) await beforeReply();
      assert.equal((await http('/api/g2-availability', 'device', {id: challenge.id, state}, deviceHeaders)).status, 200);
      return await decision;
    } finally { unsubscribe(); }
  }
  async function question(text = 'Which entrance for the fictional train?') {
    const id = randomUUID();
    assert.equal((await http('/api/utterances', 'device', {id, text}, deviceHeaders)).status, 200);
    return {id, text};
  }
  async function notification() {
    const id = randomUUID();
    const n = {id, source_app: 'Fixture Schedule', title: 'Fixture departure', body: 'Use the south entrance.',
      observed_at: new Date(now).toISOString(), source_verification: 'accessibility'};
    assert.equal((await http('/api/notifications', 'notification', n)).status, 200);
    const signedEvent = events.find(e => e.data.notification_id === id);
    assert.ok(signedEvent?.data.recipient_receipt);
    return {notification_id: id, recipient_receipt: signedEvent.data.recipient_receipt};
  }
  return {path, directory, base, deviceToken:tokens.device, mac, routing, diagnostics, bridge, sender, events, http, rpc, tool, result, subscribe, fetchUpdates,
    history, decide, question, notification, nextChallenge, advance(ms: number) {now += ms;}, replaceRuntime() {currentRuntime = 'e'.repeat(64);}};
}

test('the published Even companion finishes a handed-off question without announcing the answer on G2', async t => {
  const oldOwner = createHash('sha256').update('d'.repeat(43)).digest('hex');
  const f = await fixture(t, oldOwner);
  const host = 'mac.example.test', origin = 'https://' + host;
  const gateway = deviceServer({token:f.deviceToken, origin, directory:f.directory, bridgeURL:f.base, transcribe:async () => ''});
  gateway.listen(0, '127.0.0.1'); await once(gateway, 'listening');
  const address = gateway.address(); assert(address && typeof address === 'object');
  const port = address.port;
  t.after(() => {gateway.closeAllConnections(); gateway.close();});
  function device(path: string, body?: unknown, accept = '*/*') {
    return new Promise<any>((resolve, reject) => {
      const req = request({host:'127.0.0.1', port, path, method: body ? 'POST' : 'GET',
        headers:{Host:host, Origin:origin, Authorization:'Bearer ' + f.deviceToken, 'Content-Type':'application/json',
          Accept:accept, 'Accept-Language':'ja-JP, en;q=0.8'}}, res => {
        const chunks: Buffer[] = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => res.statusCode === 200 ? resolve(JSON.parse(Buffer.concat(chunks).toString())) : reject(Error(String(res.statusCode))));
      });
      req.on('error', reject); req.end(body ? JSON.stringify(body) : undefined);
    });
  }
  const question = {id:randomUUID(), text:'Where is the fictional sculpture?'};
  assert.equal((await device('/api/utterances', question)).reply, undefined);
  const answer = 'Beside the north entrance.';
  const handoff = await f.result('reply_to_g2', {utterance_id:question.id, text:answer});
  assert.equal(handoff.destination, 'owner_chat');
  const beforeClaim = (await device('/api/updates')).messages[0];
  assert.notEqual(beforeClaim.status, 'chat_handoff');
  assert.equal(beforeClaim.reply, undefined);
  const [pending] = (await f.result('get_pending_utterances')).utterances;
  assert.equal(pending.utterance_id, question.id); assert.equal(pending.chat_handoff_pending, true);
  assert.equal(pending.receipt, undefined);
  const renewed = await f.result('reply_to_g2', {utterance_id:question.id, text:answer});
  assert.equal(renewed.receipt, handoff.receipt);
  assert.equal((await f.result('claim_owner_chat_delivery', {receipt:renewed.receipt})).text, answer);
  assert.deepEqual((await f.result('get_pending_utterances')).utterances, []);
  const hint = message('even.continue_in_dot_chat', 'ja');
  const [oldRow] = await device('/api/messages');
  assert.equal(oldRow.id, question.id); assert.equal(oldRow.text, question.text);
  assert.equal(oldRow.reply, hint); assert.equal(oldRow.location_sharing_id, 'dotlink:owner-chat');
  assert.equal(oldRow.location_expires_at, undefined); assert.equal(oldRow.photosExpired, undefined);
  assert.deepEqual((await device('/api/updates')).messages, [oldRow]);
  assert.deepEqual(await device('/api/utterances', question), oldRow);
  const canonical = (await f.history(oldOwner))[0];
  assert.equal(canonical.status, 'chat_handoff'); assert.equal(canonical.reply, undefined);
  assert.equal(canonical.location_sharing_id, undefined);
  const accept = 'application/json, ' + CHAT_HANDOFF_MEDIA_TYPE;
  assert.deepEqual(await device('/api/messages', undefined, accept), [canonical]);
  assert.deepEqual((await device('/api/updates', undefined, accept)).messages, [canonical]);
  assert.deepEqual(await device('/api/utterances', question, accept), canonical);
  assert.deepEqual(await f.history(otherOwner), []);
  assert.equal((await f.result('claim_owner_chat_delivery', {receipt:handoff.receipt})).action, 'do_not_resend');
});

test('one independent Dot decision uses G2 when available and the existing owner chat otherwise', async t => {
  const f = await fixture(t);
  const text = 'The fictional service departs at noon.';
  const first = {message_id: randomUUID(), text}, second = {...first, message_id: randomUUID()};
  const g2 = await f.decide(() => f.result('send_message_to_g2', first), 'available');
  assert.equal(g2.stored_for_g2, true);
  assert.equal(g2.physical_display_confirmed, false);
  const chat = await f.decide(() => f.result('send_message_to_g2', second), 'unavailable');
  assert.equal(chat.destination, 'owner_chat');
  assert.equal(chat.stored_for_g2, false);
  const claims = await Promise.all([1,2].map(() => f.result('claim_owner_chat_delivery', {receipt: chat.receipt})));
  assert.deepEqual(claims.map(c => c.action).sort(), ['do_not_resend', 'send_once_in_existing_owner_chat']);
  assert.equal(claims.find(c => c.text)?.text, text);
  assert.ok(claims.every(c => c.native_delivery_confirmed === false));
  assert.equal((await f.result('send_message_to_g2', second)).action, 'do_not_resend');
  assert.equal((await f.result('send_message_to_g2', first)).stored_for_g2, true);
  assert.deepEqual((await f.history()).map((row: any) => row.id), ['dot:' + first.message_id]);
  assert.deepEqual(await f.history(otherOwner), []);
  assert.ok(!readFileSync(f.path, 'utf8').includes(text));
  assert.equal(new DeliveryRouting(f.path, f.mac, () => true).take({receipt: chat.receipt}).action, 'do_not_resend');
  const discovery = await f.rpc('tools/list');
  const guide = discovery.result.tools.find((tool: any) => tool.name === 'send_message_to_g2');
  assert.match(guide.description, /questions in official chat stay in that chat/);
});

test('an answer follows its original G2 question at send time, including removal and a distinct follow-up', async t => {
  const f = await fixture(t);
  const first = await f.question();
  const text = 'Use the south entrance.';
  const paired = await f.decide(() => f.result('reply_to_g2', {utterance_id: first.id, text}), 'available');
  assert.equal(paired.delivered_to_bridge, true);
  const sameFirst = {utterance_id: first.id, message_id: randomUUID(), text};
  assert.equal((await f.result('send_message_to_g2', sameFirst)).stored_for_g2, true);
  f.advance(1);
  const second = await f.question();
  assert.equal((await f.result('get_pending_utterances')).utterances[0].utterance_id, second.id);
  const send = {utterance_id: second.id, message_id: randomUUID(), text};
  const chat = await f.decide(() => f.result('send_message_to_g2', send), 'unavailable');
  const retry = await f.result('reply_to_g2', {utterance_id: second.id, text});
  assert.equal(retry.receipt, chat.receipt);
  const claim = await f.result('claim_owner_chat_delivery', {receipt: chat.receipt});
  assert.equal(claim.original_question, second.text);
  assert.equal(claim.utterance_id, second.id);
  assert.equal((await f.result('get_pending_utterances')).utterances.length, 0);
  const more = {...send, message_id: randomUUID(), text: 'The meeting time is noon.'};
  const followup = await f.decide(() => f.result('send_message_to_g2', more), 'unknown');
  assert.equal((await f.result('claim_owner_chat_delivery', {receipt: followup.receipt})).utterance_id, second.id);
  const rows = await f.history();
  assert.equal(rows.find((row: any) => row.id === first.id).reply, text);
  const transferred = rows.find((row: any) => row.id === second.id);
  assert.equal(transferred.status, 'chat_handoff');
  assert.equal(transferred.reply, undefined);
  assert.equal(rows.length, 2);
  // The two original answers have identical text. The later follow-up waited for a
  // reading and timed out, so using the latest route would misdiagnose either one.
  const statusResponses = [];
  for (const [id, reason] of [[first.id, 'outside_case'], [second.id, 'in_case']]) {
    const received_at = rows.find((row: any) => row.id === id).createdAt;
    const response = await f.tool('get_status', {...recentQuestion, received_at});
    statusResponses.push(response);
    const checked = response.result.structuredContent.recent_question;
    assert.equal(checked.reply_routing_reason, reason);
    const decision = f.diagnostics.recent(owner)!.find(row => row.reason === reason)!;
    assert.equal(checked.reply_routed_at, new Date(decision.at).toISOString());
    assert.equal(checked.physical_display, 'unknown');
  }
  const savedG2 = JSON.parse(readFileSync(join(f.directory, 'bridge.json'), 'utf8')).messages.find((m: any) => m.id === first.id);
  const savedChat = JSON.parse(readFileSync(f.path, 'utf8')).records.find((r: any) => r.kind === 'question' && r.id === second.id);
  const updates = (await f.fetchUpdates()).data;
  const publicResults = JSON.stringify([statusResponses, paired, chat, retry, claim, followup, rows, updates]);
  for (const key of [savedG2.routingFingerprint, savedChat.routingFingerprint, savedChat.questionBinding]) {
    assert.match(key, /^[a-f0-9]{64}$/);
    assert.ok(!publicResults.includes(key));
  }
  assert.ok(!publicResults.includes('routingFingerprint'));
  assert.equal((await f.http('/api/utterances', 'device', first, {'X-G2-Location-Owner': otherOwner})).status, 400);
});

test('a typed question survives loss of the phone and a reopened companion selects the fresh case position', {timeout: 12_000}, async t => {
  for (const inCase of [false, true]) {
    const f = await fixture(t, owner, 5000);
    const original = await f.question();
    const args = {utterance_id: original.id, text: 'A reply for the original question.'};
    const pending = f.result('reply_to_g2', args);
    const retry = f.result('reply_to_g2', args);
    // Initially no companion is connected. Its first poll recovers the check,
    // but the glasses still have no reading during the network transition.
    const interrupted = await f.nextChallenge();
    assert.equal((await f.http('/api/g2-availability','device',{id: interrupted.id, state:'unknown'},deviceHeaders)).status, 200);
    assert.equal((await f.history())[0].reply, undefined);
    f.replaceRuntime();
    const headers = {...deviceHeaders, 'X-G2-Paired-Runtime':'e'.repeat(64)};
    const offer = await f.nextChallenge(headers);
    assert.notEqual(offer.id, interrupted.id);
    assert.equal((await f.http('/api/g2-availability','device',{id: interrupted.id, state:'available'},deviceHeaders)).status, 409);
    const reopened = new GlassesAvailability();
    await reopened.answer(offer, () => reopened.read({callEvenApp:async () => ({model:'g2',
      status:{connectType:'connected', isInCase:inCase, isWearing:false, isCharging:inCase}})}),
      () => true, async (id, state) => {
        assert.equal(reopened.reportedCasePosition, inCase ? 'inside' : 'outside');
        assert.equal((await f.http('/api/g2-availability','device',{id,state},headers)).status, 200);
      });
    const [answer, repeated] = await Promise.all([pending, retry]);
    assert.deepEqual(repeated, answer);
    const decisions = (await f.fetchUpdates(headers)).data.routingDecisions;
    assert.equal(decisions.length, 1);
    assert.equal(decisions[0].reason, inCase ? 'in_case' : 'outside_case');
    assert.equal(decisions[0].source, 'companion');
    assert.equal(decisions[0].state, inCase ? 'unavailable' : 'available');
    assert.equal(decisions[0].destination, inCase ? 'owner_chat' : 'g2');
    assert.ok(decisions[0].rechecks >= 1);
    assert.ok(decisions[0].answerAgeMs >= 0);
    assert.equal(decisions[0].evenVersion, '0.4.7 Beta');
    if (inCase) {
      assert.equal(answer.destination, 'owner_chat');
      assert.equal(answer.stored_for_g2, false);
      assert.equal((await f.result('claim_owner_chat_delivery', {receipt:answer.receipt})).action, 'send_once_in_existing_owner_chat');
      assert.equal((await f.history())[0].reply, undefined);
    } else {
      assert.equal(answer.delivered_to_bridge, true);
      assert.deepEqual((await f.history()).map((row: any) => [row.id,row.reply]), [[original.id,args.text]]);
    }
  }
});

test('expiry hands the answer to the original chat once, even if G2 reconnects and the Dot retries', async t => {
  const f = await fixture(t);
  const q = await f.question(), args = {utterance_id:q.id, text:'A single reply.'};
  const pending = f.result('reply_to_g2', args);
  const offer = await f.nextChallenge();
  const answer = await pending;
  assert.equal(answer.destination, 'owner_chat');
  assert.equal(answer.stored_for_g2, false);
  assert.equal((await f.http('/api/g2-availability','device',{id: offer.id, state:'available'},deviceHeaders)).status, 409);
  const firstClaim = await f.result('claim_owner_chat_delivery', {receipt: answer.receipt});
  assert.equal(firstClaim.action, 'send_once_in_existing_owner_chat');
  assert.equal((await f.result('reply_to_g2', args)).action, 'do_not_resend');
  assert.equal((await f.result('claim_owner_chat_delivery', {receipt: answer.receipt})).action, 'do_not_resend');
  assert.deepEqual((await f.history()).map((row: any) => [row.id,row.status,row.reply]), [[q.id,'chat_handoff',undefined]]);
  const [before] = f.diagnostics.recent(owner)!;
  assert.equal(before.reason, 'deadline');
  const status = (await f.result('get_status', recentQuestion)).recent_question;
  assert.equal(status.reply_routing_reason, 'deadline');
  assert.equal(status.reply_routed_at, new Date(before.at).toISOString());
  assert.equal(status.owner_chat_handoff, 'claimed');
  assert.equal(status.physical_display, 'unknown');
  assert.equal(before.state, 'unknown');
  assert.equal(before.source, 'unanswered');
  assert.equal(before.answerAgeMs, undefined);
  assert.ok(before.waitMs >= 1499);
  assert.equal(before.nextPollAt, undefined);
  assert.equal((await f.fetchUpdates({...deviceHeaders, 'X-G2-Location-Owner': otherOwner})).data.routingDecisions, undefined);
  assert.equal((await f.http('/api/status', 'device', undefined, deviceHeaders)).data.routingDecisions, undefined);
  const after = (await f.fetchUpdates()).data.routingDecisions;
  assert.equal(after.length, 1);
  assert.ok(after[0].nextPollAt >= before.at);
  assert.deepEqual((await f.fetchUpdates()).data.routingDecisions, after);
  // A later poll adds nextPollAt to the phone's details, preserving the original decision.
  assert.deepEqual((await f.result('get_status', recentQuestion)).recent_question, status);
  const saved = readFileSync(join(f.directory, 'decisions'), 'utf8');
  for (const value of [q.id, q.text, args.text, owner, runtime, answer.receipt]) assert.ok(!saved.includes(value));
});

test('unwritable routing diagnostics do not interrupt a fresh reply or a single chat handoff', async t => {
  const f = await fixture(t, owner, 1500, true);
  for (const state of ['available', 'unavailable'] as const) {
    const q = await f.question();
    const args = {utterance_id: q.id, text: 'Synthetic reply'};
    const result = await f.decide(() => f.result('reply_to_g2', args), state);
    assert.deepEqual(await f.result('reply_to_g2', args), result);
    if (state === 'available') assert.equal(result.delivered_to_bridge, true);
    else assert.equal((await f.result('claim_owner_chat_delivery', {receipt: result.receipt})).action, 'send_once_in_existing_owner_chat');
  }
  assert.equal(f.diagnostics.recent(owner)?.length, 2);
});

test('the same phone can recover on another network without a runtime restart or a gesture', {timeout: 8000}, async t => {
  const f = await fixture(t, owner, 5000);
  const q = await f.question();
  const send = f.result('reply_to_g2', {utterance_id:q.id, text:'Recovered reply.'});
  const first = await f.nextChallenge();
  assert.equal((await f.http('/api/g2-availability','device',{id: first.id, state:'unknown'},deviceHeaders)).status, 200);
  const next = await f.nextChallenge();
  assert.notEqual(first.id, next.id);
  assert.equal((await f.http('/api/g2-availability','device',{id: next.id, state:'available'},deviceHeaders)).status, 200);
  assert.equal((await send).delivered_to_bridge, true);
  assert.deepEqual((await f.history()).map((row: any) => row.reply), ['Recovered reply.']);
});

test('only an addressed notification timeout appears on its selected phone and acquires a next-poll time', async t => {
  const f = await fixture(t, owner, 100);
  const announce = async () => f.result('announce_notification_to_g2', {...await f.notification(), text: 'Fixture update.'});
  assert.equal((await announce()).destination, 'owner_chat');
  assert.deepEqual((await f.fetchUpdates()).data.routingDecisions, []);
  const result = await announce();
  assert.equal(result.destination, 'owner_chat');
  assert.equal(result.stored_for_g2, false);
  const [atDispatch] = f.diagnostics.recent(owner)!;
  assert.equal(atDispatch.reason, 'deadline');
  assert.equal(atDispatch.nextPollAt, undefined);
  assert.deepEqual(f.diagnostics.recent(otherOwner), []);
  const rows = (await f.fetchUpdates()).data.routingDecisions;
  assert.equal(rows.length, 1);
  assert.ok(rows[0].nextPollAt >= atDispatch.at);
  assert.deepEqual(await f.history(), []);
});

test('a signed notification selects one recipient, respects silence/defer and records no receipt on an ordinary history fetch', async t => {
  const f = await fixture(t);
  const source = await f.notification(), quiet = await f.notification(), delayed = await f.notification();
  const read = (params: object) => f.result('get_pending_notifications', params);
  const decide = (input: object, disposition: string) => f.result('set_notification_disposition', {...input, disposition});
  const noReceipt = await read({});
  assert.deepEqual(noReceipt.notifications, []);
  assert.match(noReceipt.connection_guidance, /update the existing Dot Link plugin tools/);
  assert.deepEqual((await read({...source, recipient_receipt: randomUUID()})).notifications, []);
  const status = async (n: typeof source) => (await f.http('/api/notifications/status', 'notification', {ids: [n.notification_id]})).data.notifications[0];
  assert.equal((await status(source)).dot_read_at, undefined);
  assert.deepEqual((await read(source)).notifications.map((row: any) => row.notification_id), [source.notification_id]);
  await decide(quiet, 'silent');
  assert.equal((await f.tool('announce_notification_to_g2', {...quiet, text: 'Fixture.'})).error.data.reason, 'notification_silent');
  const race = await f.decide(() => f.tool('announce_notification_to_g2', {...delayed, text: 'Earlier decision.'}),
    'unavailable', async () => {await decide(delayed, 'later');});
  assert.equal(race.error.data.reason, 'notification_changed');
  assert.deepEqual((await read(delayed)).notifications, []);
  assert.equal((await read({...delayed, include_deferred: true})).notifications[0].disposition, 'later');
  const announce = {...source, text: 'The fictional service leaves soon.'};
  assert.equal((await f.decide(() => f.result('announce_notification_to_g2', announce), 'available')).stored_for_g2, true);
  assert.equal((await f.history())[0].id, 'notification:' + source.notification_id);
  assert.ok(!(await status(source)).client_response_at);
  const offered = (await f.fetchUpdates()).data.notificationReceipt;
  assert.ok(offered);
  await f.fetchUpdates({...deviceHeaders, 'X-G2-Notification-Receipt': randomUUID()});
  await f.fetchUpdates({...deviceHeaders, 'X-G2-Location-Owner': otherOwner, 'X-G2-Notification-Receipt': offered});
  assert.equal((await status(source)).client_response_at, undefined);
  await f.fetchUpdates({...deviceHeaders, 'X-G2-Notification-Receipt': offered});
  assert.ok((await status(source)).client_response_at);
  const later = await f.decide(() => f.result('announce_notification_to_g2', {...delayed, text: 'Now relevant.'}), 'unavailable');
  assert.equal((await f.result('claim_owner_chat_delivery', {receipt: later.receipt})).text, 'Now relevant.');
  assert.equal((await status(delayed)).status, 'chat_handoff');
  assert.equal((await status(delayed)).client_response_at, undefined);
  assert.equal((await f.history()).length, 1);
});

test('renewal preserves pending notifications only for the same verified recipient and never replays a silent probe', async t => {
  const f = await fixture(t);
  const epoch = randomUUID();
  writeFileSync(join(f.directory, 'notification-sharing.json'),
    JSON.stringify({version: 1, id: randomUUID(), epoch, updatedAt: Date.now(), enabled: true}));
  const renew = async () => {
    const response = await f.rpc('events/subscribe', {name: 'notification.created', arguments: scope, ttlMs: 1000,
      delivery: {mode: 'webhook', url: 'https://callback.example.test/notification.created', secret: 'whsec_' + randomBytes(32).toString('base64')}});
    assert.ok(response.result, JSON.stringify(response.error));
  };
  const observed_at = new Date().toISOString();
  const submit = async (id = randomUUID()) => {
    const payload = {id, source_app: 'Fixture Schedule', title: 'Fixture departure', body: 'Test only',
      observed_at, source_verification: 'synthetic-test-marker', sharing_id: epoch};
    assert.equal((await f.http('/api/notifications', 'notification', payload)).status, 200);
    const receipt = f.events.find(e => e.data.notification_id === id)?.data.recipient_receipt;
    assert.ok(receipt);
    return {notification_id: id, recipient_receipt: receipt};
  };
  const pending = async (params: object) => (await f.result('get_pending_notifications', params)).notifications.map((n: any) => n.notification_id);
  const original = await submit();
  await renew();
  assert.deepEqual(await pending(original), [original.notification_id]);
  f.advance(1001);
  assert.deepEqual(await pending(original), []);
  await renew();
  assert.deepEqual(await pending(original), [original.notification_id]);

  const probe = await submit();
  assert.equal(probe.recipient_receipt, original.recipient_receipt);
  assert.deepEqual(await pending(probe), [probe.notification_id]);
  await f.result('set_notification_disposition', {...probe, disposition: 'silent'});
  await renew();
  await submit(probe.notification_id);
  const status = await f.http('/api/notifications/status', 'notification', {ids: [probe.notification_id]});
  assert.equal(status.data.notifications[0].disposition, 'silent');
  assert.deepEqual(await pending({...probe, include_deferred: true}), []);
  assert.deepEqual(await f.history(), []);

  f.advance(1001);
  const other = await f.rpc('events/subscribe', {name: 'notification.created', arguments: scope,
    delivery: {mode: 'webhook', url: 'https://callback.example.test/replacement', secret: 'whsec_' + randomBytes(32).toString('base64')}});
  assert.equal(other.error.data.reason, 'subscription_conflict');
  assert.deepEqual(await pending(original), []);
  await renew();
  assert.deepEqual(await pending(original), [original.notification_id]);
  f.advance(1001);
  await f.rpc('events/unsubscribe', {name: 'notification.created', arguments: scope,
    delivery: {mode: 'webhook', url: 'https://callback.example.test/notification.created'}});
  await f.subscribe('notification.created', 'replacement');
  const replacement = await submit();
  assert.notEqual(replacement.recipient_receipt, original.recipient_receipt);
  assert.deepEqual(await pending(original), []);
  assert.deepEqual(await pending({...original, recipient_receipt: replacement.recipient_receipt}), []);
  assert.deepEqual(await pending({recipient_receipt: replacement.recipient_receipt}), [replacement.notification_id]);
  assert.deepEqual(f.events.map(e => e.data.notification_id), [original.notification_id, probe.notification_id, replacement.notification_id]);
});

test('a verified callback can resume its unanswered question and deferred notification after its leases lapse', async t => {
  const f = await fixture(t);
  const question = await f.question(), notification = await f.notification();
  const deferred = {...notification, include_deferred: true};
  await f.result('set_notification_disposition', {...notification, disposition: 'later'});
  f.advance(24 * 60 * 60 * 1000 + 1);
  assert.deepEqual((await f.result('get_pending_utterances')).utterances, []);
  assert.deepEqual((await f.result('get_pending_notifications', deferred)).notifications, []);

  await f.subscribe('utterance.created');
  await f.subscribe('notification.created');
  assert.deepEqual((await f.result('get_pending_utterances')).utterances.map((item: any) => item.utterance_id), [question.id]);
  assert.equal((await f.result('get_pending_notifications', deferred)).notifications[0].notification_id, notification.notification_id);
  const reply = await f.result('reply_to_g2', {utterance_id: question.id, text: 'The south entrance.'});
  assert.equal((await f.result('claim_owner_chat_delivery', {receipt: reply.receipt})).utterance_id, question.id);
  const announcement = await f.result('announce_notification_to_g2', {...notification, text: 'The fictional service is ready.'});
  assert.equal((await f.result('claim_owner_chat_delivery', {receipt: announcement.receipt})).text, 'The fictional service is ready.');
});

test('a different verified callback cannot resume a lapsed recipient, even if the former callback later returns', async t => {
  const f = await fixture(t);
  const question = await f.question(), notification = await f.notification();
  for (const suffix of ['/replacement', '']) {
    f.advance(24 * 60 * 60 * 1000 + 1);
    await f.subscribe('utterance.created', 'utterance.created' + suffix);
    await f.subscribe('notification.created', 'notification.created' + suffix);
    assert.deepEqual((await f.result('get_pending_utterances')).utterances, []);
    assert.deepEqual((await f.result('get_pending_notifications', notification)).notifications, []);
    assert.equal((await f.tool('reply_to_g2', {utterance_id: question.id, text: 'The south entrance.'})).error.data.reason, 'delivery_access_changed');
  }
});

test('lease replacement and stopped sharing invalidate unclaimed grants without writing to either G2 history', async t => {
  const f = await fixture(t);
  const epoch = randomUUID(), controlId = randomUUID();
  const control = (enabled: boolean) => writeFileSync(join(f.directory, 'notification-sharing.json'),
    JSON.stringify({version: 1, id: controlId, epoch, updatedAt: Date.now(), enabled}));
  const q = await f.question(), source = await f.notification();
  const reply = await f.result('reply_to_g2', {utterance_id: q.id, text: 'A fictional answer.'});
  const announcement = await f.result('announce_notification_to_g2', {...source, text: 'A fictional announcement.'});
  control(false);
  assert.equal((await f.tool('claim_owner_chat_delivery', {receipt: announcement.receipt})).error.data.reason, 'delivery_access_changed');
  assert.deepEqual((await f.result('get_pending_notifications', source)).notifications, []);
  await f.rpc('events/unsubscribe', {name: 'utterance.created', arguments: scope, delivery: {mode: 'webhook', url: 'https://callback.example.test/utterance.created'}});
  await f.subscribe('utterance.created');
  assert.equal((await f.tool('claim_owner_chat_delivery', {receipt: reply.receipt})).error.data.reason, 'delivery_access_changed');
  assert.equal((await f.tool('reply_to_g2', {utterance_id: q.id, text: 'A fictional answer.'})).error.data.reason, 'delivery_access_changed');
  assert.deepEqual((await f.result('get_pending_utterances')).utterances, []);
  assert.ok((await f.history()).every((row: any) => row.reply === undefined));
});

test('an older companion times out and a restarted Mac rechecks the source before releasing a handoff', async t => {
  const f = await fixture(t);
  await f.fetchUpdates();
  const message = {message_id: randomUUID(), text: 'Fixture route after a timeout.'};
  const chat = await f.result('send_message_to_g2', message);
  assert.equal(chat.destination, 'owner_chat');
  assert.equal(chat.native_delivery_confirmed, false);
  const restarted = new DeliveryRouting(f.path, f.mac, () => true);
  assert.throws(() => restarted.take({receipt: chat.receipt}), /original guarded decision/);
  const restored = new Bridge(join(f.directory, 'bridge.json'), new WebhookSender(async () => {throw Error('Unexpected webhook');}),
    [], undefined, {routing: restarted});
  t.after(() => restored.close());
  const retry = await restored.sendMessage(message);
  assert.ok('receipt' in retry);
  assert.equal(retry.receipt, chat.receipt);
  const granted = restarted.take({receipt: retry.receipt});
  assert.ok('text' in granted);
  assert.equal(granted.text, message.text);
  assert.deepEqual(await f.history(), []);
  const changed = await f.tool('send_message_to_g2', {...message, text: 'Different.'});
  assert.equal(changed.error.data.reason, 'delivery_conflict');
});

test('an unreadable handoff ledger preserves existing data and denies new deliveries with an uncertain identity', async t => {
  const f = await fixture(t);
  const q = await f.question();
  writeFileSync(f.path, 'interrupted fixture state');
  const broken = new DeliveryRouting(f.path, f.mac, () => true);
  const restored = new Bridge(join(f.directory, 'bridge.json'), new WebhookSender(async () => {throw Error('Unexpected webhook');}),
    [], undefined, {routing: broken});
  t.after(() => restored.close());
  assert.equal(restored.history(owner)[0].text, q.text);
  await assert.rejects(restored.reply({utterance_id: q.id, text: 'Must not be sent.'}), /original delivery decision/);
  assert.equal(readFileSync(f.path, 'utf8'), 'interrupted fixture state');
});

test('pre-update saved notification history stays intact and a new ticket cannot reveal unbound entries as a batch', async t => {
  const f = await fixture(t);
  const first = await f.notification();
  const file = join(f.directory, 'notifications.json');
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  delete saved.notifications[0].audience;
  saved.notifications[0].body = 'Pre-update fixture content';
  const bytes = JSON.stringify(saved);
  writeFileSync(file, bytes);
  const migrated = new NotificationInbox(file, new WebhookSender(async () => {throw Error('Unexpected webhook');}),
    ['callback.example.test'], Date.now, f.routing);
  t.after(() => migrated.close());
  assert.deepEqual(migrated.pending({recipient_receipt: first.recipient_receipt}).notifications, []);
  assert.deepEqual(migrated.pending({...first, recipient_receipt: randomUUID()}).notifications, []);
  assert.equal(migrated.pending({notification_id: first.notification_id}).notifications[0].body, saved.notifications[0].body);
  const after = JSON.parse(readFileSync(file, 'utf8')).notifications[0];
  assert.equal(after.body, saved.notifications[0].body);
  assert.equal(after.status, saved.notifications[0].status);
  assert.equal(after.audience, undefined);
  assert.equal(after.client_response_at, undefined);
});

test('a new silent or deferred choice can withdraw a notification until its native send is claimed', async t => {
  const f = await fixture(t);
  const source = await f.notification();
  const announce = (text: string) => f.result('announce_notification_to_g2', {...source, text});
  const pending = await announce('Fictional reminder.');
  await f.result('set_notification_disposition', {...source, disposition: 'later'});
  assert.equal((await f.tool('claim_owner_chat_delivery', {receipt: pending.receipt})).error.data.reason, 'delivery_unknown');
  assert.equal((await f.result('get_pending_notifications', {...source, include_deferred: true})).notifications.length, 1);
  const again = await announce('Updated fictional reminder.');
  await f.result('set_notification_disposition', {...source, disposition: 'silent'});
  assert.equal((await f.tool('claim_owner_chat_delivery', {receipt: again.receipt})).error.data.reason, 'delivery_unknown');
  assert.equal((await f.tool('announce_notification_to_g2', {...source, text: 'Fictional reminder.'})).error.data.reason, 'notification_silent');
  assert.deepEqual(await f.history(), []);
});

const recentQuestion = {lookup: 'recent_question'};

test('status lookup preserves ordinary status and never reads, answers, or claims the selected question', async t => {
  const f = await fixture(t);
  const lookup = async () => (await f.result('get_status', recentQuestion)).recent_question;
  const definition = (await f.rpc('tools/list')).result.tools.find((tool: {name: string}) => tool.name === 'get_status');
  assert.deepEqual(definition.inputSchema.properties.lookup.enum, ['recent_question']);
  assert.equal(definition.annotations.readOnlyHint, true);
  const ordinary = (await f.rpc('tools/call', {name: 'get_status'})).result.structuredContent;
  assert.deepEqual(await f.result('get_status', {}), ordinary);
  assert.ok(!('recent_question' in ordinary));
  assert.equal((await lookup()).match, 'none');
  for (const args of [
    {lookup: 'latest'}, {received_at: new Date().toISOString()}, {...recentQuestion, received_at: 'yesterday'},
    {...recentQuestion, received_at: 123}, {...recentQuestion, id: randomUUID()},
  ]) {
    assert.equal((await f.tool('get_status', args)).error.data.reason, 'invalid_arguments');
  }
  const send = f.sender.send.bind(f.sender);
  f.sender.send = async (...args) => {
    const response = await send(...args);
    f.advance(974);
    return response;
  };
  const input = await f.question('Fixture content must never enter a status response');
  const file = join(f.directory, 'bridge.json');
  const saved = readFileSync(file, 'utf8');
  const response = await f.tool('get_status', recentQuestion);
  const item = response.result.structuredContent.recent_question;
  assert.equal(item.match, 'one');
  assert.equal(item.event_delivery, 'accepted');
  assert.equal(item.mac_received_at, (await f.history())[0].createdAt);
  const rows: TimingRow[] = readFileSync(join(f.directory, 'timing.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const acknowledgement = rows.find(row => row.id === input.id && row.stage === 'webhook_accepted');
  assert.ok(acknowledgement);
  assert.equal(acknowledgement.at, Date.parse(item.mac_received_at) + 974);
  assert.equal(item.callback_acknowledged_at, new Date(acknowledgement.at).toISOString());
  assert.ok(!('callbackAcknowledgedAt' in (await f.history())[0]));
  assert.equal(item.dot_retrieved_at, null);
  assert.equal(item.reply_destination, 'unknown');
  assert.equal(item.reply_routing_reason, 'unknown');
  assert.equal(item.reply_routed_at, null);
  assert.equal(item.physical_display, 'unknown');
  assert.deepEqual(await lookup(), item);
  assert.equal(readFileSync(file, 'utf8'), saved);
  const state = JSON.parse(saved);
  for (const privateValue of [input.id, input.text, owner, state.subscription.recipient, state.subscription.secret, state.subscription.url]) {
    assert.equal(JSON.stringify(response).includes(privateValue), false);
  }

  await f.result('get_pending_utterances');
  assert.equal((await lookup()).dot_retrieved_at, (await f.history())[0].readAt);
  const reply = 'Private synthetic answer';
  const handoff = await f.decide(() => f.result('reply_to_g2', {utterance_id: input.id, text: reply}), 'unavailable');
  const reserved = await lookup();
  assert.equal(reserved.reply_destination, 'owner_chat');
  assert.equal(reserved.reply_routing_reason, 'in_case');
  assert.equal(reserved.owner_chat_handoff, 'reserved');
  assert.ok(!JSON.stringify(reserved).includes(reply));
  assert.ok(!JSON.stringify(reserved).includes(handoff.receipt));
  assert.equal((await f.result('claim_owner_chat_delivery', {receipt: handoff.receipt})).action, 'send_once_in_existing_owner_chat');
  const claimed = await lookup();
  assert.equal(claimed.callback_acknowledged_at, item.callback_acknowledged_at);
  assert.equal(claimed.owner_chat_handoff, 'claimed');
  assert.equal(claimed.reply_routing_reason, 'in_case');
  assert.equal(claimed.physical_display, 'unknown');
});

test('status lookup separates confirmed pre-send failure, uncertain delivery and a stored G2 reply', async t => {
  const f = await fixture(t);
  const originalSend = f.sender.send.bind(f.sender);
  const submit = async () => (await f.http('/api/utterances', 'device', {id: randomUUID(), text: 'Synthetic question'},
    {...deviceHeaders, Accept: TERMINAL_SEND_FAILURE_MEDIA_TYPE})).data;
  const lookup = async (received_at: string) => (await f.result('get_status', {...recentQuestion, received_at})).recent_question;

  f.sender.send = async () => {throw new CallbackNotSentError();};
  const unsent = await submit();
  assert.equal(unsent.deliveryNotSent, true);
  const unsentStatus = await lookup(unsent.createdAt);
  assert.equal(unsentStatus.event_delivery, 'confirmed_not_sent');
  assert.equal(unsentStatus.callback_acknowledged_at, null);

  f.advance(1);
  f.sender.send = async () => {throw new Error('Transport outcome unknown');};
  const uncertain = await submit();
  assert.equal(uncertain.status, 'failed');
  const uncertainStatus = await lookup(uncertain.createdAt);
  assert.equal(uncertainStatus.event_delivery, 'unconfirmed');
  assert.equal(uncertainStatus.callback_acknowledged_at, null);

  f.advance(1);
  f.sender.send = async () => ({status: 503, body: ''});
  const rejected = await submit();
  assert.equal((await lookup(rejected.createdAt)).callback_acknowledged_at, null);

  f.advance(1);
  f.sender.send = originalSend;
  const accepted = await submit();
  assert.ok(!('callbackAcknowledgedAt' in accepted));
  const acknowledgedAt = (await lookup(accepted.createdAt)).callback_acknowledged_at;
  assert.ok(acknowledgedAt);
  await f.decide(() => f.result('reply_to_g2', {utterance_id: accepted.id, text: 'Fixture answer for the glasses'}), 'available');
  const item = await lookup(accepted.createdAt);
  assert.equal(item.event_delivery, 'accepted');
  assert.equal(item.callback_acknowledged_at, acknowledgedAt);
  assert.equal(item.reply_destination, 'g2');
  assert.equal(item.reply_routing_reason, 'outside_case');
  assert.equal(item.reply_stored_at, (await f.history()).find((row: any) => row.id === accepted.id).repliedAt);
  assert.equal(item.physical_display, 'unknown');
  assert.equal((await lookup(uncertain.createdAt)).callback_acknowledged_at, null);
});

test('status identifies ambiguity by time and keeps candidates within the current recipient, pairing and recent window', async t => {
  const f = await fixture(t);
  const lookup = async (received_at?: string) => (await f.result('get_status',
    received_at ? {...recentQuestion, received_at} : recentQuestion)).recent_question;
  const created = async (subject: string | undefined) => (await f.bridge.submit({id: randomUUID(), text: 'Synthetic question'}, subject)).createdAt;
  const times: string[] = [];
  for (let i = 0; i < 4; i++) {
    times.push(await created(owner));
    f.advance(1000);
  }
  const candidates = await lookup();
  assert.deepEqual(candidates, {match: 'ambiguous', candidate_times: times.slice(-3).reverse()});
  const selected = await lookup(times[1]);
  assert.equal(selected.mac_received_at, times[1]);
  assert.equal(selected.callback_acknowledged_at, times[1]);

  const collision = await created(owner);
  await created(owner);
  assert.equal((await lookup(collision)).match, 'ambiguous');
  f.advance(1000);
  const foreign = await created(otherOwner);
  assert.equal((await lookup(foreign)).match, 'none');
  f.advance(1000);
  const unbound = await created(undefined);
  assert.equal((await lookup(unbound)).match, 'none');
  f.advance(30 * 60_000 + 1);
  assert.equal((await lookup()).match, 'none');
  assert.equal((await lookup(times[1])).match, 'none');

  const beforeRotation = await created(owner);
  const unsub = {name: 'utterance.created', arguments: scope,
    delivery: {mode: 'webhook', url: 'https://callback.example.test/utterance.created'}};
  await f.rpc('events/unsubscribe', unsub);
  assert.equal((await lookup(beforeRotation)).match, 'none');
  await f.subscribe('utterance.created', 'replacement');
  assert.equal((await lookup()).match, 'none');
});

test('lookup protects pre-update records whose recipient or owner cannot be proven', async t => {
  const f = await fixture(t);
  await f.question();
  const path = join(f.directory, 'bridge.json');
  const saved = JSON.parse(readFileSync(path, 'utf8'));
  for (const missing of ['recipient', 'device_owner']) {
    const legacy = structuredClone(saved);
    delete legacy.messages[0][missing];
    writeFileSync(path, JSON.stringify(legacy));
    const reopened = new Bridge(path, f.sender, ['callback.example.test'], undefined, {routing: f.routing});
    try {
      const response = await relayRpc(reopened, {jsonrpc: '2.0', id: 1, method: 'tools/call',
        params: {name: 'get_status', arguments: recentQuestion}}) as any;
      assert.equal(response.result.structuredContent.recent_question.match, 'none', missing);
    } finally {reopened.close();}
  }
});

test('a stored answer keeps its destination when its original routing evidence is no longer available', async t => {
  const f = await fixture(t);
  const input = await f.question();
  await f.decide(() => f.result('reply_to_g2', {utterance_id: input.id, text: 'Fixture answer'}), 'available');
  const lookup = async () => (await f.result('get_status', recentQuestion)).recent_question;
  const extraDecision = () => f.diagnostics.record(owner, 'unknown', 'owner_chat', {
    at: Date.now(), end: 'deadline', source: 'no_challenge', waitMs: 10000, rechecks: 0,
  });
  for (let i = 0; i < 31; i++) extraDecision();
  assert.equal((await lookup()).reply_routing_reason, 'outside_case');
  extraDecision();
  const evicted = await lookup();
  assert.equal(evicted.reply_destination, 'g2');
  assert.equal(evicted.reply_routing_reason, 'unknown');
  assert.equal(evicted.reply_routed_at, null);
  f.advance(30 * 60_000 + 1);
  assert.equal((await lookup()).match, 'none');
});

async function reopenedQuestion(f: Awaited<ReturnType<typeof fixture>>) {
  const diagnostics = new RoutingDiagnostics(join(f.directory, 'decisions'));
  const routing = new DeliveryRouting(f.path, f.mac, subject => subject === owner, diagnostics);
  const bridge = new Bridge(join(f.directory, 'bridge.json'), f.sender, ['callback.example.test'], undefined, {routing});
  try {
    const response = await relayRpc(bridge, {jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: {name: 'get_status', arguments: recentQuestion}}) as any;
    return response.result.structuredContent.recent_question;
  } finally {bridge.close(); diagnostics.close();}
}

test('the callback time survives restart and missing or unusable observations remain unknown', async t => {
  const f = await fixture(t);
  await f.question();
  const path = join(f.directory, 'bridge.json');
  const saved = JSON.parse(readFileSync(path, 'utf8'));
  const question = saved.messages[0];
  const recorded = await reopenedQuestion(f);
  assert.ok(question.callbackAcknowledgedAt);
  assert.equal(recorded.callback_acknowledged_at, question.callbackAcknowledgedAt);

  delete question.callbackAcknowledgedAt;
  writeFileSync(path, JSON.stringify(saved));
  const oldAccepted = await reopenedQuestion(f);
  assert.equal(oldAccepted.event_delivery, 'accepted');
  assert.equal(oldAccepted.callback_acknowledged_at, null);

  question.status = 'replied';
  question.reply = 'Fixture answer';
  const beforeReceipt = new Date(Date.parse(question.createdAt) - 1).toISOString();
  for (const unusableTime of [undefined, 'invalid timestamp', beforeReceipt]) {
    question.callbackAcknowledgedAt = unusableTime;
    writeFileSync(path, JSON.stringify(saved));
    const oldReply = await reopenedQuestion(f);
    assert.equal(oldReply.event_delivery, 'unknown');
    assert.equal(oldReply.callback_acknowledged_at, null);
    assert.equal(oldReply.reply_destination, 'g2');
  }
});

test('restarted relays report only routing evidence tied to the first reply and its original pairing', async t => {
  const f = await fixture(t);
  const input = await f.question();
  await f.decide(() => f.result('reply_to_g2', {utterance_id: input.id, text: 'Fixture answer'}), 'available');
  const path = join(f.directory, 'bridge.json');
  const decisions = join(f.directory, 'decisions');
  const state = JSON.parse(readFileSync(path, 'utf8'));
  const records = JSON.parse(readFileSync(decisions, 'utf8'));

  const restored = await reopenedQuestion(f);
  assert.equal(restored.reply_routing_reason, 'outside_case');
  assert.equal(restored.reply_routed_at, new Date(records[0].decision.at).toISOString());
  // Even an otherwise identical recorded decision must be private to the original pair.
  writeFileSync(decisions, JSON.stringify(records.map((row: any) => ({...row, scope: '0'.repeat(64)}))));
  assert.equal((await reopenedQuestion(f)).reply_routing_reason, 'unknown');
  writeFileSync(decisions, JSON.stringify(records));

  // Older records have no link. An invalid link must not hide the stored answer or
  // backfill a reason by matching its timestamp or destination to a nearby decision.
  const answer = state.messages.find((row: any) => row.id === input.id);
  for (const fingerprint of [undefined, 'invalid']) {
    answer.routingFingerprint = fingerprint;
    writeFileSync(path, JSON.stringify(state));
    const old = await reopenedQuestion(f);
    assert.equal(old.match, 'one');
    assert.equal(old.reply_destination, 'g2');
    assert.equal(old.reply_routing_reason, 'unknown');
    assert.equal(old.reply_routed_at, null);
  }
});

test('a new question reusing an evicted identifier cannot inherit an old chat routing observation after restart', async t => {
  const f = await fixture(t);
  const input = await f.question();
  await f.decide(() => f.result('reply_to_g2', {utterance_id: input.id, text: 'Fixture answer'}), 'unavailable');
  const original = await reopenedQuestion(f);
  assert.equal(original.reply_routing_reason, 'in_case');
  assert.ok(original.reply_routed_at);

  const decisions = join(f.directory, 'decisions');
  const recorded = readFileSync(decisions, 'utf8');
  writeFileSync(decisions, '[]');
  const evicted = await reopenedQuestion(f);
  assert.equal(evicted.reply_destination, 'owner_chat');
  assert.equal(evicted.owner_chat_handoff, 'reserved');
  assert.equal(evicted.reply_routing_reason, 'unknown');
  assert.equal(evicted.reply_routed_at, null);
  writeFileSync(decisions, recorded);

  const ledger = readFileSync(f.path, 'utf8');
  const legacy = JSON.parse(ledger);
  const reservation = legacy.records.find((row: any) => row.kind === 'question' && row.id === input.id);
  delete reservation.routingFingerprint;
  delete reservation.questionBinding;
  writeFileSync(f.path, JSON.stringify(legacy));
  assert.equal((await reopenedQuestion(f)).owner_chat_handoff, 'reserved');
  reservation.questionBinding = 'invalid';
  writeFileSync(f.path, JSON.stringify(legacy));
  assert.equal((await reopenedQuestion(f)).owner_chat_handoff, 'unknown');
  writeFileSync(f.path, ledger);

  // The bounded chat ledger can outlive the original question. Re-create the
  // later receipt with the same UUID, body, owner and recipient on disk.
  const path = join(f.directory, 'bridge.json');
  const saved = JSON.parse(readFileSync(path, 'utf8'));
  saved.messages[0].createdAt = new Date(Date.parse(original.mac_received_at) + 1).toISOString();
  writeFileSync(path, JSON.stringify(saved));
  const replacement = await reopenedQuestion(f);
  assert.equal(replacement.match, 'one');
  assert.equal(replacement.mac_received_at, saved.messages[0].createdAt);
  assert.equal(replacement.reply_destination, 'unknown');
  assert.equal(replacement.owner_chat_handoff, 'unknown');
  assert.equal(replacement.reply_routing_reason, 'unknown');
  assert.equal(replacement.reply_routed_at, null);
});
