import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';

// Boot the actual relay in a clean process. Call the HTTP handler in memory
// so the test never binds a port or touches a running installation.
const startup = `
  import {Server} from 'node:http';
  import {Readable} from 'node:stream';
  let server;
  Server.prototype.listen = function () { server = this; return this; };
  await import(process.argv[1]);
  const [handle] = server.listeners('request');
  async function post(url, payload, key, method = 'POST') {
    const body = Buffer.from(JSON.stringify(payload));
    const request = Object.assign(Readable.from([body]), {
      url, method, headers:{authorization:'Bearer ' + key.repeat(40)},
    });
    let reply;
    await handle(request, {setHeader() {}, writeHead() {}, end(value) { reply = JSON.parse(value); }});
    return reply;
  }
  const rpc = async (method, params) => (await post('/mcp', {jsonrpc:'2.0', id:1, method, params}, 'a')).result;
  const names = (await rpc('tools/list', {})).tools.map(tool => tool.name);
  const status = (await rpc('tools/call', {name:'get_status', arguments:{}})).structuredContent;
  const native = await post('/api/notifications/status', {ids:[]}, 'c');
  const wrong = await post('/api/notifications/status', {ids:[]}, 'a');
  const device = await post('/api/status', {}, 'b', 'GET');
  console.log(JSON.stringify({names, subscribed:status.subscribed, native, wrong, deviceReception:device.notificationReception}));
  server.emit('close');
`;

for (const state of ['invalid JSON', 'invalid schema', 'unreadable directory', 'dangling symlink', 'first start']) {
  test(`notification storage leaves conversation and other factors available: ${state}`, t => {
    const root = mkdtempSync(join(tmpdir(), 'notification-startup-'));
    t.after(() => rmSync(root, {recursive:true, force:true}));
    const runtime = join(root, '.runtime');
    mkdirSync(runtime);
    for (const [name, value] of [['mcp','a'], ['device','b'], ['notification','c']]) {
      writeFileSync(join(runtime, name + '-key'), value.repeat(40));
    }
    const bridge = join(runtime, 'bridge-state.json');
    const initial = {version:1, subscription:{id:'conversation', url:'https://example.invalid/',
      secret:'fixture', expiresAt:Date.now()+3600000, recipient:randomUUID()},
      messages:[{id:randomUUID(), text:'Retained', createdAt:new Date().toISOString(), status:'replied', reply:'OK'}], outbound:[]};
    writeFileSync(bridge, JSON.stringify(initial));
    const path = join(runtime, 'notification-state.json');
    const invalid = state === 'invalid JSON' ? '{"private-marker":' : '{"version":99,"private-marker":true}';
    if (state === 'unreadable directory') mkdirSync(path);
    else if (state === 'dangling symlink') symlinkSync('missing', path);
    else if (state !== 'first start') writeFileSync(path, invalid);

    const result = spawnSync(process.execPath, ['--input-type=module','--eval',startup,
      new URL('../server/main.ts', import.meta.url).href], {cwd:root, env:{HOME:root}, encoding:'utf8', timeout:15000});
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stderr, /private-marker/);
    const {names, subscribed, native, wrong, deviceReception} = JSON.parse(result.stdout);
    assert.equal(deviceReception, native.notificationReception);
    assert.equal(wrong.error, 'Unauthorized');
    if (state !== 'first start') assert.deepEqual(native, {
      notificationReception:'storage_unavailable', notificationSubscribed:false, notifications:[],
    });
    assert.equal(subscribed, true);
    assert.deepEqual(JSON.parse(readFileSync(bridge, 'utf8')), initial);
    for (const tool of ['get_pending_utterances', 'get_location_context', 'get_health_context']) assert.ok(names.includes(tool), tool);
    for (const tool of ['get_pending_notifications', 'announce_notification_to_g2', 'set_notification_disposition']) {
      assert.equal(names.includes(tool), state === 'first start', tool);
    }
    if (state === 'first start') assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')).notifications, []);
    else if (state === 'unreadable directory') assert.ok(lstatSync(path).isDirectory());
    else if (state === 'dangling symlink') assert.ok(lstatSync(path).isSymbolicLink());
    else assert.equal(readFileSync(path, 'utf8'), invalid);
  });
}
