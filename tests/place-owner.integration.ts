import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, {type TestContext} from 'node:test';
import { Bridge } from '../server/bridge.ts';
import { DeliveryRouting } from '../server/delivery-routing.ts';
import { deviceServer } from '../server/device.ts';
import { G2DeliveryAvailability } from '../server/g2-availability.ts';
import { bridgeServer, decisionFactorReaders } from '../server/http.ts';
import { NotificationInbox } from '../server/notifications.ts';
import { ConversationState, type ConversationMessage } from '../src/conversation-state.ts';
import { conversationText } from '../src/conversation-display.ts';
import { LocationSharing } from '../src/location-sharing.ts';
import { PairingAuthority } from '../server/pairing-authority.ts';
import { AssertionStore } from '../server/relationships/assertion-store.ts';
import { PlaceAssociations, validatePlace } from '../server/relationships/place-associations.ts';
import { WebhookSender } from '../server/webhook.ts';

const settings = '/api/place-associations';
const label = 'Meeting entrance';
const description = 'The entrance explicitly designated for the meeting.';
const target = {kind:'point', latitude:10, longitude:20};
const relayOrigin = 'https://relay.example.ts.net', appOrigin = 'http://127.0.0.1:56001';
async function listen(server: Server) {
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  return 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
}
async function close(server: Server) {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
}

async function fixture(t: TestContext, legacyQuestion?: string) {
  const directory = mkdtempSync(join(tmpdir(), 'owner-place-http-'));
  let shutdown = async () => {};
  t.after(async()=>{try { await shutdown(); } finally { rmSync(directory,{recursive:true,force:true}); }});
  if (legacyQuestion) writeFileSync(join(directory,'bridge.json'),JSON.stringify({version:1,messages:[
    {id:legacyQuestion,text:'Previous-version question without an owner',reply:'Previous-version answer',status:'replied',createdAt:new Date().toISOString()},
  ]}));
  const tokens = {notification: randomBytes(32).toString('hex'), device: randomBytes(32).toString('hex'), mcp: randomBytes(32).toString('hex')};
  const pairing = new PairingAuthority(join(directory, 'pairing'));
  const pair = () => {
    const session = pairing.exchange(pairing.issue(relayOrigin).code, appOrigin)!;
    const recovered = pairing.recoverRuntime(session.resumeToken!, appOrigin, {action:'claim', id:randomUUID(), expectedGeneration:0});
    assert.equal(recovered.kind,'resumed'); return recovered.credentials;
  };
  const firstRuntime = pair();
  let owner=firstRuntime.token, runtimeChecked:(()=>void)|undefined;
  let other: string | undefined;
  const key = randomBytes(32);
  let now = Date.now(), blocked: Promise<void> | undefined, reached: (() => void) | undefined;
  let release: (() => void) | undefined;
  const start = async () => {
    const notificationReceipts = new Map<string,string>();
    const sender = new WebhookSender(async (_url, body) => {
      const event = JSON.parse(body);
      if (event.type === 'verification') return {status:200,body:JSON.stringify({challenge:event.challenge})};
      if (event.data?.notification_id) notificationReceipts.set(event.data.notification_id, event.data.recipient_receipt);
      if (event.data?.text === 'Queue barrier') { reached?.(); await blocked; }
      return {status:202,body:'{}'};
    });
    const availability = new G2DeliveryAvailability((s,r) => {
      const current=pairing.currentRuntime(s,r);
      runtimeChecked?.();return current;
    }, undefined, 2000, 7000, 20);
    const routing = new DeliveryRouting(join(directory, 'routing'), availability, id => pairing.authorizedSubject(id));
    const bridge = new Bridge(join(directory,'bridge.json'), sender, ['callback.example.test'], undefined, {routing, now:() => now});
    const store = new AssertionStore(directory, {async create(){return {wrapped:'test',key:Buffer.from(key)};}, async open(){return Buffer.from(key);}},
      {namespace:'places',validate:validatePlace,ownerStatus:id=>pairing.subjectStatus(id),now:()=>now});
    const places = new PlaceAssociations(store, undefined, (id, confirming) => bridge.currentDesignationQuestion(id, confirming),
      () => now, candidate => pairing.isSoleAuthorizedSubject(candidate));
    await places.maintain();
    const inbox = new NotificationInbox(join(directory,'notifications.json'),bridge,()=>now);
    const relay = bridgeServer(bridge, tokens, inbox, undefined, undefined, undefined, undefined, undefined, undefined,
      availability, undefined, decisionFactorReaders, places);
    const url = await listen(relay);
    const gateway = deviceServer({token:tokens.device, origin:relayOrigin, pairing, directory,bridgeURL:url,transcribe:async()=>''});
    const device = await listen(gateway);
    const rpc = async (method:string, params:unknown) => {
      const result = await fetch(url+'/mcp',{method:'POST',headers:{Authorization:'Bearer '+tokens.mcp,'Content-Type':'application/json'},
        body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
      assert.equal(result.status,200); return result.json();
    };
    if(!bridge.status().subscribed) {
      const sub = await rpc('events/subscribe',{name:'utterance.created',arguments:{session_id:'personal-g2'},
        delivery:{mode:'webhook',url:'https://callback.example.test/events',secret:'whsec_'+randomBytes(32).toString('base64')}});
      assert(!sub.error);
    }
    const phone = (path:string, input?:unknown, token=owner, extraHeaders:Record<string,string>={}):Promise<{code:number;value:any}> => new Promise((resolve,reject) => {
      const req = request(device+path,{method:input===undefined?'GET':'POST',headers:{Host:'relay.example.ts.net',Origin:appOrigin,
        Authorization:'Bearer '+token,'Content-Type':'application/json','X-G2-Location-Owner':'f'.repeat(64),
        Accept:'application/vnd.dotlink.conversation-history+json',...extraHeaders}},res=>{
        const parts:Buffer[]=[];
        res.on('data',chunk=>parts.push(chunk));res.on('error',reject);
        res.on('end',()=>{const body=Buffer.concat(parts).toString();resolve({code:res.statusCode!,value:body?JSON.parse(body):undefined});});
      });
      req.on('error',reject);req.end(input===undefined?undefined:JSON.stringify(input));
    });
    const tool = async (name:string,args:unknown={}) => {
      const result = await rpc('tools/call',{name,arguments:args}); return result.error??result.result.structuredContent;
    };
    async function notification() {
      const id=randomUUID();
      const epoch=randomUUID();
      writeFileSync(join(directory,'notification-sharing.json'), JSON.stringify({version:1,id:randomUUID(),epoch,updatedAt:now,enabled:true}));
      const result=await fetch(url+'/api/notifications',{method:'POST',headers:{Authorization:'Bearer '+tokens.notification,'Content-Type':'application/json'},
        body:JSON.stringify({id,sharing_id:epoch,source_app:'Fixture Schedule',title:'Synthetic reminder',body:'An unrelated event',
          observed_at:new Date(now).toISOString(),source_verification:'accessibility'})});
      assert.equal(result.status,200);
      assert.ok(notificationReceipts.has(id));
      const source={notification_id:id,recipient_receipt:notificationReceipts.get(id)};
      const read=await tool('get_pending_notifications',source);
      assert.deepEqual(read.notifications.map((n:{notification_id:string})=>n.notification_id),[id]);
      return source;
    }
    return {availability,phone,tool,notification,async stop(){await close(gateway);await close(relay);places.close();}};
  };
  let live = await start();
  shutdown = async()=>{release?.();await live.stop();key.fill(0);};
  const phone = (path:string,input?:unknown,token=owner,headers?:Record<string,string>) => live.phone(path,input,token,headers);
  const tool = (name:string,args:unknown={}) => live.tool(name,args);
  const question = async (text:string,token=owner) => {
    now++;const id=randomUUID();assert.equal((await phone('/api/utterances',{id,text},token)).code,200);return id;
  };
  const propose = (utterance_id:string,latitude=10, purpose=label) => tool('propose_place_association',
    {utterance_id,label:purpose,description,target:{...target,latitude}});
  const current = async () => {const page=await phone(settings);assert.equal(page.code,200);return page.value;};
  const confirm = async (action:'save'|'correct', entry?:{id:string;version:string}) => {
    const page=await current();
    assert.equal(page.proposals.length,1);
    const result=await phone(settings,{action,revision:page.revision,proposal:page.proposals[0].id,...entry});
    assert.equal(result.code,200);return result.value;
  };
  const forget = async (entry:{id:string;version:string}) => {
    now++;const page=await current();const result=await phone(settings,{action:'forget',revision:page.revision,id:entry.id,version:entry.version});
    assert.equal(result.code,200);return result.value;
  };
  const lookup = (utterance_id?:string) => tool('get_saved_places',{query:label,utterance_id});
  const whileAvailable = async (action:()=>Promise<any>, beforeCommit?:()=>Promise<void>, state:'available'|'unavailable'='available') => {
    assert.equal((await phone('/api/updates')).code,200);
    let ready!:()=>void;
    const changed = new Promise<void>(resolve=>{ready=resolve;});
    const off=live.availability.changes.subscribe(ready);
    const result=action();
    try {
      await Promise.race([changed,result.then(value=>{throw Error('No G2 check: '+JSON.stringify(value));})]);
      const challenge=(await phone('/api/updates')).value.availabilityChallenge;
      assert.ok(challenge);
      assert.equal((await phone('/api/g2-availability',{id:challenge.id,state})).code,200);
      await beforeCommit?.();return await result;
    } finally {off();}
  };
  const whileDelivering = (args:unknown, beforeCommit?:()=>Promise<void>) => whileAvailable(()=>tool('respond_to_context',args),beforeCommit);
  return {phone,tool,get owner(){return owner;},whileAvailable,notification:()=>live.notification(),
    storedBridge:()=>JSON.parse(readFileSync(join(directory,'bridge.json'),'utf8')),
    advance:(ms:number)=>{now+=ms;},get other(){return other??=pair().token;},
    nextRuntimeCheck(){return new Promise<void>(resolve=>{runtimeChecked=()=>{runtimeChecked=undefined;resolve();};});},
    replaceRuntime(){
      const fresh=pairing.recoverRuntime(firstRuntime.resumeToken,appOrigin,{action:'claim',id:randomUUID(),expectedGeneration:1});
      assert.equal(fresh.kind,'resumed'); owner=fresh.credentials.token;
    },tokens,question,propose,current,confirm,forget,lookup,whileDelivering,
    async restart(){await live.stop();live=await start();},
    async holdQueue(expectedStatus=200){
      const started=new Promise<void>(resolve=>{reached=resolve;});
      blocked=new Promise<void>(resolve=>{release=resolve;});
      now++;const barrier=phone('/api/utterances',{id:randomUUID(),text:'Queue barrier'});
      await started;
      return async()=>{release!();blocked=undefined;assert.equal((await barrier).code,expectedStatus);};
    }};
}

test('only the authenticated owner can save a new designation; forgetting fences old conversations and confirmations across restart',async t=>{
  const f=await fixture(t);
  assert.equal((await f.phone(settings,undefined,f.tokens.device)).code,401);
  assert.equal((await f.phone(settings,undefined,f.tokens.mcp)).code,401);
  assert((await f.propose(randomUUID())).data?.reason);
  const otherQuestion=await f.question('Remember a different entrance with the same name.',f.other);
  assert.equal((await f.propose(otherQuestion,35)).status,'awaiting_owner_confirmation');
  assert.deepEqual((await f.current()).proposals,[]);
  const freshQuestion=await f.question('Please remember the north entrance.');
  assert.equal((await f.propose(freshQuestion)).status,'awaiting_owner_confirmation');
  const first=await f.current();
  assert.deepEqual(first.entries,[]);
  assert.deepEqual((await f.lookup()).matches,[]);
  const stale={action:'save',revision:first.revision,proposal:first.proposals[0].id};
  assert.notEqual((await f.phone(settings,stale,f.other)).code,200);
  const saved=await f.confirm('save');
  const initialMatch=(await f.lookup(freshQuestion)).matches[0];
  assert.deepEqual(initialMatch.grounds[0].requested_point,{latitude:10,longitude:20});
  assert((await f.tool('respond_to_context',{...initialMatch.response_context.arguments,disposition:'announce',
    utterance_id:otherQuestion,text:'This must not be answered using the first household’s saved place.'})).data?.reason);
  assert.notEqual((await f.phone(settings,undefined,f.other)).code,200);
  const pending=await f.question('Remember another version.');
  assert.equal((await f.propose(pending,11)).status,'awaiting_owner_confirmation');
  const pendingPage=await f.current();
  const oldProposal={action:'save',revision:pendingPage.revision,proposal:pendingPage.proposals[0].id};
  await f.forget(saved.entries[0]);
  assert.deepEqual((await f.lookup()).matches,[]);
  for(const action of [stale,oldProposal]) assert.notEqual((await f.phone(settings,action)).code,200);
  assert((await f.propose(pending,11)).data?.reason);
  await f.restart();
  const messages=(await f.phone('/api/messages')).value;
  assert(messages.some((row:{id:string})=>row.id===freshQuestion));
  assert.deepEqual((await f.current()).entries,[]);
  assert((await f.propose(freshQuestion)).data?.reason);
  assert((await f.propose(pending,11)).data?.reason);
  assert.notEqual((await f.phone(settings,oldProposal)).code,200);
  const recentQuestion=await f.question('Please remember the east entrance from now on.');
  assert.equal((await f.propose(recentQuestion,14)).status,'awaiting_owner_confirmation');
  const again=await f.confirm('save');
  assert.notEqual(again.entries[0].id,saved.entries[0].id);
  assert.equal((await f.lookup(recentQuestion)).matches[0].grounds[0].requested_point.latitude,14);
  await f.propose(await f.question('Remember a separate meeting with the same short name.'),18);
  await f.confirm('save');
  const both=await f.lookup(recentQuestion);
  assert.equal(both.status,'ambiguous');
  assert.deepEqual(both.matches.map((match:{grounds:{requested_point:{latitude:number}}[]})=>match.grounds[0].requested_point.latitude).sort(),[14,18]);
});

test('correction and forgetting fence queued and recent evidence without rewriting the owner’s delivered conversation',async t=>{
  const f=await fixture(t);
  const initial=await f.question('Remember our meeting entrance.');
  await f.propose(initial);
  let saved=await f.confirm('save');
  const historicalReply='We agreed on the original synthetic meeting entrance.';
  const original=(await f.lookup()).matches[0].response_context.arguments;
  assert.equal((await f.whileDelivering({...original,utterance_id:initial,disposition:'announce',text:historicalReply})).stored_for_g2,true);
  for(const action of ['correct','forget'] as const){
    const match=(await f.lookup(await f.question('Which entrance did I designate?'))).matches[0],receipt=match.response_context.arguments;
    const text='Previously delivered synthetic answer before '+action+'.';
    const decision={...receipt,disposition:'announce',activity_id:'meeting/'+action,text};
    assert.equal((await f.whileDelivering(decision)).stored_for_g2,true);
    assert((await f.tool('get_recent_announcements')).messages.some((row:{text:string})=>row.text===text));
    if(action==='correct') await f.propose(await f.question('Please correct our meeting entrance.'),12);
    const entry=saved.entries[0];
    const unblock=await f.holdQueue();
    const queuedText='Queued synthetic answer before '+action+'.';
    const queued=await f.whileDelivering({...decision,activity_id:'queued/'+action,text:queuedText},async()=>{
      try{
        if(action==='correct') saved=await f.confirm('correct',{id:entry.id,version:entry.version});
        else await f.forget(entry);
      }finally{await unblock();}
    });
    assert(queued.data?.reason);
    assert((await f.tool('respond_to_context',{...receipt,disposition:'silent'})).data?.reason);
    assert.deepEqual((await f.tool('get_recent_announcements')).messages,[]);
    const history=(await f.phone('/api/messages')).value;
    assert.equal(history.find((row:{id:string})=>row.id===initial)?.reply,historicalReply);
    assert.equal(history.find((row:{reply?:string})=>row.reply===text)?.historical_only,true);
    assert(!history.some((row:{reply?:string})=>row.reply===queuedText));
    assert(!(await f.phone('/api/messages',undefined,f.other)).value.some((row:{reply?:string})=>row.reply===text));
  }
});

test('an unqualified lookup needs one pairing owner throughout use; a paired question selects only its own household',async t=>{
  const f=await fixture(t);
  const question=await f.question('Remember our meeting entrance.');
  await f.propose(question);
  await f.confirm('save');
  const direct=(await f.lookup()).matches[0], old=direct.response_context.arguments;
  const text='The one household designated the north entrance.';
  assert.equal((await f.whileDelivering({...old,disposition:'announce',activity_id:'entrance/one',text})).stored_for_g2,true);
  const second=await f.question('What is the entrance with that same name?',f.other);
  const unavailable=await f.lookup();
  assert.equal(unavailable.status,'unavailable');
  assert.deepEqual(unavailable.matches,[]);
  assert.deepEqual(await f.lookup(second),unavailable);
  assert.deepEqual(await f.lookup(randomUUID()),unavailable);
  const traverse=(ref:string)=>f.tool('read_related_context',{kind:'saved_place',reference:ref,via:['designated_destination'],
    window:{start_at:'2025-01-01T00:00:00Z',end_at:'2025-01-02T00:00:00Z',known_at:'2025-01-01T00:00:00Z'},fields:['temperature']});
  assert.equal((await traverse(direct.place_ref)).status,'unavailable');
  assert((await f.tool('respond_to_context',{...old,disposition:'silent'})).data?.reason);
  assert.deepEqual((await f.tool('get_recent_announcements')).messages,[]);
  const paired=(await f.lookup(question)).matches[0];
  assert.deepEqual(paired.grounds[0].requested_point,{latitude:10,longitude:20});
  assert.equal((await f.tool('respond_to_context',{...paired.response_context.arguments,disposition:'silent'})).stored_for_g2,false);
  assert.equal((await f.phone('/api/pair/revoke',{},f.other)).code,204);
  assert.equal((await f.lookup()).status,'available');
  assert((await f.tool('respond_to_context',{...old,disposition:'silent'})).data?.reason);
  assert.equal((await traverse(direct.place_ref)).status,'unavailable');
  assert.deepEqual((await f.tool('get_recent_announcements')).messages,[]);
});

const deletion = '/api/conversations/delete';
type TranscriptRow = ConversationMessage & {delete_ref?:string; historical_only?:true; utterance_id?:string};

test('opening a forgotten designation’s answer never announces it again or reauthorizes its use; explicitly deleting the conversation removes its answers', async t=>{
  const f=await fixture(t);
  const otherPlace='Separate auditorium';
  await f.propose(await f.question('Remember the auditorium.'),12,otherPlace);
  await f.confirm('save');
  const question=await f.question('Remember the meeting entrance and tell me where it is.');
  await f.propose(question);
  const panel=await f.confirm('save');
  const entry=panel.entries.find((item:{label:string})=>item.label===label);
  assert.ok(entry);

  const old=(await f.lookup(question)).matches[0];
  const reply='The meeting uses the synthetic northern entrance.';
  const followup='That entrance is the one designated on the ticket.';
  assert.equal((await f.whileDelivering({...old.response_context.arguments,utterance_id:question,disposition:'announce',text:reply})).stored_for_g2,true);
  const receipt=(await f.lookup()).matches[0].response_context.arguments;
  assert.equal((await f.whileDelivering({...receipt,utterance_id:question,disposition:'announce',text:followup})).stored_for_g2,true);
  const historical=(rows:TranscriptRow[])=>rows.filter(row=>row.id===question || row.utterance_id===question);
  const before=historical((await f.phone('/api/messages')).value);
  assert.equal(before.length,2);
  assert(before.every(row=>row.historical_only!==true));
  await f.forget(entry);
  assert.equal((await f.lookup()).status,'empty');
  assert.deepEqual((await f.tool('get_saved_places',{query:otherPlace})).matches[0].grounds[0].requested_point,{latitude:12,longitude:20});

  // This companion had not previously received these two replies. A history poll
  // must let the person browse both, without queuing them for display or speech.
  const rows=historical((await f.phone('/api/updates')).value.messages);
  assert.deepEqual(rows.map(row=>row.reply).sort(),[reply,followup].sort());
  assert(rows.every(row=>row.historical_only===true && row.delete_ref==='question:'+question));
  // Shipped and compact history formats project the same owner-authorized rows.
  const compact=(await f.phone('/api/messages',undefined,f.owner,{Accept:'*/*;h=1,application/vnd.dotlink.chat-handoff+json'})).value;
  assert.deepEqual(historical(compact),rows);
  const even=new ConversationState();
  const mayAnnounce=()=>true;
  const received=even.receive(rows,false,mayAnnounce);
  assert.deepEqual(received.announcements,[]);
  assert.equal(even.unreadCount,0);
  assert.deepEqual(even.flush({allowed:true,hidden:true,mayAnnounce}),{display:false,wake:false});
  for(let index=0;index<rows.length;index++){
    even.navigate(1);
    const selected=even.selectedForDisplay()!;
    even.present(selected.id);
    assert(conversationText(selected).includes(selected.reply!));
  }
  const legacy=historical((await f.phone('/api/messages',undefined,f.owner,{Accept:'application/json'})).value);
  assert.deepEqual(legacy.map(row=>row.reply).sort(),[reply,followup].sort());
  const location=new LocationSharing({automatic:false,storage:()=>({getItem:()=>null,setItem:()=>{}}),
    target:()=>undefined,api:async()=>undefined,changed:()=>{}});
  for(const row of legacy){
    assert.equal(row.delete_ref,undefined);
    assert.equal(row.historical_only,undefined);
    assert.equal(location.acceptsAnnouncement(row),false);
    assert(conversationText(row).includes(row.reply!));
  }
  assert((await f.propose(question)).data?.reason);
  assert((await f.tool('respond_to_context',{...receipt,disposition:'silent'})).data?.reason);
  assert.equal((await f.tool('read_related_context',{kind:'saved_place',reference:old.place_ref,via:['designated_destination'],
    window:{start_at:'2025-01-01T00:00:00Z',end_at:'2025-01-02T00:00:00Z',known_at:'2025-01-01T00:00:00Z'},fields:['temperature']})).status,'unavailable');
  await f.restart();
  const afterRestart=historical((await f.phone('/api/messages')).value);
  assert(afterRestart.every(row=>row.historical_only===true));
  assert.equal(afterRestart.length,2);
  const body={delete_ref:afterRestart.find(row=>row.reply===followup)!.delete_ref};
  const revision=(await f.phone('/api/updates')).value.revision;
  const waiting=f.phone('/api/updates',undefined,f.owner,{'X-G2-Revision':revision});
  assert.deepEqual(await f.phone(deletion,body),{code:200,value:{deleted:true}});
  const changed=(await waiting).value;
  assert.notEqual(changed.revision,revision);
  assert.deepEqual(historical(changed.messages),[]);
  even.receive(changed.messages,true,mayAnnounce);
  assert.equal(even.visible,undefined);
  assert.equal(even.find(question),undefined);
  assert.deepEqual(historical((await f.phone('/api/messages')).value),[]);
  const persisted=JSON.stringify(f.storedBridge());
  for(const text of [reply,followup,'Remember the meeting entrance and tell me where it is.']) assert(!persisted.includes(text));
  assert.deepEqual(await f.phone(deletion,body),{code:200,value:{deleted:true}});
  assert.equal((await f.tool('get_saved_places',{query:otherPlace})).matches.length,1);
});

test('only the current paired owner can erase a group or a standalone message; other conversations, notifications and legacy rows survive retries', async t=>{
  const legacyId=randomUUID();
  const f=await fixture(t,legacyId);
  const qText='An ordinary question to erase.';
  const q=await f.question(qText);
  const initial={utterance_id:q,message_id:randomUUID(),text:'An ordinary first answer.'};
  const next={utterance_id:q,message_id:randomUUID(),text:'A related follow-up.'};
  const standalone={message_id:randomUUID(),text:'An independent announcement.'};
  const send=(args:unknown)=>f.tool('send_message_to_g2',args);
  for(const args of [initial,next,standalone]) assert.equal((await f.whileAvailable(()=>send(args))).stored_for_g2,true);
  const handoff={utterance_id:q,message_id:randomUUID(),text:'An answer continued in the owner chat.'};
  const decision=await f.whileAvailable(()=>send(handoff),undefined,'unavailable');
  assert.equal((await f.tool('claim_owner_chat_delivery',{receipt:decision.receipt})).action,'send_once_in_existing_owner_chat');
  const n=await f.notification();
  assert.equal((await f.whileAvailable(()=>f.tool('announce_notification_to_g2',{...n,text:'Unrelated notification.'}))).stored_for_g2,true);
  const another=await f.question('The other owner’s separate conversation.',f.other);
  const history=async()=> (await f.phone('/api/messages')).value as TranscriptRow[];
  const rows=await history();
  const selected=rows.find(row=>row.reply===next.text);
  const independent=rows.find(row=>row.reply===standalone.text);
  assert.equal(selected?.delete_ref,'question:'+q);
  assert.equal(independent?.delete_ref,'message:'+standalone.message_id);
  const notification=rows.find(row=>row.kind==='notification');
  assert.equal(notification?.reply,'Unrelated notification.');
  assert.equal(notification.delete_ref,undefined);
  assert(rows.some(row=>row.id===legacyId && !row.delete_ref));
  assert(!rows.some(row=>row.id===another));
  const erase={delete_ref:selected!.delete_ref};
  assert.notEqual((await f.phone(deletion,erase,f.other)).code,200);
  assert.equal((await f.phone(deletion,erase,f.tokens.device)).code,401);
  for(const ref of ['question:'+legacyId,'message:'+n.notification_id,notification.id,'question:'+another,'message:'+randomUUID()])
    assert.notEqual((await f.phone(deletion,{delete_ref:ref})).code,200);
  assert.deepEqual(await f.phone(deletion,erase),{code:200,value:{deleted:true}});
  const remaining=await history();
  assert.deepEqual(remaining.map(row=>row.id).sort(),[legacyId,independent!.id,notification.id].sort());
  assert((await f.phone('/api/messages',undefined,f.other)).value.some((row:TranscriptRow)=>row.id===another));
  assert.deepEqual(await f.phone(deletion,{delete_ref:independent!.delete_ref}),{code:200,value:{deleted:true}});
  // A retry must also stay erased beyond the routing lease and process lifetime.
  f.advance(366*24*60*60_000);
  await f.restart();
  assert.notEqual((await f.phone('/api/utterances',{id:q,text:qText})).code,200);
  for(const args of [initial,next,standalone,handoff]) {
    const retry=await send(args);
    assert.ok(retry.data?.reason);
  }
  const claimed=await f.tool('claim_owner_chat_delivery',{receipt:decision.receipt});
  assert.notEqual(claimed.action,'send_once_in_existing_owner_chat');
  assert.equal(claimed.text,undefined);
  assert.deepEqual((await history()).map(row=>row.id).sort(),[legacyId,notification.id].sort());
  assert.deepEqual(await f.phone(deletion,erase),{code:200,value:{deleted:true}});
  const newQuestion=await f.question('A fresh question still reaches this relay.');
  const pending=await f.tool('get_pending_utterances');
  assert(pending.utterances.some((row:{utterance_id:string})=>row.utterance_id===newQuestion));
  assert(!pending.utterances.some((row:{utterance_id:string})=>row.utterance_id===q));
});

test('a runtime replaced while its deletion is waiting cannot remove the conversation', async t=>{
  const f=await fixture(t);
  const q=await f.question('A conversation shared across two installations of the same companion.');
  const row=(await f.phone('/api/messages')).value.find((item:TranscriptRow)=>item.id===q);
  assert.equal(row.delete_ref,'question:'+q);
  const release=await f.holdQueue(401);
  const checked=f.nextRuntimeCheck();
  const old=f.owner;
  const erase={delete_ref:row.delete_ref};
  const waiting=f.phone(deletion,erase,old);
  try {
    await checked;
    f.replaceRuntime();
  } finally {await release();}
  assert.notEqual((await waiting).code,200);
  assert.equal((await f.phone(deletion,erase,old)).code,401);
  assert((await f.phone('/api/messages')).value.some((item:TranscriptRow)=>item.id===q));
  assert.deepEqual(await f.phone(deletion,erase),{code:200,value:{deleted:true}});
});

test('an explicit paired designation or correction is complete in the same conversation',async t=>{
  const f=await fixture(t);
  const purpose='展示の集合口', south='南口', north='北口';
  const text='次から展示の集合口は南口にしてね';
  const instruction=(utterance_id:string,text:string,description:string,operation='save',designation_ref?:string)=>
    f.tool('propose_place_association',{utterance_id,label:purpose,description,target,
      intent:{kind:'instruction',text,operation,designation_ref}});
  const id=await f.question(text);
  assert.equal((await instruction(id,text,south)).status,'saved');
  assert.equal((await instruction(id,text,south)).status,'saved');
  assert.equal((await f.current()).entries.length,1);
  const match=(await f.tool('get_saved_places',{query:purpose})).matches[0];
  const change='展示の集合口は北口に変えて';
  const corrected=await instruction(await f.question(change),change,north,'correct',match.grounds[0].designation_ref);
  assert.equal(corrected.status,'saved');
  const state=await f.current();
  assert.equal(state.entries.length,1);
  assert.equal(state.entries[0].description,north);
  assert.deepEqual(state.proposals,[]);
  assert.equal((await f.phone('/api/updates')).value.placeApproval,undefined);
  const previously=(await f.tool('get_saved_places',{query:purpose})).matches[0].grounds[0];
  const forgetText='展示の集合口はもう忘れてね';
  const forgotten=await f.tool('propose_place_association',{utterance_id:await f.question(forgetText),
    intent:{kind:'instruction',text:forgetText,operation:'forget',designation_ref:previously.designation_ref}});
  assert.equal(forgotten.status,'forgotten');
  assert.deepEqual((await f.current()).entries,[]);
  await f.phone('/api/messages');
  assert.deepEqual((await f.current()).proposals,[]);

});

test('the next natural reply accepts only the offer actually delivered to that paired participant',async t=>{
  const f=await fixture(t);
  const offer='次も南口で待ち合わせにする？', yes='うん、次もここで';
  for(const scenario of ['other owner','different displayed answer','quoted previous offer','two questions','never displayed','old conversation','another topic','declined','accepted'] as const){
    const original=await f.question('今日は南口から行くよ');
    const proposed=await f.tool('propose_place_association',{utterance_id:original,label:'展示の集合口',description:'南口',target,intent:{kind:'offer',text:offer}});
    assert.equal(proposed.status,'ask_in_conversation');
    assert.deepEqual((await f.current()).proposals,[]);
    const alternatives={
      'different displayed answer':'お茶を飲む？',
      'quoted previous offer':'昨日の質問を引用します。\n'+offer,
      'two questions':'次は北口にする？\n'+offer,
    };
    const displayed=scenario in alternatives?alternatives[scenario as keyof typeof alternatives]:offer;
    if(scenario!=='never displayed') await f.whileAvailable(()=>f.tool('reply_to_g2',{utterance_id:original,text:displayed}));
    if(scenario==='old conversation'){
      await f.restart();
      await f.phone('/api/messages');
    }
    if(scenario==='another topic') await f.question('今日の開館時間は？');
    const reply=scenario==='declined'?'今日はここだけでいいよ':yes;
    const answerId=randomUUID();
    const device=scenario==='other owner'?f.other:f.owner;
    assert.equal((await f.phone('/api/utterances',{id:answerId,text:reply,reply_to:original},device)).code,200);
    const decision={proposal:proposed.proposal,utterance_id:answerId,reply,choice:scenario==='declined'?'decline':'accept'};
    const result=await f.tool('resolve_place_reply',decision);
    assert.equal(result.status,scenario==='accepted'?'saved':'conversation_only',scenario);
    assert.equal((await f.current()).entries.length,scenario==='accepted'?1:0,scenario);
    assert.equal((await f.phone('/api/updates')).value.placeApproval,undefined);
    if(scenario==='accepted'){
      assert.equal((await f.tool('resolve_place_reply',decision)).status,'saved');
      assert.equal((await f.current()).entries.length,1);
    }
  }
});

test('the complete prepared weather answer and final place question can be accepted in a reply or a source-guarded follow-up',async t=>{
  const answerText='今日は南口なら26℃。', question='次も南口にする？', purpose='展示会の入口';
  for(const route of ['first reply','guarded follow-up'] as const) await t.test(route,async t=>{
    const f=await fixture(t);
    if(route==='guarded follow-up'){
      await f.propose(await f.question('Remember the meeting entrance.'));
      await f.confirm('save');
    }
    for(const delivery of ['changed temperature','another final question','exact offer'] as const){
      const origin=await f.question('今日は南口から行くよ');
      const proposed=await f.tool('propose_place_association',{utterance_id:origin,label:purpose,description:'南口',target,
        intent:{kind:'offer',text:question,answer_text:answerText}});
      assert.equal(proposed.status,'ask_in_conversation');
      assert.equal(proposed.offer,answerText+'\n'+question);
      const text=delivery==='changed temperature'?proposed.offer.replace('26℃','32℃'):
        delivery==='another final question'?proposed.offer+'\n北口も調べる？':proposed.offer;
      let replyTo:string=origin;
      if(route==='first reply'){
        await f.whileAvailable(()=>f.tool('reply_to_g2',{utterance_id:origin,text}));
      }else{
        await f.whileAvailable(()=>f.tool('reply_to_g2',{utterance_id:origin,text:'展示会への道順を確認したよ。'}));
        const evidence=(await f.lookup()).matches[0].response_context.arguments;
        assert.equal((await f.whileDelivering({...evidence,utterance_id:origin,disposition:'announce',text})).stored_for_g2,true);
        const rows:TranscriptRow[]=(await f.phone('/api/messages')).value;
        const followup=rows.find(row=>row.utterance_id===origin && row.reply===text);
        assert.ok(followup);
        replyTo=followup.id;
      }
      const id=randomUUID(),reply='うん、次もここで';
      assert.equal((await f.phone('/api/utterances',{id,text:reply,reply_to:replyTo})).code,200);
      const result=await f.tool('resolve_place_reply',{proposal:proposed.proposal,utterance_id:id,reply,choice:'accept'});
      assert.equal(result.status,delivery==='exact offer'?'saved':'conversation_only',delivery);
      const saved=(await f.current()).entries.filter((entry:{label:string})=>entry.label===purpose);
      assert.equal(saved.length,delivery==='exact offer'?1:0,delivery);
    }
  });
});

test('a second question or a quoted question cannot prepare a compound place confirmation',async t=>{
  const f=await fixture(t);
  for(const [answerText,question] of [
    ['北口の予報も調べる？','次も南口にする？'],
    ['前回の質問は「','次も南口にする？'],
    ['今日は南口なら26℃。','次も北口？ それとも南口？'],
    ['今日は南口なら26℃。','「次も南口にする？」'],
  ]){
    const origin=await f.question('今日は南口から行くよ');
    const proposed=await f.tool('propose_place_association',{utterance_id:origin,label,description,target,
      intent:{kind:'offer',text:question,answer_text:answerText}});
    assert.notEqual(proposed.status,'ask_in_conversation',question);
    assert.equal(proposed.proposal,undefined);
  }
  assert.deepEqual((await f.current()).entries,[]);
  assert.deepEqual((await f.current()).proposals,[]);
});

test('an unidentified host chat or reopening an old turn cannot persist an association',async t=>{
  const f=await fixture(t);
  const result=await f.tool('propose_place_association',{label,description,target,intent:{kind:'offer',text:'Use this again?'}});
  assert.equal(result.status,'conversation_only');
  assert.deepEqual((await f.current()).entries,[]);
  assert.deepEqual((await f.current()).proposals,[]);
  assert.equal((await f.phone('/api/updates')).value.placeApproval,undefined);
});

test('only the current owner sees a requested fallback and one choice completes or dismisses it',async t=>{
  const f=await fixture(t);
  for(const action of ['dismiss','approve'] as const){
    const original=await f.question('The gallery is a regular stop.');
    const offer='Use the south entrance next time?';
    const {proposal}=await f.tool('propose_place_association',{utterance_id:original,label,description,target,intent:{kind:'offer',text:offer}});
    await f.whileAvailable(()=>f.tool('reply_to_g2',{utterance_id:original,text:offer}));
    const id=randomUUID(),reply='Show me exactly which entrance you mean.';
    assert.equal((await f.phone('/api/utterances',{id,text:reply,reply_to:original})).code,200);
    assert.equal((await f.tool('resolve_place_reply',{proposal,utterance_id:id,reply,choice:'fallback'})).status,'awaiting_owner_choice');
    assert.equal((await f.phone('/api/updates',undefined,f.other)).value.placeApproval,undefined);
    const card=(await f.phone('/api/updates')).value.placeApproval;
    assert.equal(card.description,description);
    assert.equal(card.action,'save');
    const command={action,revision:card.revision,proposal:card.id};
    assert.notEqual((await f.phone(settings,command,f.other)).code,200);
    assert.equal((await f.phone(settings,command)).code,200);
    assert.notEqual((await f.phone(settings,command)).code,200);
    assert.equal((await f.phone('/api/updates')).value.placeApproval,undefined);
    assert.equal((await f.current()).entries.length,action==='approve'?1:0);
  }
});


async function askAboutFutureEntrance(f:Awaited<ReturnType<typeof fixture>>,reply:string,token=f.owner) {
  const question=await f.question('今日は南口から行くよ'), offer='次も南口で集合する？';
  const proposal=await f.tool('propose_place_association',{utterance_id:question,label:'展示会の集合口',description:'南口',target,
    intent:{kind:'offer',text:offer}});
  assert.ok(proposal.proposal);
  await f.whileAvailable(()=>f.tool('reply_to_g2',{utterance_id:question,text:offer}));
  const answer=randomUUID();
  assert.equal((await f.phone('/api/utterances',{id:answer,text:reply,reply_to:question},token)).code,200);
  return {proposal:proposal.proposal,utterance_id:answer,reply};
}
const northEntrance={target:{...target,latitude:17},target_words:'北口',instruction_words:'次から'};

test('the owner can decline the offered place and designate another for the same purpose in that reply',async t=>{
  for(const route of ['redirect','decline then resolve','decline then propose'] as const) await t.test(route,async t=>{
    const f=await fixture(t),answer=await askAboutFutureEntrance(f,'いいえ、次から北口にして');
    const resolve=(choice:string,extra:object={})=>f.tool('resolve_place_reply',{...answer,choice,...extra});
    if(route!=='redirect'){
      assert.equal((await resolve('decline')).status,'conversation_only');
      assert.deepEqual((await f.current()).entries,[]);
      assert.equal((await resolve('accept')).status,'conversation_only');
    }
    assert.equal((await resolve('redirect',{replacement:{...northEntrance,instruction_words:'毎週'}})).status,'conversation_only');
    assert.ok((await resolve('redirect',{replacement:{...northEntrance,target:{kind:'place',place_ref:randomUUID()}}})).data?.reason);
    assert.ok((await resolve('redirect',{replacement:{...northEntrance,target}})).data?.reason);
    const commit=()=>route==='decline then propose'
      ?f.tool('propose_place_association',{utterance_id:answer.utterance_id,target:northEntrance.target,
        intent:{kind:'instruction',text:answer.reply,target_words:'北口',instruction_words:'次から'}})
      :resolve('redirect',{replacement:northEntrance});
    const pair=await Promise.all([commit(),commit()]);
    assert(pair.every(result=>result.status==='saved'),JSON.stringify(pair));
    assert.equal((await commit()).status,'saved');
    const replay=await f.tool('propose_place_association',{utterance_id:answer.utterance_id,label:'展示会の集合口',
      description:'北口',target:northEntrance.target,intent:{kind:'instruction',text:answer.reply,target_words:'北口',instruction_words:'次から'}});
    assert(replay.status==='saved' || replay.data?.reason==='designation_changed');
    const lookup=(await f.tool('get_saved_places',{query:'展示会の集合口'})).matches;
    assert.equal(lookup.length,1);
    assert.equal(lookup[0].grounds.length,1);
    assert.equal(lookup[0].grounds[0].description,'北口');
    assert.deepEqual(lookup[0].grounds[0].requested_point,{latitude:17,longitude:20});
    assert.equal((await f.phone('/api/updates')).value.placeApproval,undefined);
  });
});

test('a refusal, one-time choice, another owner, and a retired offer never confer a different ongoing place',async t=>{
  for(const scenario of ['refused','today','other owner','outdated'] as const) await t.test(scenario,async t=>{
    const f=await fixture(t),text=scenario==='refused'?'いいえ':scenario==='today'?'いや今日は北口':'いいえ、次から北口にして';
    const answer=await askAboutFutureEntrance(f,text,scenario==='other owner'?f.other:f.owner);
    await f.tool('resolve_place_reply',{...answer,choice:'decline'});
    if(scenario==='outdated') await f.question('別の展示について教えて');
    const result=await f.tool('resolve_place_reply',{...answer,choice:'redirect',replacement:northEntrance});
    assert.equal(result.status,'conversation_only');
    if(scenario==='today') {
      const oneOff=await f.tool('resolve_place_reply',{...answer,choice:'redirect',replacement:{...northEntrance,instruction_words:'今日は'}});
      assert.equal(oneOff.status,'conversation_only');
    }
    assert.deepEqual((await f.current()).entries,[]);
    assert.equal((await f.phone('/api/updates')).value.placeApproval,undefined);
  });
});

test('a corrected retry after a rejected or ungrounded standalone call can save exactly once',async t=>{
  const f=await fixture(t),text='展示会の集合口は次から北口にして',id=await f.question(text);
  const valid={utterance_id:id,label:'展示会の集合口',description:'北口',target:northEntrance.target,intent:{kind:'instruction',text}};
  assert.ok((await f.tool('propose_place_association',{...valid,intent:{...valid.intent,operation:'correct',designation_ref:randomUUID()}})).data?.reason);
  assert.equal((await f.tool('propose_place_association',{...valid,description:'西口'})).status,'conversation_only');
  const results=await Promise.all([f.tool('propose_place_association',valid),f.tool('propose_place_association',valid)]);
  assert(results.every(r=>r.status==='saved'));
  assert.equal((await f.current()).entries.length,1);
});

test('assent cannot be reused, but a separate explicit forget instruction in the same reply can be completed',async t=>{
  const f=await fixture(t),prior='旧案内所';
  await f.propose(await f.question('Remember a different meeting point.'),12,prior);
  await f.confirm('save');
  const text='はい。あと、旧案内所を忘れて';
  const answer=await askAboutFutureEntrance(f,text);
  const saved=await f.tool('resolve_place_reply',{...answer,choice:'accept'});
  assert.equal(saved.status,'saved');
  const old=(await f.tool('get_saved_places',{query:prior})).matches[0].grounds[0];
  const instruction={kind:'instruction',text,operation:'forget',purpose_words:prior,designation_ref:old.designation_ref};
  const forget=(extra:object)=>f.tool('propose_place_association',{utterance_id:answer.utterance_id,intent:{...instruction,...extra}});
  assert.equal((await forget({})).status,'conversation_only');
  assert.equal((await forget({instruction_words:'忘れて'})).status,'forgotten');
  assert.equal((await f.tool('get_saved_places',{query:prior})).matches.length,0);
  assert.equal((await f.tool('get_saved_places',{query:'展示会の集合口'})).matches.length,1);
});

test('withdrawing the original source also withdraws the authority to redirect its offer',async t=>{
  const f=await fixture(t);
  await f.propose(await f.question('Remember the source of this temporary suggestion.'));
  await f.confirm('save');
  const original=(await f.current()).entries[0];
  const place=(await f.tool('get_saved_places',{query:label})).matches[0];
  const origin=await f.question('今日は南口から行くよ'),offer='次もここにする？';
  const suggestion=await f.tool('propose_place_association',{utterance_id:origin,label:'集合口',description:'南口',
    target:{kind:'place',place_ref:place.place_ref},intent:{kind:'offer',text:offer}});
  await f.whileAvailable(()=>f.tool('reply_to_g2',{utterance_id:origin,text:offer}));
  const text='いいえ、次から北口にして',id=randomUUID();
  assert.equal((await f.phone('/api/utterances',{id,text,reply_to:origin})).code,200);
  const answer={proposal:suggestion.proposal,utterance_id:id,reply:text};
  await f.tool('resolve_place_reply',{...answer,choice:'decline'});
  const samePoint=await f.tool('resolve_place_reply',{...answer,choice:'redirect',replacement:{...northEntrance,target}});
  assert.notEqual(samePoint.status,'saved');
  assert.equal((await f.current()).entries.length,1);
  await f.forget(original);
  const redirected=await f.tool('resolve_place_reply',{...answer,choice:'redirect',replacement:northEntrance});
  assert.notEqual(redirected.status,'saved');
  assert.deepEqual((await f.current()).entries,[]);
});
