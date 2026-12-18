import test from 'node:test';
import assert from 'node:assert/strict';
import { DeviceInfo, EvenAppMethod } from '@evenrealities/even_hub_sdk';
import { GlassesAvailability } from '../src/g2-availability.ts';
import { commitDelivery, G2DeliveryAvailability } from '../server/g2-availability.ts';

test('only the connected G2 case flag selects Wearing or In case, including on a fresh launch', async () => {
  const device = new GlassesAvailability();
  const sample = (flags: Record<string, unknown>, model = 'g2', connectType = 'connected') =>
    device.read({callEvenApp: async method => {
      assert.equal(method, EvenAppMethod.GetGlassesInfo); return {model, status: {connectType, ...flags}};
    }});
  assert.equal(DeviceInfo.fromJson({model:'g2', status:{connectType:'connected'}}).status.isInCase, false);
  assert.equal(await sample({}), 'unknown');
  assert.equal(await sample({isInCase: 'false'}), 'unknown');
  assert.equal(await sample({isWearing: true}), 'unknown');
  assert.equal(await sample({isInCase: false, isWearing: 'true'}), 'available');
  assert.equal(await sample({isInCase: false, isWearing: true}, 'ring1'), 'unknown');
  assert.equal(await sample({isInCase: false, isWearing: false}), 'available');
  assert.equal(await sample({isInCase: true, isWearing: false, isCharging: false}), 'unavailable');
  assert.equal(await sample({isInCase: false, isWearing: false, isCharging: false}), 'available');
  assert.equal(await sample({isInCase: false, isWearing: true, isCharging: true}), 'unknown');
  assert.equal(await sample({isInCase: true, isWearing: true}), 'unavailable');
  assert.equal(await sample({isInCase: false, isWearing: true}), 'available');
  device.cancelReading(); // A system menu leaves the same G2 connected.
  assert.equal(await sample({isInCase: false, isWearing: false}), 'available');
  assert.equal(await sample({isInCase: false}), 'available');
  assert.equal(await sample({isInCase: false, isWearing: true}, 'g2', 'disconnected'), 'unknown');
  assert.equal(await sample({isInCase: false}), 'available');
});

test('the phone follows the raw case field across conflicting signals, unreadable samples and disconnection', async () => {
  const device = new GlassesAvailability(() => {});
  const sample = (status: Record<string, unknown>) => ({model: 'g2', sn: 'glasses', status: {connectType: 'connected', ...status}});
  const read = (status: Record<string, unknown>) => device.read({callEvenApp: async () => sample(status)});
  assert.equal(await read({isInCase: false, isCharging: true}), 'unknown');
  assert.equal(device.reportedCasePosition, 'unknown');
  await read({isWearing: true});
  assert.equal(device.reportedCasePosition, 'unknown');
  await read({isInCase: true});
  let finish!: (value: unknown) => void;
  const pending = new Promise(resolve => {finish = resolve;});
  device.statusChanged({callEvenApp: () => pending}, {sn: 'glasses', connectType: 'disconnected'});
  assert.equal(device.reportedCasePosition, 'unknown');
  finish(sample({isInCase: false}));
  await new Promise<void>(resolve => setImmediate(resolve)); // Finish the event read before sampling a reconnected G2.
  assert.equal(device.reportedCasePosition, 'unknown');
  device.statusChanged({callEvenApp: async () => sample({isInCase: false})}, {sn: 'glasses', connectType: 'connected'});
  await read({isInCase: false});
  assert.equal(device.reportedCasePosition, 'outside');
  await device.read({callEvenApp: async () => {throw new Error('Host unavailable');}});
  assert.equal(device.reportedCasePosition, 'unknown');
});

test('a delivery-time getter can confirm an overlapping removal event without borrowing an old case reading', async () => {
  const availability = new GlassesAvailability();
  const sample = (inside: boolean) => ({model: 'g2', sn: 'fixture', status: {connectType: 'connected', isInCase: inside, isCharging: inside, isWearing: false}});
  const read = (inside: boolean) => availability.read({callEvenApp: async () => sample(inside)});
  const event = {...sample(false).status, sn: 'fixture'};
  assert.equal(await read(true), 'unavailable');
  let finish!: (value: unknown) => void;
  const native = new Promise(resolve => {finish = resolve;});
  availability.statusChanged({callEvenApp: () => native}, event);
  assert.equal(await read(false), 'available');
  finish(sample(true));
  await native;
  assert.equal(await read(false), 'available');

  assert.equal(await read(true), 'unavailable');
  let finishAgain!: (value: unknown) => void;
  const second = new Promise(resolve => {finishAgain = resolve;});
  availability.statusChanged({callEvenApp: () => second}, event);
  assert.equal(await read(true), 'unavailable');
  assert.equal(await read(false), 'available');
  finishAgain(sample(false));
  await second;
  assert.equal(await read(false), 'available');
});

test('late native reads and abandoned companion requests cannot revive an old state', async () => {
  const device = new GlassesAvailability();
  let finish!: (value: unknown) => void;
  const raw = new Promise<unknown>(resolve => {finish = resolve;});
  const pending = device.read({callEvenApp: () => raw});
  const nowInCase = {model: 'g2', status: {connectType: 'connected', isInCase: true}};
  assert.equal(await device.read({callEvenApp: async () => nowInCase}), 'unavailable');
  finish({model:'g2', status:{connectType:'connected', isInCase:false, isWearing:true}});
  assert.equal(await pending, 'unknown');
  assert.equal(device.reportedCasePosition, 'inside');
  let posts = 0, onRead!: () => void;
  const delayed = new Promise<'available'>(resolve => {onRead = () => resolve('available');});
  const task = device.answer({id:'first'}, () => delayed, () => true, async () => {posts++;});
  device.invalidate(); onRead(); await task;
  assert.equal(device.reportedCasePosition, 'unknown');
  assert.equal(posts, 0);
  for (let i = 0; i < 2; i++)
    await device.answer({id:'fresh'}, async () => 'unknown', () => true, async () => {posts++;});
  assert.equal(posts, 1);
});

test('a paired insertion conflicting with the getter stays unknown through the entire reply hold', async t => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const device = new GlassesAvailability();
  const outside = {sn:'glasses', connectType:'connected', isInCase:false, isCharging:false};
  const native = {callEvenApp:async () => ({model:'g2', sn:'glasses', status:outside})};
  assert.equal(await device.read(native), 'available');
  device.statusChanged(native, {...outside, isInCase:true, isCharging:true});
  assert.equal(await device.read(native), 'unknown');
  device.cancelReading(); // A phone-network change retires the old challenge.
  now += 11_000;
  device.statusChanged(native, {sn:'glasses', connectType:'connected'});
  device.statusChanged(native, {...outside, sn:'ring'});
  assert.equal(await device.read(native), 'unknown');
  assert.equal(device.reportedCasePosition, 'unknown');
  device.statusChanged(native, outside);
  assert.equal(await device.read(native), 'available');
  assert.equal(device.reportedCasePosition, 'outside');
});

test('only the current G2 contributes in-flight events, independent of accessory arrival order', async () => {
  const outside = {connectType:'connected', isInCase:false, isCharging:false, isWearing:false};
  const removed = {...outside, sn:'glasses'};
  const closing = {...removed, isInCase:true, isCharging:true};
  const ring = {...outside, sn:'ring'};
  const chargingRing = {...ring, isCharging:true};
  for (const [events, expected] of [
    [[removed,ring], 'available'], [[ring,removed], 'available'],
    [[removed,chargingRing], 'available'], [[chargingRing,removed], 'available'],
    [[removed,{...ring,connectType:'disconnected'}], 'available'],
    [[removed,chargingRing,closing], 'unknown'], [[closing,ring,removed], 'available'],
    [[removed,{...closing,sn:''}], 'unknown'],
    [[removed,...Array.from({length:8}, (_, i) => ({...chargingRing,sn:'accessory-'+i}))], 'available'],
  ] as const) {
    const device = new GlassesAvailability();
    const inside = {model:'g2', sn:'glasses', status:closing};
    const onDesk = {model:'g2', sn:'glasses', status:outside};
    assert.equal(await device.read({callEvenApp:async () => inside}), 'unavailable');
    let finish!: (value: unknown) => void;
    const pending = new Promise(resolve => {finish = resolve;});
    for (const event of events) device.statusChanged({callEvenApp:() => pending}, event);
    assert.equal(await device.read({callEvenApp:async () => onDesk}), expected, JSON.stringify(events));
    finish(onDesk);
    await pending;
  }
});

test('routing observes only an unexpired challenge of one current owner and runtime', async () => {
  const permitted = new Map([['first','session-a'], ['second','session-b']]);
  let now = 100;
  const mac = new G2DeliveryAvailability((owner, session) => permitted.get(owner) === session, () => now, 2500);
  const noPeer = await mac.check();
  assert.equal(noPeer.state(), 'unknown');
  assert.equal(noPeer.owner, undefined);
  mac.observe('first', 'session-a');
  const first = mac.check(), shared = mac.check('first');
  const challenge = mac.challenge('first', 'session-a')!;
  assert.ok(challenge);
  assert.equal(mac.respond('second','session-b',{id: challenge.id, state:'available'}), false);
  assert.equal(mac.respond('first','session-a',{id: challenge.id, state:'available', sn:'fixture'}), false);
  assert.equal(mac.respond('first','session-a',{id: challenge.id, state:'available'}), true);
  const anonymous = await first, paired = await shared;
  assert.equal(anonymous.state(), 'available'); assert.equal(paired.state(), 'available');
  assert.equal(mac.respond('first','session-a',{id: challenge.id, state:'available'}), false);
  mac.observe('second','session-b');
  assert.equal(anonymous.state(), 'unknown');
  assert.equal(paired.state(), 'available');
  const ambiguous = await mac.check();
  assert.equal(ambiguous.state(), 'unknown');
  assert.equal(ambiguous.owner, undefined);
  const replacement = mac.check('first'), old = mac.challenge('first','session-a')!;
  assert.equal(paired.state(), 'unknown');
  permitted.set('first','session-new');
  mac.observe('first','session-new');
  assert.equal(mac.respond('first','session-a',{id: old.id, state:'available'}), false);
  await new Promise<void>(resolve => setImmediate(resolve));
  const recovered = mac.challenge('first', 'session-new');
  assert.ok(recovered && recovered.id !== old.id);
  assert.equal(mac.respond('first','session-new',{id: recovered.id, state:'unavailable'}), true);
  assert.equal((await replacement).state(), 'unavailable');
  const absent = mac.check('first');
  const late = mac.challenge('first','session-new')!;
  now += 2500;
  assert.equal(mac.respond('first','session-new',{id: late.id, state:'available'}), false);
  mac.close(); assert.equal((await absent).state(),'unknown');
  assert.deepEqual((await mac.check()).state(), 'unknown');
  mac.observe('first','session-new'); now += 25_000;
  assert.equal((await mac.check()).state(),'unknown');
});

test('an announcement stays unassigned if another pairing appears during its unanswered check', async t => {
  const mac = new G2DeliveryAvailability(() => true, () => performance.now(), 500, 1000, 1);
  t.after(() => mac.close());
  mac.observe('first', 'phone');
  const waiting = mac.check();
  const challenge = mac.challenge('first', 'phone')!;
  mac.observe('second', 'other-phone');
  assert.ok(mac.respond('first', 'phone', {id: challenge.id, state: 'unknown'}));
  const decision = await waiting;
  assert.equal(decision.state(), 'unknown');
  assert.equal(decision.owner, undefined);
  assert.equal(decision.details().end, 'no_unique_peer');
});

test('a retry that runs out of time during peer validation keeps the last G2 answer', async t => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  t.mock.timers.enable({apis: ['setTimeout']});
  const mac = new G2DeliveryAvailability(() => {
    // The retry starts on time, but checking the current pairing consumes the rest of the hold.
    if (now === 10) now = 101;
    return true;
  }, () => now, 40, 100, 10);
  t.after(() => mac.close());
  let challenges = 0;
  t.after(mac.changes.subscribe(() => { challenges++; }));
  mac.observe('owner', 'phone');
  const pending = mac.check('owner');
  const {id} = mac.challenge('owner', 'phone')!;
  const device = new GlassesAvailability();
  const sample = await device.sample({callEvenApp: async () => ({model: 'g2',
    status: {connectType: 'connected', isInCase: null, isCharging: false, isWearing: false}})});
  assert.equal(sample.state, 'unknown');
  assert.equal(sample.signals.inCase, 'other');
  assert.ok(mac.respond('owner', 'phone', {id, ...sample}));
  await new Promise<void>(resolve => setImmediate(resolve));
  now = 10;
  t.mock.timers.tick(10);
  await new Promise<void>(resolve => setImmediate(resolve));
  t.mock.timers.tick(100);
  const decision = await pending;
  assert.equal(decision.state(), 'unknown');
  assert.equal(decision.details().end, 'deadline');
  assert.equal(challenges, 1);
  assert.equal(decision.details().rechecks, 0);
  assert.equal(decision.details().source, 'companion');
  assert.deepEqual(decision.details().signals, sample.signals);
});

test('a sleeping or older companion cannot prolong the send by holding the long poll', async () => {
  const mac = new G2DeliveryAvailability(() => true, () => performance.now(), 10, 60, 5);
  mac.observe('paired', 'older');
  assert.equal((await mac.check()).state(), 'unknown');
  // A runner stall while the last reading starts can leave its challenge open for
  // a few milliseconds after the check gives up (#507). It cannot extend the send,
  // and it lapses on its own timer, which is due before this one.
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(mac.challenge('paired','older'), undefined);
  mac.close();
});

test('a reading never outlasts the check that started it', async () => {
  // waitMs is far longer than holdMs, so an unclamped reading would still be open.
  const mac = new G2DeliveryAvailability(() => true, () => performance.now(), 1000, 60, 5);
  mac.observe('paired', 'older');
  assert.equal((await mac.check()).state(), 'unknown');
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(mac.challenge('paired','older'), undefined);
  mac.close();
});

test('a reply held in the write queue rechecks the same glasses before choosing a destination', async t => {
  let now = 0;
  const mac = new G2DeliveryAvailability(() => true, () => now);
  t.after(() => mac.close());
  mac.observe('owner', 'phone');
  const first = mac.check('owner');
  const outside = mac.challenge('owner', 'phone')!;
  assert.ok(mac.respond('owner', 'phone', {id: outside.id, state:'available'}));
  const confirmed = await first;
  assert.equal(confirmed.state(), 'available');
  now += 2600; // The first reading expired while an earlier write was in the queue.
  let changed!: () => void;
  const ready = new Promise<void>(resolve => { changed = resolve; });
  const stop = mac.changes.subscribe(changed);
  t.after(stop);
  const pending = commitDelivery(confirmed, action => action(), observation => observation?.state());
  await ready;
  const again = mac.challenge('owner','phone')!;
  assert.notEqual(again.id, outside.id);
  assert.ok(mac.respond('owner','phone',{id: again.id, state:'unavailable'}));
  assert.equal(await pending, 'unavailable');
});

test('a reading keeps the native case inputs without changing the selected destination', async () => {
  const device = new GlassesAvailability();
  const native = (status: Record<string, unknown>, model: unknown = 'g2') => ({callEvenApp: async () => ({model, sn: 'fixture', status})});
  // The reported closed-lid case: an explicit outside flag from a fully charged, idle G2.
  const closed = await device.sample(native({connectType: 'connected', isInCase: false, isCharging: false, isWearing: false, batteryLevel: 100}));
  assert.equal(closed.state, 'available');
  assert.deepEqual({...closed.signals, openMs: 0}, {read: 'ok', device: 'g2', link: 'connected', inCase: 'false', charging: 'false',
    wearing: 'false', battery: '100', events: 0, openMs: 0});
  assert.ok(!Object.hasOwn(closed.signals, 'lastEventMs'));
  assert.doesNotMatch(JSON.stringify(closed.signals), /fixture/);
  const sparse = await device.sample(native({connectType: 'paired', isInCase: 'false', batteryLevel: 55}, 'ring1'));
  assert.equal(sparse.state, 'unknown');
  assert.deepEqual({...sparse.signals, openMs: 0}, {read: 'ok', device: 'other', link: 'other', inCase: 'other', charging: 'absent',
    wearing: 'absent', battery: '20_89', events: 0, openMs: 0});
  device.statusChanged(native({connectType: 'connected', isInCase: true, isCharging: true}), {sn: 'fixture', connectType: 'connected', isInCase: true, isCharging: true});
  const failed = await device.sample({callEvenApp: async () => { throw new Error('Host unavailable'); }});
  assert.equal(failed.state, 'unknown');
  assert.deepEqual(Object.keys(failed.signals).sort(), ['events', 'lastEventMs', 'openMs', 'read']);
  assert.equal(failed.signals.read, 'failed');
  assert.equal(failed.signals.events, 1);
  assert.equal(device.signals('inactive').read, 'inactive');
});

test('the companion sends case inputs only to a Mac that offers to store them', async () => {
  const device = new GlassesAvailability();
  const sent: unknown[] = [];
  const read = () => device.sample({callEvenApp: async () => ({model: 'g2', status: {connectType: 'connected', isInCase: true}})});
  await device.answer({id: 'older-mac'}, read, () => true, async (id, state, signals) => { sent.push({id, state, signals}); });
  await device.answer({id: 'current-mac', signals: 1}, read, () => true, async (id, state, signals) => { sent.push({id, state, signals}); });
  await device.answer({id: 'legacy-read'}, async () => 'unknown', () => true, async (id, state, signals) => { sent.push({id, state, signals}); });
  assert.deepEqual(sent.map(item => (item as {signals?: {inCase?: string}}).signals?.inCase), [undefined, 'true', undefined]);
  assert.deepEqual(sent.map(item => (item as {state: string}).state), ['unavailable', 'unavailable', 'unknown']);

  const mac = new G2DeliveryAvailability(() => true, () => performance.now(), 1000, 1000);
  mac.observe('owner', 'phone');
  const pending = mac.check('owner');
  const challenge = mac.challenge('owner', 'phone')!;
  assert.deepEqual(challenge, {id: challenge.id, signals: 1});
  const signals = {read: 'ok', device: 'g2', link: 'connected', inCase: 'false', charging: 'false', wearing: 'false', battery: '100', events: 0, openMs: 1200};
  assert.equal(mac.respond('owner', 'phone', {id: challenge.id, state: 'available', signals: {...signals, sn: 'fixture'}}), false);
  assert.equal(mac.respond('owner', 'phone', {id: challenge.id, state: 'available', signals: {...signals, inCase: 'maybe'}}), false);
  assert.equal(mac.respond('owner', 'phone', {id: challenge.id, state: 'available', signals: {...signals, openMs: 8 * 24 * 60 * 60 * 1000}}), false);
  assert.equal(mac.respond('owner', 'phone', {id: challenge.id, state: 'available', signals}), true);
  const observation = await pending;
  assert.equal(observation.state(), 'available');
  assert.deepEqual(observation.details().signals, signals);

  const older = mac.check('owner');
  const next = mac.challenge('owner', 'phone')!;
  assert.equal(mac.respond('owner', 'phone', {id: next.id, state: 'unavailable'}), true);
  const legacy = await older;
  assert.equal(legacy.state(), 'unavailable');
  assert.ok(!Object.hasOwn(legacy.details(), 'signals'));
  mac.close();
});
