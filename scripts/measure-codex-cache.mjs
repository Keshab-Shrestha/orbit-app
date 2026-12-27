#!/usr/bin/env node
// Six short, live requests in disposable state. Never opens or modifies an existing chat.
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, writeFile, rm, copyFile, chmod } from 'node:fs/promises';
import { tmpdir, homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { turnUsageDelta } from './lib/codex-cache-usage.mjs';
import { buildCodexAdditionalContext } from '../sidecar/src/provider/CodexDeveloperInstructions.ts';

const { values } = parseArgs({ options: {
  model: { type: 'string' }, effort: { type: 'string', default: 'medium' },
  'mcp-inventory': { type: 'string' },
  output: { type: 'string' }, 'auth-home': { type: 'string', default: process.env.CODEX_HOME ?? join(homedir(), '.codex') },
  codex: { type: 'string', default: 'codex' }, help: { type: 'boolean', default: false },
} });
if (values.help) {
  console.log('node --experimental-strip-types scripts/measure-codex-cache.mjs --model NAME --effort LEVEL --output REPORT.json [--mcp-inventory SCHEMAS.json]\nSends six short live requests using copied ChatGPT auth in temporary state. No MCP tools or personal config; aborts on unexpected tool activity.');
  process.exit(0);
}
if (!values.model || !values.output) throw new Error('--model and --output are required. This command sends six live model requests.');
if (!['none','minimal','low','medium','high','xhigh','max'].includes(values.effort)) throw new Error('Unsupported reasoning effort.');
const target = resolve(values.output);
const inventory = values['mcp-inventory'] ? JSON.parse(await readFile(resolve(values['mcp-inventory']), 'utf8')) : null;
let mcpFixture;
const authPath = join(resolve(values['auth-home']), 'auth.json');
const auth = JSON.parse(await readFile(authPath, 'utf8'));
if (auth.auth_mode !== 'chatgpt' || !auth.tokens) throw new Error('This fixture requires existing ChatGPT authentication; it does not use API keys.');
const version = spawnSync(values.codex, ['--version'], { encoding:'utf8' });
if (version.status !== 0) throw new Error('Cannot run the selected Codex executable.');
const root = await mkdtemp(join(tmpdir(), 'orbit-codex-cache-'));
const home = join(root, 'codex-home'), workspace = join(root, 'workspace'), userHome = join(root, 'user-home');
try {
  await chmod(root, 0o700);
  for (const path of [home,workspace,userHome]) await mkdir(path, { mode: 0o700 });
  await copyFile(authPath, join(home, 'auth.json'));
  await chmod(join(home, 'auth.json'), 0o600);
} catch {
  await rm(root, { recursive:true, force:true });
  throw new Error('Could not prepare isolated fixture state.');
}
const config = {
  'analytics.enabled': false, 'cli_auth_credentials_store': 'file',
  'history.persistence': 'none', 'web_search': 'disabled',
  'features.plugins': false, 'features.remote_plugin': false, 'features.apps': false,
  'features.browser_use': false, 'features.computer_use': false, 'features.view_image': false,
  'features.js_repl': false, 'features.code_mode': false, 'features.multi_agent': false,
  'features.shell_tool': false, 'features.unified_exec': false, 'features.memories': false,
};
const args = ['app-server', '--stdio'];
for (const [key,value] of Object.entries(config)) args.push('-c', `${key}=${JSON.stringify(value)}`);
const environment = { HOME:userHome, CODEX_HOME:home, PATH:process.env.PATH, TMPDIR:tmpdir(), LANG:'en_US.UTF-8' };
for (const key of ['HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','NO_PROXY','SSL_CERT_FILE','SSL_CERT_DIR']) {
  if (process.env[key]) environment[key] = process.env[key];
}
const child = spawn(values.codex, args, { cwd:workspace, env:environment, stdio:['pipe','pipe','pipe'] });
// Drain diagnostics without copying paths, prompts or credentials into a report.
let diagnosticBytes = 0;
child.stderr.on('data', (buffer) => { diagnosticBytes += buffer.length; });
const pending = new Map(), events = [], waiters = new Set();
let nextId = 1, closed = false, failure;
const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
const abortPending = (reason) => {
  for (const { reject, timer } of pending.values()) { clearTimeout(timer); reject(reason); }
  pending.clear();
  for (const wake of waiters) wake();
};
child.stdin.on('error', () => { failure = new Error('Codex input stream closed.'); abortPending(failure); });
const interrupted = () => { failure = new Error('Measurement interrupted.'); child.kill('SIGTERM'); abortPending(failure); };
process.once('SIGINT', interrupted);
process.once('SIGTERM', interrupted);
child.on('error', () => { failure = new Error('Codex could not start.'); closed = true; abortPending(failure); });
child.on('exit', (code) => { closed = true; failure ??= new Error(`Codex exited (${code}).`); abortPending(failure); });
const rpc = (method,params) => new Promise((resolveRequest,reject) => {
  if (closed) return reject(failure);
  const id=nextId++;
  const timer=setTimeout(() => { pending.delete(id); reject(new Error(`RPC timeout: ${method}`)); },120_000);
  pending.set(id,{resolve:resolveRequest,reject,timer}); send({id,method,params});
});
const lines=createInterface({input:child.stdout});
lines.on('line', (line) => {
  let message; try { message=JSON.parse(line); } catch { return; }
  if (message.id !== undefined && !message.method) {
    const request=pending.get(message.id); if (!request) return;
    clearTimeout(request.timer); pending.delete(message.id);
    if (message.error) request.reject(new Error(`Codex RPC error ${message.error.code ?? 'unknown'} (method details omitted).`));
    else request.resolve(message.result);
    return;
  }
  if (message.id !== undefined && message.method) {
    // No automatic approvals, tool calls or credential requests in a token fixture.
    send({id:message.id,error:{code:-32601,message:'Fixture refuses all server requests.'}});
    failure=new Error(`Unexpected server request: ${message.method}`);
    for (const wake of waiters) wake();
    return;
  }
  const {method,params}=message;
  if (method === 'thread/tokenUsage/updated' || method === 'turn/completed' || method === 'error' || method === 'item/started' || method === 'item/completed') {
    // Only token counters, lifecycle, model metadata and the tiny fixture answer are retained in memory.
    events.push({method,params});
    for (const wake of waiters) wake();
  }
});
const until = async (predicate, after) => {
  const deadline=Date.now()+120_000;
  for (;;) {
    if (failure) throw failure;
    const event=events.slice(after).find(predicate); if (event) return event;
    if (closed) throw failure;
    if (Date.now()>=deadline) throw new Error('Turn completion timed out.');
    await new Promise((wake) => {
      const timer=setTimeout(done,Math.min(500,deadline-Date.now()));
      function done() { clearTimeout(timer); waiters.delete(done); wake(); }
      waiters.add(done);
    });
  }
};
const report={formatVersion:1, recordedAt:new Date().toISOString(), cliVersion:version.stdout.trim(), model:values.model, effort:values.effort,
  authentication:'chatgpt', scope:inventory?'Actual Orbit MCP schema fixture: full versus deferred; personal config excluded':'Isolated native Codex versus Orbit additionalContext; no MCP schemas or personal config',
  limits:{maxRequestedTurns:6,mcpToolsEnabled:inventory!==null,shellToolsEnabled:false,subagentsEnabled:false,automaticApprovals:false},
  caveats:['A first turn is not guaranteed to be cache-cold.','API cache savings do not establish ChatGPT subscription-quota savings.','No automatic retries by this script; provider-internal retries may be opaque.'], variants:[],status:'running'};
const persist=() => writeFile(target,`${JSON.stringify(report,null,2)}\n`,{mode:0o600});
try {
  await rpc('initialize',{clientInfo:{name:'orbit-cache-measure',title:'Orbit cache fixture',version:'1.0.0'},capabilities:{experimentalApi:true}});
  send({method:'initialized',params:{}});
  if (inventory) {
    const { createToolMeasurementFixture } = await import('../sidecar/scripts/mcp-tool-measurement-fixture.mjs');
    mcpFixture = await createToolMeasurementFixture(inventory, { onToolCall: () => { failure = new Error('Unexpected MCP tool call in a no-tool workload.'); child.kill('SIGTERM'); abortPending(failure); } });
    report.mcpInventory = { scope:inventory.scope, fullTools:inventory.full.length, deferredTools:inventory.deferred.length,
      fullJsonBytes:Buffer.byteLength(JSON.stringify(inventory.full)), deferredJsonBytes:Buffer.byteLength(JSON.stringify(inventory.deferred)),
      fullSha256:createHash("sha256").update(JSON.stringify(inventory.full)).digest("hex"),
      deferredSha256:createHash("sha256").update(JSON.stringify(inventory.deferred)).digest("hex") };
  }
  for (const name of inventory ? ['mcp-full','mcp-deferred'] : ['native','orbit-context']) {
    const threadConfig = inventory ? { ...config, mcp_optional_startup_grace_ms:10000,
      mcp_servers:{ orbit:{url:mcpFixture.endpoint(name),tool_timeout_sec:30,http_headers:{Authorization:mcpFixture.authorization,...(name==='mcp-deferred'?{'orbit-tool-exposure':'deferred'}:{})},disabled_tools:['orbit_thread_wait']},
        'orbit-direct':{url:mcpFixture.endpoint(name),tool_timeout_sec:30,http_headers:{Authorization:mcpFixture.authorization},enabled_tools:['orbit_thread_wait'],omit_tools_from:['code_mode','deferred']} } } : config;
    const thread=await rpc('thread/start',{model:values.model,cwd:workspace,ephemeral:true,sandbox:'read-only',approvalPolicy:'untrusted',environments:[],config:threadConfig});
    if (thread.model !== values.model) throw new Error('Codex did not select the requested model; comparison stopped.');
    const variant={name,actualModel:thread.model,turns:[]}; report.variants.push(variant);
    if (inventory) {
      const status=await rpc('mcpServerStatus/list',{threadId:thread.thread.id,detail:'toolsAndAuthOnly',limit:100});
      const main=status.data.find(server=>server.name==='orbit'), direct=status.data.find(server=>server.name==='orbit-direct');
      const expected=name==='mcp-deferred'?inventory.deferred.filter(t=>t.name!=='orbit_thread_wait'):inventory.full.filter(t=>t.name!=='orbit_thread_wait');
      const actual=Object.keys(main?.tools??{}).sort(), expectedNames=expected.map(t=>t.name).sort();
      if (JSON.stringify(actual)!==JSON.stringify(expectedNames)||Object.keys(direct?.tools??{}).join(',')!=='orbit_thread_wait') throw new Error('Codex MCP inventory does not match the intended exposure. No measurement turn sent.');
      variant.clientInventory={orbit:actual.length,orbitDirect:Object.keys(direct.tools).length,verified:true};
      await persist();
    }
    let previousTotal={};
    for (let index=0;index<3;index++) {
      const after=events.length, started=performance.now();
      const params={threadId:thread.thread.id,model:values.model,effort:values.effort,cwd:workspace,approvalPolicy:'untrusted',sandboxPolicy:{type:'readOnly'},environments:[],
        input:[{type:'text',text:'Reply with exactly OK. Do not use any tools.',text_elements:[]}],
        ...(name==='orbit-context'||inventory?{additionalContext:buildCodexAdditionalContext({model:values.model,reasoningEffort:values.effort},{browser:inventory!==null,device:inventory!==null})}:{}),};
      const result=await rpc('turn/start',params), turnId=result.turn.id;
      const completed=await until((event)=>event.method==='turn/completed' && event.params.threadId===thread.thread.id && event.params.turn.id===turnId,after);
      const relevant=events.slice(after).filter((event)=>event.params?.threadId===thread.thread.id);
      const toolAttempts=relevant.filter((event)=>event.method==='item/started' && !['userMessage','agentMessage','reasoning','plan'].includes(event.params.item?.type));
      if (toolAttempts.length) throw new Error('Unexpected tool attempt; comparison stopped.');
      const usageEvents=relevant.filter((event)=>event.method==='thread/tokenUsage/updated' && event.params.turnId===turnId);
      const usage=usageEvents.at(-1)?.params.tokenUsage;
      if (!usage) throw new Error('Provider supplied no token counters; comparison stopped.');
      const counts=turnUsageDelta(usage.total,previousTotal);
      if (counts.inputTokens === null || counts.outputTokens === null) throw new Error("Provider supplied incomplete usage counters.");
      previousTotal={...usage.total};
      const cacheReads=counts.cachedInputTokens, input=counts.inputTokens;
      variant.turns.push({ordinal:index+1,phase:index===0?'first-turn':'follow-up',status:completed.params.turn.status,elapsedMs:Math.round(performance.now()-started),
        ...counts,usageNotifications:usageEvents.length,toolAttempts:toolAttempts.length});
      await persist();
      console.error(`${name} turn ${index+1}: input=${input}, cached=${cacheReads}, output=${counts.outputTokens}`);
      if (completed.params.turn.status!=='completed') throw new Error('A fixture turn did not complete; no additional requests sent.');
    }
  }
  report.status='complete';
} catch(error) {
  report.status='incomplete'; report.error=error instanceof Error?error.message:'Unknown fixture failure'; process.exitCode=1;
} finally {
  report.diagnosticBytes=diagnosticBytes;
  if (mcpFixture) { report.mcpObservations=mcpFixture.observations; await mcpFixture.close(); }
  child.stdin.end();
  if (!closed) {
    const exited = once(child, 'close').catch(() => {});
    child.kill('SIGTERM');
    let timeout;
    await Promise.race([exited, new Promise((done) => { timeout = setTimeout(() => { child.kill('SIGKILL'); done(); }, 3000); })]);
    clearTimeout(timeout);
    await exited;
  }
  lines.close();
  process.removeListener('SIGINT', interrupted);
  process.removeListener('SIGTERM', interrupted);
  for (const {timer} of pending.values()) clearTimeout(timer);
  // The copied credential and all disposable conversations are removed even after failure.
  await rm(root,{recursive:true,force:true});
  await persist();
}
