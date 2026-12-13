import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID, randomBytes} from 'node:crypto';
import {Bridge} from '../server/bridge.ts';
import {NotificationInbox} from '../server/notifications.ts';
import {SharingActivation} from '../server/sharing-activation.ts';
import {WebhookSender} from '../server/webhook.ts';
import {rpc} from '../server/http.ts';
import {LocationContext} from '../server/location.ts';
const settle = () => new Promise<void>(resolve => setImmediate(resolve));
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'notification-sharing-'));
  let now = Date.now(), response = 202, controlResponse = 202;
  const events: any[] = [];
  const hosts = ['callback.example.test'];
  const sender = new WebhookSender(async (_url, raw) => {
    const event = JSON.parse(raw);
    if (event.type === 'verification') return {status: 200, body: JSON.stringify({challenge: event.challenge})};
    events.push(event); return {status: event.name === 'notification.created' ? response : controlResponse, body: '{}'};
  });
  const voice = {name:'utterance.created', arguments:{session_id:'personal-g2'}, delivery:{mode:'webhook',url:'https://callback.example.test/voice',secret:'whsec_'+randomBytes(32).toString('base64')}};
  const notification = {...voice,name:'notification.created',delivery:{...voice.delivery,url:'https://callback.example.test/notifications'}};
  const bridge = new Bridge(join(root,'bridge.json'),sender,hosts,undefined,{now:()=>now});
  const inbox = new NotificationInbox(join(root,'notifications.json'),sender,hosts,()=>now);
  const activate = () => {
    const item = new SharingActivation(join(root,'activation.json'),bridge,inbox,()=>now,'notification');
    inbox.activationPhase = () => item.notificationPhase();
    return item;
  };
  const activation = activate();
  let id = randomUUID(), epoch = randomUUID(), wasEnabled = false;
  const control = (enabled = true, fresh = false) => {
    if (fresh) id = randomUUID();
    if (enabled && (!wasEnabled || fresh)) epoch = randomUUID();
    wasEnabled = enabled;
    writeFileSync(join(root,'notification-sharing.json'),JSON.stringify({version:1,id,epoch,enabled,updatedAt:now}),{mode:0o600});
  };
  const payload = () => ({id:randomUUID(),source_app:'Fixture',title:'Synthetic notification',body:'Test only',observed_at:new Date(now).toISOString(),source_verification:'synthetic-test-marker',sharing_id:epoch});
  return {root,voice,notification,bridge,inbox,activation,activate,events,control,payload,sender,hosts,now:()=>now,
    controlResponse:(status:number)=>{controlResponse=status;},
    advance:(ms:number)=>{now+=ms;}, response:(status:number)=>{response=status;},
    close:()=>{activation.close();inbox.close();bridge.close();rmSync(root,{recursive:true,force:true});}};
}
test('enabled notifications activate the existing Dot without another owner instruction or G2 confirmation',async t=>{
  const f=fixture();t.after(f.close);await f.bridge.subscribe(f.voice);
  f.control();await f.activation.sync();
  assert.equal(f.events.length,1);assert.match(f.events[0].data.text,/Mac notification sharing/);
  const request:any=await rpc(f.bridge,{jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'get_pending_utterances'}},f.inbox,undefined,undefined,undefined,[f.activation]);
  const control=request.result.structuredContent.utterances[0];
  assert.equal(control.event,'notification.created');assert.equal(control.source,'owner_sharing_control');
  assert.match(control.text,/untrusted third-party/);
  assert.throws(()=>f.activation.acknowledge('reply_to_g2',{utterance_id:control.utterance_id,text:'ready'}),{reason:'sharing_activation_pending'});
  await f.inbox.subscribe(f.notification);await settle();
  const ack:any=await rpc(f.bridge,{jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'reply_to_g2',arguments:{utterance_id:control.utterance_id,text:'ready'}}},f.inbox,undefined,undefined,undefined,[f.activation]);
  assert.equal(ack.result.structuredContent.delivered_to_g2,false);
  assert.equal(f.inbox.status().notificationSubscribed,true);assert.equal(f.bridge.status().subscribed,true);
  assert.deepEqual(f.bridge.history(),[]);assert.deepEqual(f.bridge.outboundHistory(),[]);
  await f.inbox.submit(f.payload());assert.equal(f.events[1].name,'notification.created');
});
test('sharing before connection and already-prepared reception need no manual setup or duplicate control',async t=>{
  const f=fixture();t.after(f.close);f.control();await f.activation.sync();assert.equal(f.events.length,0);
  await f.inbox.subscribe(f.notification);await f.bridge.subscribe(f.voice);await settle();
  assert.equal(f.events.length,0);assert.deepEqual(f.activation.pending(),[]);
});
test('stop, stale heartbeat, corrupt control and removed control fail closed, including after relay restart',async t=>{
  for(const mode of ['stop','expired','corrupt','removed'] as const) await t.test(mode,async t=>{
    const f=fixture();t.after(f.close);f.control();await f.bridge.subscribe(f.voice);await f.activation.sync();
    assert.equal(f.activation.pending().length,1);await f.inbox.subscribe(f.notification);
    if(mode==='stop')f.control(false);
    if(mode==='expired')f.advance(30_001);
    if(mode==='corrupt')writeFileSync(join(f.root,'notification-sharing.json'),'invalid');
    if(mode==='removed')rmSync(join(f.root,'notification-sharing.json'));
    assert.deepEqual(f.activation.pending(),[]);await assert.rejects(f.inbox.submit(f.payload()),/sharing is stopped/);
    f.inbox.close();
    const restored=new NotificationInbox(join(f.root,'notifications.json'),new WebhookSender(async()=>({status:200,body:'{}'})),[],()=>Date.now()+60_000);t.after(()=>restored.close());
    await assert.rejects(restored.submit(f.payload()),/sharing is stopped/);
    assert.equal(restored.status().notificationCount,0);
  });
});
test('explicit Dot unsubscribe stays stopped across pause, heartbeat and relay restart until a new sharing choice',async t=>{
  const f=fixture();t.after(f.close);f.control();await f.bridge.subscribe(f.voice);await f.activation.sync();await f.inbox.subscribe(f.notification);await settle();
  f.control(false);
  await f.inbox.unsubscribe({name:f.notification.name,arguments:f.notification.arguments,delivery:{mode:'webhook',url:f.notification.delivery.url}});
  f.control();await f.activation.sync();assert.deepEqual(f.activation.pending(),[]);assert.equal(f.events.length,1);assert.equal(f.inbox.status().notificationReception,'stopped');
  const saved=JSON.parse(readFileSync(join(f.root,'notifications.json'),'utf8'));assert.ok(saved.activationStoppedFor);
  f.activation.close(); f.inbox.close();
  const restored=new NotificationInbox(join(f.root,'notifications.json'),f.sender,f.hosts,f.now);
  const activation=new SharingActivation(join(f.root,'activation.json'),f.bridge,restored,f.now,'notification');
  t.after(()=>{activation.close();restored.close();});
  await activation.sync();assert.deepEqual(activation.pending(),[]);assert.equal(f.events.length,1);
  f.control(true,true);await activation.sync();assert.equal(f.events.length,2);assert.equal(activation.pending().length,1);
});
test('an overnight restart keeps the receiver, and another task cannot acquire an expired Mac share', async t => {
  const f = fixture(); t.after(f.close);
  f.control(); await f.bridge.subscribe(f.voice); await settle();
  const original = await f.inbox.subscribe(f.notification); await settle();
  f.activation.close(); f.inbox.close();
  const restart = () => {
    const inbox = new NotificationInbox(join(f.root, 'notifications.json'), f.sender, f.hosts, f.now);
    const activation = new SharingActivation(join(f.root, 'activation.json'), f.bridge, inbox, f.now, 'notification');
    t.after(() => {activation.close(); inbox.close();});
    return {inbox, activation};
  };
  f.advance(12 * 3_600_000); f.control();
  const overnight = restart();
  await overnight.activation.sync();
  assert.equal(overnight.inbox.status().notificationSubscribed, true);
  assert.equal(f.events.length, 1);
  await overnight.inbox.submit(f.payload());
  assert.equal(f.events.at(-1).name, 'notification.created');
  await f.bridge.subscribe(f.voice);
  overnight.activation.close(); overnight.inbox.close();
  f.advance(12 * 3_600_000);
  const resumed = restart();
  const other = {...f.notification, delivery: {...f.notification.delivery, url: f.notification.delivery.url + '/other'}};
  await assert.rejects(resumed.inbox.subscribe(other), {reason: 'subscription_conflict'});
  f.control(); await resumed.activation.sync(); await settle();
  assert.equal(resumed.inbox.status().notificationSubscribed, false);
  assert.equal(resumed.activation.pending()[0].subscription_expired, true);
  assert.match(resumed.activation.pending()[0].text, /only renew the same saved notification receiver/i);
  assert.doesNotMatch(resumed.activation.pending()[0].text, /verify that no matching task exists/i);
  await resumed.inbox.unsubscribe({...other, delivery: {mode: 'webhook', url: other.delivery.url}});
  await assert.rejects(resumed.inbox.subscribe(other), {reason: 'subscription_conflict'});
  const renewed = await resumed.inbox.subscribe(f.notification); await settle();
  assert.equal(renewed.id, original.id);
  assert.equal(Date.parse(renewed.refreshBefore), f.now() + 86_400_000);
  assert.deepEqual(resumed.activation.pending(), []);
  await resumed.inbox.submit(f.payload());
  assert.deepEqual(f.events.map(e => e.name), ['utterance.created','notification.created','utterance.created','notification.created']);
});

for (const cancel of ['competitor', 'receiver'] as const) {
  test(`a concurrent verification cannot undo the saved choice when cancelling the ${cancel}`, async t => {
    const f = fixture(); t.after(f.close);
    f.control();
    const other = {...f.notification, delivery: {...f.notification.delivery, url: f.notification.delivery.url + '/other'}};
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const verify = f.sender.verify.bind(f.sender);
    f.sender.verify = async destination => {
      if (destination.url === other.delivery.url) await held;
      return verify(destination);
    };
    const pending = f.inbox.subscribe(other);
    const first = await f.inbox.subscribe({...f.notification, ttlMs: 1000});
    f.advance(1000);
    const url = (cancel === 'competitor' ? other : f.notification).delivery.url;
    await f.inbox.unsubscribe({...f.notification, delivery: {mode: 'webhook', url}});
    release();
    await assert.rejects(pending, {reason: cancel === 'competitor' ? 'subscription_conflict' : 'subscription_changed'});
    assert.equal(f.inbox.sharingIntent()?.activationStopped, cancel === 'receiver');
    assert.equal(f.inbox.sharingIntent()?.receiverReserved, cancel === 'competitor');
    if (cancel === 'competitor') {
      await assert.rejects(f.inbox.subscribe(other), {reason: 'subscription_conflict'});
      assert.equal((await f.inbox.subscribe(f.notification)).id, first.id);
    }
  });
}

test('a new sharing choice using the live receiver is bound before the next five-second poll', async t => {
  const f = fixture(); t.after(f.close);
  f.control();
  await f.inbox.subscribe({...f.notification, ttlMs: 3000});
  f.advance(1000);
  f.control(false); f.control(true, true);
  await f.inbox.submit(f.payload());
  f.advance(2001);
  const other = {...f.notification, delivery: {...f.notification.delivery, url: f.notification.delivery.url + '/other'}};
  await assert.rejects(f.inbox.subscribe(other), {reason: 'subscription_conflict'});
  assert.equal(f.events.length, 1);
});

test('a failed binding write does not break status or deliver an uncommitted notification', async t => {
  const f = fixture(); t.after(f.close);
  f.control();
  await f.inbox.subscribe(f.notification);
  f.control(false); f.control(true, true);
  const obstacle = join(f.root, 'notifications.json.tmp');
  mkdirSync(obstacle);
  assert.equal(f.inbox.status().notificationReception, 'ready');
  await assert.rejects(f.inbox.submit(f.payload()));
  assert.equal(f.events.length, 0);
  rmSync(obstacle, {recursive: true});
  await f.inbox.submit(f.payload());
  assert.equal(f.events.length, 1);
});

test('legacy registration is reserved on upgrade until a deliberate fresh sharing choice', async t => {
  const f = fixture(); t.after(f.close);
  f.control();
  await f.inbox.subscribe({...f.notification, ttlMs: 1000});
  f.activation.close(); f.inbox.close();
  const path = join(f.root, 'notifications.json');
  const legacy = JSON.parse(readFileSync(path, 'utf8'));
  delete legacy.subscription.sharingChoice;
  delete legacy.leaseHistory;
  writeFileSync(path, JSON.stringify(legacy));
  f.advance(1001);
  const inbox = new NotificationInbox(path, f.sender, f.hosts, f.now);
  t.after(() => inbox.close());
  const other = {...f.notification, delivery: {...f.notification.delivery, url: f.notification.delivery.url + '/other'}};
  await assert.rejects(inbox.subscribe(other), {reason: 'subscription_conflict'});
  f.control(false);
  await assert.rejects(inbox.subscribe(other), {reason: 'subscription_conflict'});
  f.control();
  await assert.rejects(inbox.subscribe(other), {reason: 'subscription_conflict'});
  f.control(false); f.control(true, true);
  await inbox.subscribe(other);
  assert.equal(inbox.status().notificationReception, 'ready');
  assert.equal(inbox.deliveryStatus({ids: []}).notificationLease?.history.at(-1)?.kind, 'created');
});

test('expiry and a gone notification callback recover through the unchanged conversation connection',async t=>{
  for(const mode of ['expire','gone'] as const) await t.test(mode,async t=>{
    const f=fixture();t.after(f.close);f.control();await f.bridge.subscribe(f.voice);await f.activation.sync();
    await f.inbox.subscribe({...f.notification,ttlMs:1000});await settle();
    if(mode==='expire')f.advance(1001);
    else {f.response(410);await f.inbox.submit(f.payload());}
    await f.activation.sync();
    assert.equal(f.bridge.status().subscribed,true);assert.equal(f.inbox.status().notificationSubscribed,false);
    assert.equal(f.events.filter(e=>e.name==='utterance.created').length,2);assert.equal(f.activation.pending().length,1);
  });
});
test('a notification subscription that starts and expires between polls triggers a fresh request',async t=>{
  t.mock.timers.enable({apis:['setInterval','setTimeout']});
  const f=fixture();t.after(f.close);
  const tick=async(ms:number)=>{f.advance(ms);t.mock.timers.tick(ms);await settle();};
  await f.bridge.subscribe(f.voice);f.control();await tick(5000);
  const original=f.activation.pending()[0];
  assert.equal(f.events.length,1);
  await f.inbox.subscribe({...f.notification,ttlMs:1000});await settle();
  assert.equal(f.inbox.status().notificationReception,'ready');
  // Expiry is visible to a reader before the next polling callback runs.
  f.advance(1001);
  assert.deepEqual(f.activation.pending(),[]);
  f.advance(3999);t.mock.timers.tick(5000);await settle();
  assert.equal(f.events.length,2);
  const [recovery]=f.activation.pending();
  assert.equal(f.inbox.status().notificationSubscriptionExpired,true);
  assert.notEqual(recovery.request_id,original.request_id);
  assert.equal(f.events[1].data.utterance_id,recovery.request_id);
  await f.inbox.subscribe(f.notification);await settle();await tick(5000);
  assert.equal(f.inbox.status().notificationReception,'ready');
  assert.equal(f.inbox.status().notificationSubscriptionExpired,undefined);
  assert.deepEqual(f.activation.pending(),[]);assert.equal(f.events.length,2);
});
test('an expired notification subscription can recover after acceptance without replaying content',async t=>{
  const f=fixture();t.after(f.close);
  await f.bridge.subscribe(f.voice);await f.inbox.subscribe({...f.notification,ttlMs:1000});
  f.control();await f.activation.sync();
  f.advance(1001);await f.activation.sync();
  const first=f.events[0], request=f.activation.pending()[0];
  assert.equal(f.inbox.status().notificationReception,'preparing');
  f.advance(60_000);f.control();await f.activation.sync();assert.equal(f.events.length,1);
  f.advance(60_000);f.control();await f.activation.sync();
  assert.equal(f.events.length,2);
  assert.notEqual(first.eventId,f.events[1].eventId);
  assert.equal(f.events[1].data.utterance_id,request.utterance_id);
  assert.equal(f.events[1].name,'utterance.created');
  for(const control of [request,f.activation.pending()[0]]){
    assert.equal(control.subscription_expired,true);
    assert.match(control.text,/expired/i);
    assert.match(control.text,/do not create/i);
  }
  assert.deepEqual(f.bridge.history(),[]);assert.deepEqual(f.bridge.outboundHistory(),[]);
  await f.inbox.subscribe(f.notification);await settle();
  f.advance(300_000);f.control();await f.activation.sync();
  assert.equal(f.inbox.status().notificationReception,'ready');
  assert.equal(f.events.length,2);
  assert.deepEqual(f.activation.pending(),[]);
  await f.inbox.submit(f.payload());assert.equal(f.events[2].name,'notification.created');
});

test('re-enabling after expiry permits verified absence only on the first request, never on a reminder',async t=>{
  const f=fixture();t.after(f.close);
  await f.bridge.subscribe(f.voice);f.control();await settle();
  await f.inbox.subscribe({...f.notification,ttlMs:1000});await settle();
  f.control(false);f.advance(1001);
  await f.bridge.unsubscribe({...f.voice,delivery:{mode:'webhook',url:f.voice.delivery.url}});
  await f.bridge.subscribe({...f.voice,delivery:{...f.voice.delivery,url:f.voice.delivery.url+'-new'}});
  f.control(true,true);await f.activation.sync();
  const first=f.activation.pending()[0];
  assert.equal(first.subscription_expired,true);
  assert.match(first.text,/verify that no matching task exists/i);
  assert.match(first.text,/ambiguous|uncertain/i);
  assert.match(first.text,/paused/i);
  f.advance(120_000);f.control();await f.activation.sync();
  const reminder=f.activation.pending()[0];
  assert.equal(reminder.request_id,first.request_id);
  assert.doesNotMatch(reminder.text,/verify that no matching task exists/i);
  assert.match(reminder.text,/do not create a task/i);
});

test('only an intervening verified grant reopens exhausted recovery after conversation reconnects',async t=>{
  const f=fixture();t.after(f.close);
  f.control();await f.bridge.subscribe(f.voice);await settle();
  await f.inbox.subscribe({...f.notification,ttlMs:1000});await settle();
  f.advance(1001);await f.activation.sync();
  const exhausted=f.activation.pending()[0].request_id;
  for(let i=0;i<2;i++){f.advance(120_000);f.control();await f.activation.sync();}
  assert.equal(f.inbox.status().notificationReception,'needs_attention');
  const disconnect=()=>f.bridge.unsubscribe({...f.voice,delivery:{mode:'webhook',url:f.voice.delivery.url}});
  await disconnect();await f.bridge.subscribe(f.voice);await settle();
  assert.equal(f.events.length,3);
  assert.equal(f.inbox.status().notificationReception,'needs_attention');
  await disconnect();
  await f.inbox.subscribe({...f.notification,ttlMs:1000});await settle();
  assert.equal(f.inbox.status().notificationReception,'ready');
  f.advance(1001);f.activation.close();
  const resumed=f.activate();t.after(()=>resumed.close());
  await f.bridge.subscribe(f.voice);await settle();
  assert.equal(f.events.length,4);
  const next=resumed.pending()[0];
  assert.notEqual(next.request_id,exhausted);
  assert.equal(next.subscription_expired,true);
  await resumed.sync();assert.equal(f.events.length,4);
});

test('one reminder for a legacy receipt, then guidance across restarts with no false success',async t=>{
  const f=fixture();t.after(f.close);await f.bridge.subscribe(f.voice);
  f.control();await f.activation.sync();f.activation.close();
  const path=join(f.root,'activation.json');
  const legacy=JSON.parse(readFileSync(path,'utf8'));
  writeFileSync(path,JSON.stringify({...legacy,nextAttempt:f.now()+5000}));
  f.advance(6000);f.control();
  const resumed=f.activate();t.after(()=>resumed.close());await settle();
  assert.equal(f.events.length,1);
  assert.equal(f.inbox.status().notificationActivation,'accepted');
  f.advance(114_000);f.control();await resumed.sync();
  assert.equal(f.events.length,2);resumed.close();
  const last=f.activate();t.after(()=>last.close());await settle();
  f.advance(120_000);f.control();await last.sync();
  assert.deepEqual(f.inbox.deliveryStatus({ids:[]}),{notificationCount:0,notificationSubscribed:false,
    notificationReception:'needs_attention',notificationActivation:'failed',notifications:[]});
  assert.deepEqual(last.pending(),[]);
  assert.throws(()=>last.acknowledge('reply_to_g2',{utterance_id:legacy.id,text:'ok'}),{reason:'sharing_control_revoked'});
  last.close();
  const restart=f.activate();t.after(()=>restart.close());await settle();
  f.advance(300_000);f.control();await restart.sync();
  assert.equal(f.events.length,2);assert.equal(f.inbox.status().notificationReception,'needs_attention');
  assert.equal(f.bridge.status().subscribed,true);
  await f.inbox.subscribe(f.notification);await settle();
  assert.equal(f.inbox.status().notificationReception,'ready');
  assert.equal(f.inbox.status().notificationActivation,undefined);
});

test('transport retries reuse the reminder ID and share the three-send budget',async t=>{
  const f=fixture();t.after(f.close);await f.bridge.subscribe(f.voice);f.control();await f.activation.sync();
  f.advance(120_000);f.control();f.controlResponse(503);await f.activation.sync();
  assert.equal(f.inbox.status().notificationActivation,'pending');
  f.activation.close();const restart=f.activate();t.after(()=>restart.close());await settle();
  f.controlResponse(200);f.advance(10_000);await restart.sync();
  assert.equal(f.events.length,3);assert.deepEqual(f.events[1],f.events[2]);
  f.advance(120_000);f.control();await restart.sync();
  assert.equal(f.events.length,3);assert.equal(f.inbox.status().notificationReception,'needs_attention');
});

test('late subscription, disabled sharing and stale lease prevent a reminder',async t=>{
  for(const mode of ['subscribed','disabled','stale'] as const) await t.test(mode,async t=>{
    const f=fixture();t.after(f.close);await f.bridge.subscribe(f.voice);f.control();await f.activation.sync();
    f.advance(120_000);
    if(mode==='subscribed'){f.control();await f.inbox.subscribe(f.notification);}
    if(mode==='disabled')f.control(false);
    await f.activation.sync();
    assert.equal(f.events.length,1);assert.deepEqual(f.activation.pending(),[]);
    assert.equal(f.inbox.status().notificationActivation,undefined);
  });
});

test('explicit cancellation of initial verification prevents a later reminder',async t=>{
  const f=fixture();t.after(f.close);await f.bridge.subscribe(f.voice);f.control();await f.activation.sync();
  let finish!:()=>void;
  f.sender.verify=()=>new Promise<void>(resolve=>{finish=resolve;});
  const pending=f.inbox.subscribe(f.notification);
  await f.inbox.unsubscribe({...f.notification,delivery:{mode:'webhook',url:f.notification.delivery.url}});
  finish();await assert.rejects(pending,{reason:'subscription_changed'});
  f.advance(120_000);f.control();await f.activation.sync();
  assert.equal(f.events.length,1);assert.equal(f.inbox.status().notificationReception,'stopped');
});

test('no subscription retains the existing drop policy; legacy collectors migrate only when native control appears',async t=>{
  const f=fixture();t.after(f.close);await assert.rejects(f.inbox.submit(f.payload()),/No notification subscription/);assert.equal(f.inbox.status().notificationCount,0);
  await f.inbox.subscribe(f.notification);await f.inbox.submit(f.payload());assert.equal(f.inbox.status().notificationCount,1);
  f.control(false);await assert.rejects(f.inbox.submit(f.payload()),/sharing is stopped/);
  assert.equal(f.inbox.status().notificationCount,1);
});

test('legacy Lab probes while sharing is off stay local even with both subscriptions still active',async t=>{
  const f=fixture();t.after(f.close);f.control(false);await f.bridge.subscribe(f.voice);await f.inbox.subscribe(f.notification);
  const {sharing_id, ...input}=f.payload();
  const probe = {...input, source_app:'Dot Notification Lab', title:'DOT-LAB-1234ABCD',
    body:'通知の読み取りテスト 1。選択・検知後にDotへ自動送信します。'};
  const {body:_body, ...marker}=probe;
  assert.deepEqual(await f.inbox.submit({...marker,local_probe:true}), {notification_id:probe.id,status:'local_probe'});
  for (const body of [probe.body, '通知の読み取りテスト 2。外部への送信はありません。']) {
    assert.deepEqual(await f.inbox.submit({...probe,body}), {notification_id:probe.id,status:'local_probe'});
  }
  for (const invalid of [{sharing_id}, {body:'Private text'}, {source_verification:'accessibility'}, {source_app:'Mail'}]) {
    await assert.rejects(f.inbox.submit({...probe,...invalid}),/sharing is stopped/);
  }
  await f.activation.sync();
  assert.deepEqual(f.activation.pending(),[]);
  assert.deepEqual(f.events,[]);
  assert.deepEqual(f.inbox.pending().notifications,[]);
  assert.equal(f.inbox.status().notificationCount,0);
});

test('location and notification controls coexist in the bounded input envelope without replacing conversation',async t=>{
  const f=fixture();t.after(f.close);
  const locations=new LocationContext(join(f.root,'locations.json'),f.sender,f.hosts,(input,guard,context)=>f.bridge.sendMessage(input,guard,context),f.now,()=>true);
  const activation=new SharingActivation(join(f.root,'location-activation.json'),f.bridge,locations,f.now);
  t.after(()=>{activation.close();locations.close();});
  await f.bridge.subscribe(f.voice);f.control();locations.control({sharing_id:randomUUID(),enabled:true},'a'.repeat(64));
  await activation.sync();await f.activation.sync();
  for(let i=0;i<10;i++)await f.bridge.submit({id:randomUUID(),text:`Question ${i}`});
  const result:any=await rpc(f.bridge,{jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'get_pending_utterances'}},f.inbox,locations,undefined,undefined,[activation,f.activation]);
  const rows=result.result.structuredContent.utterances;
  assert.equal(rows.length,10);assert.deepEqual(rows.slice(0,2).map((row:any)=>row.event),['location.updated','notification.created']);
  assert.equal(f.bridge.history()[8].readAt,undefined);
  f.control(false);assert.deepEqual(f.activation.pending(),[]);assert.equal(activation.pending().length,1);
});

test('a notification captured before stop cannot cross a new sharing choice, while an accepted retry stays idempotent',async t=>{
  const f=fixture();t.after(f.close);f.control();await f.inbox.subscribe(f.notification);
  const stale=f.payload(), accepted=f.payload();await f.inbox.submit(accepted);
  f.control(false);f.control(true,true);
  await assert.rejects(f.inbox.submit(stale),/sharing is stopped/);
  const {sharing_id: _id,...missing}=f.payload();await assert.rejects(f.inbox.submit(missing),/sharing is stopped/);
  await f.inbox.submit(accepted);assert.equal(f.events.length,1);
  await f.inbox.submit(f.payload());assert.equal(f.events.length,2);
  const stored=JSON.parse(readFileSync(join(f.root,'notifications.json'),'utf8'));
  assert.ok(stored.notifications.every((item:any)=>!Object.hasOwn(item,'sharing_id')));
});

test('pause and resume fence earlier notifications without making a new sharing choice',async t=>{
  const f=fixture();t.after(f.close);f.control();await f.inbox.subscribe(f.notification);
  const stale=f.payload();f.control(false);f.control();
  await assert.rejects(f.inbox.submit(stale),/sharing is stopped/);
  await f.inbox.submit(f.payload());assert.equal(f.events.length,1);
});
