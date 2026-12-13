import {test, type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, readFileSync, renameSync, mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {HealthContext, healthTool, healthEvent, healthResponseTool, type HealthOptions} from '../server/health/context.ts';
import {healthCheckIn, healthReadSelection, healthUpdateRead, polarHistorySelection} from '../server/health/guidance.ts';
import {contextResponseTool} from '../server/context-response.ts';
import {factorHistoryTool} from '../server/history/factor-tool.ts';
import {healthInterpretationPurpose, healthInterpretationGuidance} from '../server/health/context.ts';
import {LocationHistoryStore} from '../server/history/store.ts';
import {HealthVault} from '../server/health/vault.ts';
import {PolarAPI} from '../server/health/polar.ts';
import {normalize, normalizeProfile, RETENTION} from '../server/health/data.ts';
import {WebhookSender} from '../server/webhook.ts';
import {HealthSharing} from '../src/health-sharing.ts';
import {Bridge} from '../server/bridge.ts';
import {rpc} from '../server/http.ts';
import {SharingActivation} from '../server/sharing-activation.ts';
const NOW=Date.parse('2026-11-14T12:00:00Z');
const settle=()=>new Promise(r=>setImmediate(r));
async function fixture(t:TestContext,enabled=false,activity=false,heartRate=false,phoneTime?:HealthOptions['phoneTime'],healthOwner='owner',sender=new WebhookSender(async()=>({status:204,body:''}))) {
  const dir=mkdtempSync(join(tmpdir(),'health-context-')),path=join(dir,'state.enc'),key=randomBytes(32);let now=NOW,authorized=true;
  const profile=normalizeProfile({height:171,weight:72,birthday:'1992-03-04'},now);
  const observations=normalize('recovery',{recharges:[{date:'2026-11-14',heart_rate_avg:61,breathing_rate_avg:14}]},now);
  if(activity)observations.push(...normalize('activity',[{start_time:'2026-11-14T00:00:00+00:00',daily_activity:123.45,active_duration:'PT2H5M',steps:1000}],now));
  if(heartRate)observations.push(...normalize('heart_rate',[{date:'2026-11-14',heart_rate_samples:Array.from({length:3000},(_,i)=>({sample_time:new Date(i*28*1000).toISOString().slice(11,19),heart_rate:i===2999?150:65}))}],now));
  new HealthVault(path).write(key,{version:1,connection:{clientId:'fixture',clientSecret:'fixture-secret',accessToken:'fixture-token',userId:123,expiresAt:NOW+86400_000},owner:healthOwner,enabled,deletedBefore:0,profileDeleted:false,profile,observations});
  let collect=async()=>({observations,profile});let sent=0,profileCalls=0;const texts:string[]=[];
  const api=new PolarAPI();api.collect=async()=>collect();api.profile=async()=>{profileCalls++;return profile;};api.disconnect=async()=>{};
  const h=new HealthContext(path,{phoneTime,key:async()=>Buffer.from(key),now:()=>now,ownerAuthorized:o=>authorized&&o===healthOwner,ownerRevoked:()=>!authorized,
    announce:async(message,guard)=>{await settle();if(!guard())throw new Error('revoked');sent++;texts.push(message.text);return {stored:true};},api,hosts:['example.com'],sender});
  t.after(()=>{h.close();rmSync(dir,{recursive:true,force:true});});await h.setup({action:'status'});
  return {h,path,key,profile,observations,texts,sent:()=>sent,profileCalls:()=>profileCalls,advance:(ms:number)=>{now+=ms;},revoke:()=>{authorized=false;},collect:(f:typeof collect)=>{collect=f;},control:(action:string)=>h.control({protocol:1,epoch:h.status(healthOwner).healthEpoch,action},healthOwner)};
}
test('OFF is authoritative, consent cannot cross owners, reads expire and revocation blocks responses',async t=>{
  const f=await fixture(t);assert.equal(f.h.read({}).status,'unavailable');
  await assert.rejects(f.h.control({protocol:1,epoch:f.h.status('owner').healthEpoch,action:'enable'},'other'));
  await f.control('enable');await settle();const r=f.h.read({categories:['recovery']});assert.equal(r.status,'available');assert.ok('read_id' in r);
  await f.control('disable');await assert.rejects(f.h.respond({read_id:r.read_id,disposition:'announce',text:'test'}));
  await f.control('enable');await settle();const r2=f.h.read({});assert.ok('read_id' in r2);f.revoke();assert.equal(f.h.read({}).status,'unavailable');await assert.rejects(f.h.respond({read_id:r2.read_id,disposition:'announce',text:'test'}));assert.equal(f.sent(),0);
});

test('interpretation travels through discovery and selected reads without fabricating state or requiring extra categories',async t=>{
 assert.ok(healthTool.description.includes(healthInterpretationPurpose));
 assert.ok(healthTool.description.includes(healthReadSelection));
 for (const tool of [healthTool,factorHistoryTool]) assert.ok(tool.description.includes(polarHistorySelection));
 assert.ok(healthEvent.description.includes(healthInterpretationPurpose));
 assert.match(healthTool.description,/everyday choice.*without a fatigue complaint/);
 assert.match(factorHistoryTool.description,/whole sleep records overlapping/);
 assert.match(healthEvent.description,/decision is still open.*routine sync alone needs no check-in/);
 const f=await fixture(t,true);
 const r=f.h.read({categories:['recovery'],hours:168});assert.ok('observations' in r);
 assert.deepEqual(r.interpretation_guidance,healthInterpretationGuidance);
 assert.match(r.activity_guidance.selection,/everyday plan.*route, timing or options/);
 assert.match(r.interpretation_guidance.engagement,/same goal.*Preserve requested detail and choices/);
 assert.match(r.interpretation_guidance.on_health_update,/Stale evidence alone/);
 assert.deepEqual(r.observations,f.observations);
 assert.equal('inferred_state' in r,false);assert.equal(f.sent(),0);
 const absent=f.h.read({categories:['sleep']});assert.ok('observations' in absent);
 assert.deepEqual(absent.observations,[]);assert.deepEqual(absent.interpretation_guidance,healthInterpretationGuidance);
 await f.control('disable');
 const off=f.h.read({});assert.equal(off.status,'unavailable');
 assert.ok('presentation' in off && off.presentation===healthInterpretationGuidance.presentation);
 assert.equal('read_id' in off,false);
 assert.equal('recovery_metrics' in off,false);
});

test('date-only activity and recovery overlap 24h without using the retention anchor as measurement time',async t=>{
 const f=await fixture(t,true);
 const activity=normalize('activity',[{start_time:'2026-11-14T00:00:00',steps:1000}],NOW);
 f.collect(async()=>({observations:[...f.observations,...activity],profile:f.profile}));
 await f.control('enable');await settle();
 for(const hours of [24,48]) {
  const r=f.h.read({categories:['activity','recovery'],hours});assert.ok('observations' in r);
  assert.deepEqual(r.observations.map(x=>x.category).sort(),['activity','recovery']);
  for(const row of r.observations) {
   assert.equal(row.source_local_date,'2026-11-14');assert.equal(row.measured_at,null);
   assert.equal(row.retention_anchor,Date.parse('2026-11-13T10:00:00Z'));
  }
 }
 const exact=await fixture(t,true,true);
 const short=exact.h.read({categories:['activity'],hours:1});assert.ok('observations' in short);
 assert.deepEqual(short.observations,[]); // Explicit offset keeps instant filtering.
 assert.deepEqual(normalize('activity',[{start_time:'2026-11-07T00:00:00',steps:1}],NOW),[]);
});

test('health events and activation direct combined evidence through the combined response guard',async t=>{
 const f=await fixture(t,true);
 const sender=new WebhookSender(async(_url,raw)=>{
  const event=JSON.parse(raw);return {status:200,body:event.type==='verification'?JSON.stringify({challenge:event.challenge}):'{}'};
 });
 const bridge=new Bridge(f.path+'.bridge',sender,['example.com']);t.after(()=>bridge.close());
 await bridge.subscribe({name:'utterance.created',arguments:{session_id:'personal-g2'},delivery:{mode:'webhook',url:'https://example.com/input',secret:'whsec_'+Buffer.alloc(32,1).toString('base64')}});
 const activation=new SharingActivation(f.h.activationStore,bridge,f.h,()=>NOW,'health');t.after(()=>activation.close());
 await settle();await settle();
 const pending=activation.pending();assert.equal(pending.length,1);
 for(const text of [healthResponseTool.description,contextResponseTool.description]) {
  assert.ok(text.includes(healthCheckIn));
 }
 assert.ok(healthEvent.description.includes(healthUpdateRead));
 assert.deepEqual(Object.keys(healthEvent.payloadSchema.properties).sort(),['changed_categories','session_id','update_id']);
 assert.deepEqual(healthEvent.payloadSchema.required,['session_id','update_id']);
 for(const text of [healthEvent.description,pending[0].text]) {
  assert.match(text,/changed_categories/);
  assert.match(text,/finish without reading data or calling a response tool/);
  assert.match(text,/After a read.*respond_to_context.*activity_id equal to update_id.*silent/);
 }
});

test('Polar acquisition hints target changed categories without exposing measurements or mistaking retrieval for a change', async t=>{
 const events: {session_id:string;update_id:string;changed_categories?:string[]}[]=[];
 const sender=new WebhookSender(async(_url,raw)=>{
  const event=JSON.parse(raw);
  if(event.type==='verification')return {status:200,body:JSON.stringify({challenge:event.challenge})};
  assert.equal(event.name,'health.updated');
  events.push(event.data);
  return {status:202,body:'{}'};
 });
 const f=await fixture(t,true,true,false,undefined,'owner',sender);
 const subscription={name:'health.updated',arguments:{session_id:'personal-g2'},ttlMs:3600_000,
  delivery:{mode:'webhook',url:'https://example.com/changes',secret:'whsec_'+Buffer.alloc(32,1).toString('base64')}};
 await f.h.subscribe(subscription);
 const snapshot=events[0];
 assert.deepEqual(snapshot,{session_id:'personal-g2',update_id:snapshot.update_id});
 const poll=async()=>{
  f.advance(30*60_000);
  await (f.h as unknown as {tick():Promise<void>}).tick();
  await settle();
 };
 const later=new Date(NOW+30*60_000).toISOString();
 const same=f.observations.map(row=>({...row,retrieved_at:later}));
 f.collect(async()=>({observations:same,profile:{...f.profile,retrieved_at:later}}));
 await poll();
 assert.equal(events.length,1);
 const revised=normalize('activity',[{start_time:'2026-11-14T00:00:00+00:00',steps:1200}],NOW);
 const extra=normalize('exercise',[{start_time:'2026-11-14T10:00:00Z',sport:'SWIMMING'}],NOW);
 f.collect(async()=>({observations:[...same,...extra,...revised],profile:f.profile}));
 await f.h.subscribe(subscription);
 await poll();
 assert.deepEqual(events.at(-1),{session_id:'personal-g2',update_id:events.at(-1)!.update_id,changed_categories:['activity','exercise']});
 assert.notEqual(events.at(-1)!.update_id,snapshot.update_id);
 const result=f.h.read({categories:['exercise']});
 assert.ok('observations' in result);
 assert.deepEqual(result.observations,extra);
 await f.h.subscribe(subscription);
 assert.equal('changed_categories' in events.at(-1)!,false);
 const before=events.length;
 f.collect(async()=>({observations:[],profile:{...f.profile,height_cm:180}}));
 await poll();
 assert.equal(events.length,before+1);
 assert.deepEqual(events.at(-1)!.changed_categories,[]);
 await f.control('disable');
 await poll();
 assert.equal(events.length,before+1);
 assert.equal(f.sent(),0);
});

async function missedPolarUpdate(t:TestContext,ttlMs=86400_000) {
 t.mock.timers.enable({apis:['setTimeout']});
 const events:{update_id:string;changed_categories?:string[]}[]=[];
 const callback={status:204 as number|Promise<number>};
 const sender=new WebhookSender(async(_url,raw)=>{
  const event=JSON.parse(raw);
  if(event.type==='verification')return {status:200,body:JSON.stringify({challenge:event.challenge})};
  events.push(event.data);
  return {status:await callback.status,body:''};
 });
 const f=await fixture(t,true,false,false,undefined,'owner',sender);
 const delivery={mode:'webhook',url:'https://example.com/changes'};
 const subscription={name:'health.updated',arguments:{session_id:'personal-g2'}};
 const subscribe=()=>f.h.subscribe({...subscription,ttlMs,delivery:{...delivery,secret:'whsec_'+Buffer.alloc(32,1).toString('base64')}});
 const poll=async(observations:typeof f.observations)=>{
  f.collect(async()=>({observations,profile:f.profile}));
  f.advance(30*60_000);
  await (f.h as unknown as {tick():Promise<void>}).tick();
  await settle();
 };
 const activity=(steps:number)=>normalize('activity',[{start_time:'2026-11-14T00:00:00Z',steps}],NOW);
 const recovery=(rate:number)=>normalize('recovery',{recharges:[{date:'2026-11-14',heart_rate_avg:rate}]},NOW);
 await subscribe();
 callback.status=503;
 await poll(recovery(62));
 for(const delay of [4000,8000]){t.mock.timers.tick(delay);await settle();}
 assert.deepEqual(events.slice(1).map(e=>e.changed_categories),[['recovery'],['recovery'],['recovery']]);
 assert.equal(new Set(events.slice(1).map(e=>e.update_id)).size,1);
 callback.status=202;
 return {f,events,callback,subscribe,poll,activity,recovery,unsubscribe:()=>f.h.unsubscribe({...subscription,delivery})};
}

test('unacknowledged Polar categories follow the next poll or renewal only until delivery or stop',async t=>{
 const {events,callback,subscribe,poll,activity,recovery,unsubscribe}=await missedPolarUpdate(t);
 const missed=events.at(-1)!;
 await subscribe(); // Renew before the next poll. Reuse the original decision ID.
 await settle();
 assert.equal(events.length,5);
 assert.deepEqual(events.at(-1),missed);
 await subscribe();
 assert.equal('changed_categories' in events.at(-1)!,false);
 await poll(activity(1200));
 assert.deepEqual(events.at(-1)!.changed_categories,['activity']);
 callback.status=400;
 await poll(recovery(64));
 callback.status=202;
 await poll(activity(1250));
 assert.deepEqual(events.at(-1)!.changed_categories,['activity','recovery']);
 await poll(activity(1300));
 assert.deepEqual(events.at(-1)!.changed_categories,['activity']);
 let acknowledge!: (status:number)=>void;
 callback.status=new Promise<number>(resolve=>{acknowledge=resolve;});
 await poll(recovery(63));
 callback.status=400;
 await poll(activity(1350));
 acknowledge(200); // This late response belongs to the earlier event.
 await settle();
 await poll(activity(1375));
 assert.deepEqual(events.at(-1)!.changed_categories,['activity','recovery']);
 await unsubscribe();
 callback.status=204;
 await subscribe();
 assert.equal('changed_categories' in events.at(-1)!,false);
 await poll(activity(1400));
 assert.deepEqual(events.at(-1)!.changed_categories,['activity']);
});

for(const transition of ['refresh','expire','disable','delete'] as const) {
 test(`missed Polar hint during ${transition} stays within continuous sharing and reception`,async t=>{
  const {f,events,subscribe,poll,activity}=await missedPolarUpdate(t,transition==='expire'?3600_000:86400_000);
  if(transition==='expire'){
   await poll(activity(900));
   assert.equal(events.length,4);
   await subscribe();
   assert.equal(events.length,5);
   assert.equal('changed_categories' in events.at(-1)!,false);
   assert.match(healthEvent.description,/Without the hint, .*unknown/);
  }else{
   await f.control(transition);await settle();
   if(transition!=='refresh'){
    f.collect(async()=>({observations:[],profile:f.profile}));
    await f.control('enable');await settle();
   }
  }
  await poll(normalize('activity',[{start_time:'2026-11-14T12:45:00Z',steps:1300}],NOW+60*60_000));
  assert.deepEqual(events.at(-1)!.changed_categories,transition==='refresh'?['activity','recovery']:['activity']);
 });
}

test('health decisions follow bounded read retention without losing active retry identity',async t=>{
 const f=await fixture(t,true);let first='',last='';
 for(let i=0;i<45;i++) {
  const r=f.h.read({categories:['recovery'],hours:168});assert.ok('read_id' in r);
  first ||= r.read_id;last=r.read_id;
  await f.h.respond({read_id:r.read_id,disposition:'silent'});
 }
 const decisions=(f.h as unknown as {decisions:Map<string,unknown>}).decisions;
 assert.equal(decisions.size,40);assert.equal(f.h.responseContext(first).previous,undefined);
 f.h.responseContext(first).complete('late',{stored:true});assert.equal(decisions.size,40);
 await assert.rejects(f.h.respond({read_id:first,disposition:'silent'}));
 assert.deepEqual(await f.h.respond({read_id:last,disposition:'silent'}),{disposition:'silent'});
 await assert.rejects(f.h.respond({read_id:last,disposition:'announce',text:'conflicting'}));
 f.advance(5*60_000);f.h.status('owner');assert.equal(decisions.size,0);
 await assert.rejects(f.h.respond({read_id:last,disposition:'silent'}));
 assert.equal(f.sent(),0);
});

test('heart-rate context exposes full-response summaries with bounded detail, legacy scope and existing access guards',async t=>{
 const f=await fixture(t,true,false,true);
 const r=f.h.read({categories:['heart_rate'],hours:168});assert.ok('observations' in r);
 const row=r.observations[0];assert.ok('heart_rate_summary' in row);
 assert.equal(row.heart_rate_summary!.sample_count,3000);assert.equal(row.heart_rate_summary!.max_bpm,150);
 assert.equal(row.samples!.length,96);assert.equal(row.samples!.at(-1)!.value,150);
 assert.equal(row.samples_total,3000);assert.equal(row.samples_reduced,true);assert.deepEqual(row.values,{});
 assert.equal(r.heart_rate_metrics!.utc_offset_minutes,null);assert.equal(r.heart_rate_metrics!.time_basis,'source_device_clock');
 const activity=f.h.read({categories:['activity']});assert.ok('observations' in activity);assert.equal(activity.heart_rate_metrics,undefined);
 // At this time, the date's UTC+14 retention anchor is already 26 hours old.
 // A last-24h read must still include the potentially overlapping device day.
 const recent=f.h.read({categories:['heart_rate'],hours:24});assert.ok('observations' in recent);
 assert.equal(recent.observations.length,1);assert.equal(recent.heart_rate_metrics!.requested_hours,24);
 assert.equal(recent.reference_time,new Date(NOW).toISOString());
 assert.equal(recent.requested_window.start_at,new Date(NOW-24*3600_000).toISOString());
 assert.equal(recent.requested_window.end_at,recent.reference_time);
 assert.equal(recent.requested_window.exact_heart_rate_utc_filter,false);
 // A fresh read advances the conversation reference, never the source clock
 // or retrieval time, and never turns the retention anchor into a measurement.
 f.advance(60_000);
 const later=f.h.read({categories:['heart_rate'],hours:1});assert.ok('observations' in later);
 assert.equal(later.reference_time,new Date(NOW+60_000).toISOString());
 assert.equal(later.requested_window.start_at,new Date(NOW+60_000-3600_000).toISOString());
 assert.equal(later.observations[0].measured_at,null);
 assert.equal(later.observations[0].source_local_date,recent.observations[0].source_local_date);
 assert.equal(later.observations[0].retrieved_at,recent.observations[0].retrieved_at);
 assert.deepEqual(later.observations[0].heart_rate_summary,recent.observations[0].heart_rate_summary);
 await f.control('disable');assert.equal(f.h.read({categories:['heart_rate']}).status,'unavailable');
 await assert.rejects(f.h.respond({read_id:r.read_id,disposition:'announce',text:'old data'}));
 const legacy=f.observations.find(x=>x.category==='heart_rate')!;legacy.values={};legacy.samples=[{time:'00:01:00',value:65},{time:'03:00:00',value:85}];
 await f.control('enable');await settle();
 const old=f.h.read({categories:['heart_rate'],hours:168});assert.ok('observations' in old);
 const oldRow=old.observations[0];assert.ok('heart_rate_summary' in oldRow);
 assert.equal(oldRow.heart_rate_summary!.basis,'legacy_stored_samples');assert.equal(oldRow.heart_rate_summary!.sample_count,2);
 await f.control('delete');assert.equal(f.h.read({categories:['heart_rate']}).status,'unavailable');
 assert.deepEqual((new HealthVault(f.path).read(f.key) as any).observations,[]);
});
test('delete cancels an in-flight fetch; re-enable cannot restore earlier measurements or profile',async t=>{
  const f=await fixture(t);let finish!:(v:{observations:typeof f.observations;profile:typeof f.profile})=>void;
  f.collect(()=>new Promise(r=>{finish=r;}));await f.control('enable');await settle();await f.control('delete');finish({observations:f.observations,profile:f.profile});await settle();
  let disk=new HealthVault(f.path).read(f.key) as any;assert.deepEqual(disk.observations,[]);assert.equal(disk.profile,undefined);assert.equal(disk.enabled,false);
  f.collect(async()=>({observations:f.observations,profile:f.profile}));await f.control('enable');await settle();
  disk=new HealthVault(f.path).read(f.key) as any;assert.deepEqual(disk.observations,[]);assert.equal(disk.profile,undefined);
  await f.control('refresh');await settle();assert.equal(f.profileCalls(),1);assert.equal((f.h.read({profile:true}) as any).profile.weight_kg,72);
});
test('expiry is measurement based, silence and concurrent retries are idempotent',async t=>{
  const f=await fixture(t,true);const r=f.h.read({categories:['recovery']});assert.ok('read_id' in r);
  const p={read_id:r.read_id,disposition:'announce',text:'A useful answer'};
  await Promise.all([f.h.respond(p),f.h.respond(p)]);assert.equal(f.sent(),1);
  await assert.rejects(f.h.respond({...p,text:'Different answer'}));
  const silent=f.h.read({});assert.ok('read_id' in silent);await f.h.respond({read_id:silent.read_id,disposition:'silent'});await assert.rejects(f.h.respond({...p,read_id:silent.read_id}));
  f.advance(RETENTION);assert.equal(f.h.read({}).status,'unavailable');assert.deepEqual((new HealthVault(f.path).read(f.key) as any).observations,[]);
  assert.equal(readFileSync(f.path).includes(Buffer.from('1992-03-04')),false);
});
test('Even does not claim an offline change succeeded or accept replies from a previous target',async()=>{
  let target='a',now=0,finish!:(v:unknown)=>void;
  const ui=new HealthSharing({target:()=>target,now:()=>now,changed:()=>{},api:()=>new Promise(r=>{finish=r;})});
  ui.receive({healthProtocol:1,healthEpoch:'epoch',healthEnabled:true,healthConfigured:true});
  const p=ui.control('disable');target='b';ui.reset();finish({healthProtocol:1,healthEpoch:'epoch',healthEnabled:false});await p;assert.equal(ui.status().supported,false);
  target='a';ui.receive({healthProtocol:1,healthEpoch:'epoch',healthEnabled:true});now=50_000;await ui.control('delete');assert.equal(ui.status().failed,true);assert.equal(ui.status().healthEnabled,undefined);
});

test('unavailable Keychain fails closed without replacing ciphertext; explicit access retry restores it',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'health-locked-')),path=join(dir,'health.enc'),key=randomBytes(32);let locked=true;
 new HealthVault(path).write(key,{version:1,enabled:false,deletedBefore:0,profileDeleted:false,observations:[],profile:normalizeProfile({weight:70,birthday:'1990-02-03'},NOW)});
 const before=readFileSync(path);
 const h=new HealthContext(path,{key:async operation=>{if(operation==='authorize'){locked=false;return;}if(locked)throw new Error('key locked');return Buffer.from(key);},now:()=>NOW,ownerAuthorized:()=>true,ownerRevoked:()=>false,announce:async()=>({}),sender:new WebhookSender(async()=>({status:204,body:''})),hosts:[]});
 t.after(()=>{h.close();rmSync(dir,{recursive:true,force:true});});
 assert.equal((await h.setup({action:'status'})).status,'locked');assert.equal(h.read({profile:true}).status,'unavailable');assert.deepEqual(readFileSync(path),before);
 assert.equal((await h.setup({action:'unlock'})).status,'ready');assert.equal(h.status('owner').healthHasProfile,true);assert.equal(h.read({}).status,'unavailable');
});
test('guard is checked again while a health-derived message waits for delivery',async t=>{
 const f=await fixture(t,true),r=f.h.read({});assert.ok('read_id' in r);
 const response=f.h.respond({read_id:r.read_id,disposition:'announce',text:'A useful answer'});
 const rejection=assert.rejects(response);await f.control('disable');await rejection;assert.equal(f.sent(),0);
});


test('health response preserves conversational attribution without an automatic footer; unused reads can stay silent',async t=>{
 const f=await fixture(t,true),r=f.h.read({categories:['recovery']});assert.ok('read_id' in r);
 const text='Polarのデータでは回復が遅めのようだし、今日は予定に余裕を持たせようか。';
 const response={read_id:r.read_id,disposition:'announce',text};
 await f.h.respond(response);await f.h.respond(response);
 assert.deepEqual(f.texts,[text]);
 const unused=f.h.read({});assert.ok('read_id' in unused);
 await f.h.respond({read_id:unused.read_id,disposition:'silent'});
 assert.deepEqual(f.texts,[text]);
});

test('storage faults remain distinct and recovery leaves sharing off',async t=>{
 const f=await fixture(t,true);
 renameSync(f.path,f.path+'.previous');mkdirSync(f.path);
 await assert.rejects(f.control('disable'),/HEALTH_STORAGE_UNAVAILABLE/);
 assert.equal(f.h.setupStatus().status,'HEALTH_STORAGE_UNAVAILABLE');
 assert.equal(f.h.status('owner').healthStatus,'HEALTH_STORAGE_UNAVAILABLE');
 assert.equal(f.h.read({}).status,'unavailable');
 await assert.rejects(f.h.setup({action:'retry_storage'}),/HEALTH_STORAGE_UNAVAILABLE/);
 rmSync(f.path,{recursive:true});renameSync(f.path+'.previous',f.path);
 assert.equal((await f.h.setup({action:'retry_storage'})).status,'ready');
 assert.equal(f.h.setupStatus().sharing,false);
});
test('routine collection without a profile preserves the latest saved profile',async t=>{
 const f=await fixture(t);f.collect(async()=>({observations:f.observations,profile:undefined as any}));
 await f.control('enable');await settle();
 assert.deepEqual((f.h.read({profile:true}) as any).profile,f.profile);
});

 test('activity context explains goal percentage for existing encrypted provider fields without clamping',async t=>{
 const f=await fixture(t,true,true);
 const r=f.h.read({categories:['activity']});assert.ok('observations' in r);
 assert.equal(r.observations.length,1);
 assert.equal(r.observations[0].values.activity_goal_completion_percent,123.45);
 assert.equal('daily_activity' in r.observations[0].values,false);
 assert.equal(r.observations[0].values.active_duration,'PT2H5M');
 assert.equal(r.activity_metrics?.activity_goal_completion_percent.unit,'%');
 assert.match(r.activity_metrics!.activity_goal_completion_percent.meaning,/daily activity goal/);
 assert.equal((new HealthVault(f.path).read(f.key) as any).observations.find((x:any)=>x.category==='activity').values.daily_activity,123.45);
 const recovery=f.h.read({categories:['recovery']});assert.ok('observations' in recovery);
 assert.equal(recovery.activity_metrics,undefined);
});

test('combined phone clock evidence respects history consent and fences pending health replies',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'health-phone-clock-')),owner='a'.repeat(64);
 let clock=NOW-60_000;
 const history=new LocationHistoryStore(dir,{now:()=>clock,ownerAuthorized:o=>o===owner,announce:async()=>({})});
 t.after(()=>{history.close();rmSync(dir,{recursive:true,force:true});});
 const control=(action:string)=>history.control({protocol:1,epoch:history.status(owner).historyEpoch,action},owner);
 let clockReads=0;
 const f=await fixture(t,true,false,true,(dates,healthOwner)=>{clockReads++;return history.readPhoneTime(dates,healthOwner);},owner);
 const bridge=new Bridge(join(dir,'clock-bridge.json'),new WebhookSender(async()=>{throw Error('unexpected callback');}),[]);
 t.after(()=>bridge.close());
 const call=async(name:string,args:object)=>{const r=await rpc(bridge,{jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}},
   undefined,undefined,history,undefined,undefined,f.h) as any;assert.equal(r.error,undefined);return r.result.structuredContent;};
 const mappings=async(reference:string,selected=false)=>(await call('discover_related_context',{reference,
   from:selected?'get_factor_history.sources.polar.read_id':'get_health_context.read_id'})).capabilities;
 const catalog=await call('discover_related_context',{});
 assert(!JSON.stringify(catalog).includes(owner));
 assert(!JSON.stringify(catalog).includes('2026-11-14'));

 const off=f.h.read({categories:['heart_rate']});assert.ok('phone_time_evidence' in off);
 assert.equal(off.phone_time_evidence?.status,'unavailable');
 assert.deepEqual((await mappings(off.read_id!)).map((m:any)=>m.to),['polar.dated_record']);
 control('enable');clock+=1000;
 history.ingest({latitude:10,longitude:10,accuracy:8,measured_at:new Date(clock).toISOString()},'one',
   {protocol:1,epoch:history.status(owner).historyEpoch,timezone:'Asia/Tokyo',utc_offset_minutes:540},owner);
 const read=f.h.read({categories:['heart_rate']});assert.ok('phone_time_evidence' in read);
 assert.equal(read.phone_time_evidence?.status,'available');
 const count=clockReads;
 const parts=await mappings(read.read_id!);
 assert.deepEqual(parts.map((m:any)=>m.to),['polar.dated_record','polar.phone_clock']);
 assert.equal(clockReads,count);
 assert(!JSON.stringify(parts).includes(read.observations[0].id));
 const page=(await call('get_factor_history',{start_at:'2026-11-14T00:00:00Z',end_at:'2026-11-14T12:00:00Z',fields:{polar:['heart_rate_summary']}})).sources.polar;
 const [dated,phone]=await mappings(page.read_id,true);
 assert(dated.in_result.fields.includes('sources.polar.entries[].source_local_date'));
 assert(phone.in_result.fields.includes('sources.polar.phone_time_evidence.by_source_date[].utc_offset_minutes'));
 assert.equal(page.entries[0].source_local_date,page.phone_time_evidence.by_source_date[0].source_local_date);
 assert.equal(page.phone_time_evidence.by_source_date[0].utc_offset_minutes,540);
 assert.deepEqual(await mappings(page.read_id),[]);
 assert.deepEqual(await mappings(read.read_id!,true),[]);
 assert.equal(read.heart_rate_metrics?.utc_offset_minutes,null);
 assert.equal(read.observations[0].measured_at,null);
 assert.equal(read.observations[0].heart_rate_summary?.first.time,'00:00:00');
 const pending=f.h.respond({read_id:read.read_id,disposition:'announce',text:'Qualified association'});
 const rejected=assert.rejects(pending);await settle();control('disable');await rejected;
 assert.deepEqual(await mappings(read.read_id!),[]);assert.deepEqual(await mappings(page.read_id,true),[]);
 const other=await fixture(t,true,false,true,(dates,healthOwner)=>history.readPhoneTime(dates,healthOwner),'b'.repeat(64));
 control('enable');
 const otherRead=other.h.read({categories:['heart_rate']});
 assert('phone_time_evidence' in otherRead);assert.equal(otherRead.phone_time_evidence?.status,'unavailable');
 assert.equal(f.sent(),0);
 // Health remains usable without history, and old combined receipts stay invalid
 // even after consent is restored.
 await assert.rejects(f.h.respond({read_id:read.read_id,disposition:'announce',text:'stale'}));
 const again=f.h.read({categories:['heart_rate']});assert.ok('read_id' in again);
 control('delete');await assert.rejects(f.h.respond({read_id:again.read_id,disposition:'announce',text:'deleted'}));
 const fresh=f.h.read({categories:['heart_rate']});assert.ok('read_id' in fresh);
 await f.h.respond({read_id:fresh.read_id,disposition:'announce',text:'Source clock only'});
 assert.equal(f.sent(),1);
});

test('activity intensity preserves all five source classes and bounded dated evidence without invented durations',async t=>{
 const f=await fixture(t,true);
 const zones=['SLEEP','SEDENTARY','LIGHT','MODERATE','VIGOROUS'];
 const input=Array.from({length:3000},(_,i)=>({zone:zones[i%5],timestamp:'2026-11-14T'+new Date(i*28_000).toISOString().slice(11,19)}));
 const rows=normalize('activity',[{start_time:'2026-11-14T00:00:00',steps:1000,samples:{activity_zones:{samples:[...input,input[0],{zone:'UNKNOWN',timestamp:input[0].timestamp},{zone:'SLEEP',timestamp:'untrusted string'},{zone:'SLEEP',timestamp:'2026-11-13T12:00:00'}]}}}],NOW);
 assert.equal(rows.length,1);assert.equal(rows[0].values.activity_zone_sample_count,3000);
 for(const zone of zones)assert.equal(rows[0].values['zone_samples_'+zone.toLowerCase()],600);
 assert.equal(rows[0].activity_zone_samples!.length,2500);
 assert.equal(rows[0].activity_zone_samples!.at(-1)!.time,input.at(-1)!.timestamp);
 f.collect(async()=>({observations:rows,profile:f.profile}));await f.control('enable');await settle();
 const r=f.h.read({categories:['activity'],hours:24});assert.ok('observations' in r);
 const row=r.observations[0];assert.equal(row.activity_zone_samples!.length,96);
 assert.equal(row.activity_zone_samples!.at(-1)!.time,input.at(-1)!.timestamp);
 assert.equal(row.values.activity_zone_samples_reduced,true);assert.equal(row.values.activity_zone_sample_count,3000);
 assert.equal(row.activity_zone_coverage?.stored_samples_by_source_hour,undefined);
 assert.equal(row.measured_at,null);assert.match(r.activity_metrics!.intensity.meaning,/not durations/);
 assert.equal(Object.keys(r.activity_metrics!.intensity.zones).length,5);
 assert.ok((new HealthVault(f.path).read(f.key) as any).observations.some((o:any)=>o.activity_zone_samples?.length===2500));
 await f.control('disable');assert.equal(f.h.read({categories:['activity']}).status,'unavailable');
});


test('multi-day intensity reads share one detail budget without reducing daily counts',async t=>{
 const f=await fixture(t,true);
 const rows=['2026-11-12','2026-11-13','2026-11-14'].flatMap(day=>normalize('activity',[{start_time:day+'T00:00:00',samples:{activity_zones:{samples:Array.from({length:120},(_,i)=>({zone:'LIGHT',timestamp:day+'T'+new Date(i*600_000).toISOString().slice(11,19)}))}}}],NOW));
 f.collect(async()=>({observations:rows,profile:f.profile}));await f.control('enable');await settle();
 const r=f.h.read({categories:['activity'],hours:48});assert.ok('observations' in r);assert.equal(r.observations.length,3);
 assert.equal(r.observations.reduce((n,o)=>n+(o.activity_zone_samples?.length??0),0),96);
 for(const row of r.observations){assert.equal(row.values.zone_samples_light,120);assert.equal(row.values.activity_zone_samples_reduced,true);assert.equal(row.activity_zone_samples![0].time.slice(11),'00:00:00');assert.equal(row.activity_zone_samples!.at(-1)!.time.slice(11),'19:50:00');}
});


test('activity-only reads include phone reference access guards without rewriting source times',async t=>{
 let allowed=true,calls=0;
 const f=await fixture(t,true,true,false,(dates,owner)=>{calls++;assert.equal(owner,'owner');assert.ok(dates.includes('2026-11-14'));return {evidence:{status:'unavailable'},allowed:()=>allowed};});
 const read=f.h.read({categories:['activity']});assert.equal(calls,1);
 assert.ok('phone_time_evidence' in read);assert.equal(read.observations?.[0].measured_at,f.observations.find(x=>x.category==='activity')?.measured_at);
 allowed=false;assert.throws(f.h.responseGuard(read.read_id!),/phone-clock evidence/);
});
