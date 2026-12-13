// Loaded only in the fresh child process for one review stage. The fixture
// stays on disk so reads, mutations and races are visible to the next stage.
import fs from 'node:fs';
import childProcess from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {pathToFileURL} from 'node:url';

const realExec = childProcess.execFileSync;
const json = value => String(JSON.stringify(value)) + '\n';
function fail(message, status = 1) {
  throw Object.assign(new Error(message), {status});
}

function github(f, args, input) {
  const path = args[1];
  if (args[0] !== 'api' || !path) fail('Unexpected GitHub command');
  if (path === 'graphql') {
    const id = args.find(x => x.startsWith('id=')).slice(3);
    const row = [...f.comments, ...(f.childComments || [])].find(x => x.node_id === id);
    const actor = user => ({__typename:user.type, login:user.login, databaseId:user.id});
    return json({data:{node: row ? {
      id, body:row.body, updatedAt:row.updated_at, lastEditedAt:row.editor ? row.updated_at : null,
      author:actor(row.user), editor:row.editor ? actor(row.editor) : null,
    } : null}});
  }
  const endpoint = path.replace('repos/YusukeIt0/dot-link/', '');
  if (Object.hasOwn(f.responses || {}, endpoint)) return json(f.responses[endpoint]);
  if (args.includes('--input')) {
    const body = JSON.parse(input);
    if (body.body && Buffer.byteLength(body.body) > 65536) fail('comment too large');
    fs.appendFileSync('writes.jsonl', json({path, body}));
    if (path.includes('/labels')) {
      if (f.failLabels) fail('simulated label failure');
      return json({});
    }
    const bot = {id:98765, login:'dotsweeper[bot]', type:'Bot'};
    const row = {
      id:999, node_id:'comment999', updated_at:'2026-10-17', revision_verified:true,
      revision_author:bot, user:bot, body:body.body,
      html_url:'https://github.com/YusukeIt0/dot-link/issues/12#issuecomment-999',
    };
    if (path.endsWith('/comments/999')) f.comments = f.comments.filter(x => x.id !== 999);
    f.comments.push(row);
    fs.writeFileSync('fixture.json', JSON.stringify(f));
    return json(row);
  }
  if (f.failRead && path.includes(f.failRead)) fail('simulated API failure');
  if (args.includes('Accept: application/vnd.github.diff')) {
    if (f.failDiff) fail('simulated diff failure');
    return f.diff;
  }
  if (path.endsWith('/commits/main')) {
    f.mainReads = (f.mainReads || 0) + 1;
    if (f.changeAfterMainReads && f.mainReads > f.changeAfterMainReads) f.main = 'c'.repeat(40);
    fs.writeFileSync('fixture.json', JSON.stringify(f));
    return json({sha:f.main});
  }
  if (path.includes('/commits/')) return json({sha:f.baseSha || f.pr.base.sha});
  if (path.includes('/actions/workflows/claude-review.yml/runs')) {
    return json(f.reviewRuns || {total_count:1, workflow_runs:[{conclusion:null, created_at:new Date().toISOString()}]});
  }
  if (path.includes('/timeline?')) return json([f.timeline || []]);
  if (path.includes('/events?')) return json([f.events || []]);
  if (path.includes('/pulls/') && path.includes('/comments?')) return json([f.inlineComments || []]);
  if (path.includes('/reviews?')) return json([f.reviews || []]);
  if (path.includes('/issues/73/comments?')) return json([f.scopeComments || []]);
  if (path.includes('/comments?')) return json([f.comments]);
  if (path.endsWith('/issues/73')) return json(f.scopeIssue);
  if (path.includes('/issues?')) return json(f.related || []);
  if (path.includes('/actions/runs/') && path.includes('/jobs?')) {
    return json([{jobs:f.reviewJobs || ['intake','review','report'].map(name => ({name,status:'completed',conclusion:'success'}))}]);
  }
  if (path.includes('/actions/runs/')) {
    return json(f.reviewRun || {id:1234,path:'.github/workflows/claude-review.yml',repository:{full_name:'YusukeIt0/dot-link'},status:'completed',conclusion:'success',run_attempt:1});
  }
  if (path.includes('/actions/workflows/ci.yml/runs')) return json({workflow_runs:f.ciRuns || []});
  if (path.includes('/issues/comments/')) return json(f.command);
  if (path.includes('/collaborators/')) return json({permission:f.permission});
  if (path.includes('/files?')) return json([{filename:'src/main.ts'}]);
  if (path.includes('/pulls/')) return json(f.pr);
  f.issueReads = (f.issueReads || 0) + 1;
  const update = f.atIssueRead?.[f.issueReads];
  if (update?.issue) f.issue = {...f.issue,...update.issue};
  if (update?.pr) f.pr = {...f.pr,...update.pr};
  if (update?.newOwner) {
    f.comments = f.comments.map(x => ({...x, body:x.body.replace(/dot-link-review-owner:[0-9:]+/, 'dot-link-review-owner:'+update.newOwner)}));
  }
  fs.writeFileSync('fixture.json', JSON.stringify(f));
  return json(f.issue);
}

function git(f, args, options) {
  fs.appendFileSync('git.jsonl', JSON.stringify(args) + '\n');
  const publicSource = 'https://github.com/YusukeIt0/dot-link.git';
  if (args.includes('fetch')) {
    if (f.failFetch) fail('simulated fetch failure');
    if (!args.includes(publicSource)) return '';
  }
  if (f.gitDirectory) {
    // Keep the real merge and history checks local. Strip the fixture PATH
    // entry before executing git, just as the standalone shim does.
    const local = args.map(arg => arg === publicSource ? pathToFileURL(f.gitDirectory).href : arg);
    return realExec('git', local, {
      ...options, cwd: f.gitDirectory,
      env: {...process.env, PATH: process.env.PATH.split(':').slice(1).join(':')},
    });
  }
  if (args[0] === 'diff') return f.baseDiff || '';
  fail('Unexpected Git command', 2);
}

function command(file, args, options = {}) {
  const f = JSON.parse(fs.readFileSync('fixture.json'));
  // Keep synthetic Git output on a real pipe. In particular Node must
  // generate ENOBUFS for an oversized parent diff, just as in the workflow.
  if (!cli && file === 'git' && !f.gitDirectory) return realExec(file, args, options);
  const data = file === 'gh' ? github(f, args, options.input) : git(f, args, options);
  if (cli) return data;
  const bytes = Buffer.from(data);
  if (bytes.length > (options.maxBuffer ?? 1024 * 1024)) {
    throw Object.assign(new Error('Command output too large'), {code:'ENOBUFS'});
  }
  return options.encoding ? bytes.toString(options.encoding) : bytes;
}

// Keep a CLI path for the end-to-end smoke test and as a fallback for
// commands which do not use execFileSync. Never contact the real GitHub CLI.
const cli = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (cli) {
  const [file, ...args] = process.argv.slice(2);
  try {
    process.stdout.write(command(file, args, {input: args.includes('--input') ? fs.readFileSync(0, 'utf8') : undefined}));
  } catch (error) {
    console.error(error.message);
    process.exitCode = error.status || 1;
  }
} else {
  childProcess.execFileSync = (file, args, options) => file === 'gh' || file === 'git'
    ? command(file, args, options) : realExec(file, args, options);
  syncBuiltinESMExports();
}
