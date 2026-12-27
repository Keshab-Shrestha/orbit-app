// @effect-diagnostics nodeBuiltinImport:off - ACP launches this Node stdio host outside the Effect runtime. The private socket carries lifecycle signals only.
import { ServerConfig } from "../config.ts";
import type { PluginGrant } from "./OrbitPlugins.ts";
import { journal } from "./MacActivity.ts";
import { accountBridge } from "./MacAccounts.ts";
import { bridge, relay, type Remote } from "./MacTransport.ts";
import { randomUUID } from "node:crypto";
import * as Clock from "effect/Clock";
import { mkdtempSync, rmdirSync } from "node:fs";
import { createInterface } from "node:readline";
import { createServer, type Socket } from "node:net";
import * as Effect from "effect/Effect";
import type { ExternalMcpServerConfig } from "@orbit/provider-core/server/mcpSession";
import { WorkerRegistry, type makeRegistry } from "../background/InternalWorkers.ts";

// ACP owns the host. Only the host owns the child process group. The server
// never accepts a PID, command or signal from an RPC client. Preserve the MCP
// byte stream directly on stdin/stdout without inspecting or logging it.
const host = String.raw`
const {spawn} = require('node:child_process');
const [path,key,guard,command,...args] = process.argv.slice(1);
const socket = require('node:net').connect(path);
let release;
let adapter, pending, signalled = false;
let child, finished = false, stopping = false, timer;
function stop() {
  if (finished || stopping) return;
  stopping = true;
  release?.();
  if(guard!=='0') process.stdin.destroy();
  if (!child?.pid) process.exit(1);
  const signal = name => {
    try { process.kill(-child.pid, name); } catch {}
  };
  signal('SIGTERM');
  signal('SIGCONT');
  timer = setTimeout(()=>signal('SIGKILL'), 2000);
}
process.on('SIGINT',stop);
process.on('SIGTERM',stop);
socket.on('error',stop);
socket.on('close',stop);
socket.on('connect',()=>socket.write(key));
socket.on('data',bytes=>{
  for (const code of bytes) {
    if (code === 7 && release) { release(); release = undefined; continue; }
    if (code === 5 || code === 6) {
      if (!adapter?.writable || pending || stopping || finished) { socket.write('U'); continue; }
      pending = code === 5 ? 80 : 82;
      adapter.write(Buffer.from([pending]));
      continue;
    }
    if ((code === 3 || code === 4) && child?.pid && !finished && !stopping) {
      try {
        signalled = true;
        process.kill(-child.pid, code === 3 ? 'SIGSTOP' : 'SIGCONT');
        socket.write(code === 3 ? 'P' : 'R');
      } catch { socket.write('U'); }
      continue;
    }
    if (code !== 1 || child || stopping) { stop(); return; }
    child=spawn(command,args,{stdio:[guard!=='0'?'pipe':'inherit',guard==='2'?'pipe':'inherit','inherit','pipe','pipe'],detached:true,
      env:{...process.env,ORBIT_PROGRESS_FD:'3',ORBIT_CONTROL_FD:'4'}});
    if (guard!=='0') {
      const receipts=new Map(),tasks=new Map(),controls=new Map(),reviews=new Set();
      let canCancel=false,initId;
      function job(receipt,task){
        const id=task?.taskId;
        if(typeof id!=='string'||!id||id.length>512||tasks.has(id)){receipt.end('Unknown\n');return;}
        tasks.set(id,receipt);
        const report=status=>{
          if(!receipt.writable)return;
          if(!['working','input_required','completed','cancelled','failed'].includes(status))status='Unknown';
          receipt.write(status+'\n');
          if(status!=='working'&&status!=='input_required'){tasks.delete(id);receipt.end();}
        };
        receipt.notify=report;
        receipt.once('close',()=>{if(tasks.get(id)===receipt)tasks.delete(id);for(const [key,value] of controls)if(value.receipt===receipt)controls.delete(key);});
        receipt.on('data',bytes=>{
          for(const code of bytes){
            if(!tasks.has(id)||!(code===71||code===67&&canCancel))continue;
            const rid='orbit-control-'+require('node:crypto').randomUUID();
            controls.set(rid,{receipt,id,report});
            child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:rid,method:code===71?'tasks/get':'tasks/cancel',params:{taskId:id}})+'\n');
          }
        });
        receipt.write(canCancel?'task-cancel\n':'task\n');
        report(task.status);
      }
      if(guard==='2'){
        const output=require('node:readline').createInterface({input:child.stdout,crlfDelay:Infinity});
        output.on('line',line=>{
          try{
            const response=JSON.parse(line);
            if(response.method==='notifications/tasks/status'){
              const {taskId,status}=response.params||{};
              const receipt=tasks.get(taskId);
              if(receipt)receipt.notify(status);
            }
            if(!response.method && typeof response.id==='string' && response.id.startsWith('orbit-control-')){
              const entry=controls.get(response.id); controls.delete(response.id);
              if(entry)entry.report(response.result?.taskId===entry.id?response.result.status:'Unknown');
              return;
            }
            if(!response.method && initId!=null && response.id===initId)canCancel=!!response.result?.capabilities?.tasks?.cancel;
            if(!response.method && receipts.has(response.id)){
              const receipt=receipts.get(response.id);
              if(response.error||response.result?.isError)receipt.end('F\n');
              else if(response.result?.task)job(receipt,response.result.task);
              else receipt.end('C\n');
              receipts.delete(response.id);
            }
          }catch{}
          process.stdout.write(line+'\n');
        });
        child.once('exit',()=>{for(const receipt of reviews)receipt.destroy()});
      }
      // Revalidate at each stdio frame, including calls on a reused session.
      child.stdin.on('error', stop);
      (async()=>{
        const lines=require('node:readline').createInterface({input:process.stdin,crlfDelay:Infinity});
        for await(const line of lines){
          if(stopping||finished)break;
          if(guard==='2'){
            const request=JSON.parse(line);
            if(!request || Array.isArray(request) || request.jsonrpc!=='2.0')throw Error();
            if(request.method && (receipts.has(request.id)||String(request.id).startsWith('orbit-control-')))throw Error();
            if(request.method==='initialize')initId=request.id;
            if(request.method && !['initialize','ping','tools/list','resources/list','resources/templates/list','prompts/list','notifications/initialized','notifications/cancelled','notifications/progress'].includes(request.method)){
              if(request.id==null||receipts.has(request.id))throw Error();
              const tool=request.method==='tools/call'?request.params?.name:request.method;
              if(typeof tool!=='string'||!/^[-.a-zA-Z0-9_/:]{1,128}$/.test(tool))throw Error();
              const approval=require('node:net').connect(path+'.review');
              approval.on('error',()=>approval.destroy());
              approval.on('connect',()=>approval.write(key+' '+tool+'\n'));
              const ok=await new Promise(resolve=>{
                approval.once('data',buf=>resolve(buf.toString()==='Y'));
                approval.once('close',()=>resolve(false));
                reviews.add(approval);
                approval.once('close',()=>reviews.delete(approval));
              });
              if(!ok){
                process.stdout.write(JSON.stringify({id:request.id,jsonrpc:'2.0',error:{code:-32003,message:'Orbit did not authorize this action.'}})+'\n');
                continue;
              }
              receipts.set(request.id,approval);
            }
          }
          const timeout=setTimeout(stop,10000);
          await new Promise(resolve=>{ release=resolve; socket.write('Q'); });
          clearTimeout(timeout);
          if(stopping||finished)break;
          if(!child.stdin.write(line+'\n'))await require('node:events').once(child.stdin,'drain');
        }
        child.stdin.end();
      })().catch(stop);
    }
    // A cooperative plugin keeps serving MCP during a pause. Only the
    // adapter can acknowledge a checkpoint. Do not silently fall back to
    // SIGSTOP after cooperative control was selected.
    const channel = child.stdio[4];
    channel?.on('error',()=>channel.destroy());
    channel?.on('close',()=>{
      if (pending && !finished && !stopping) socket.write('U');
      pending = undefined;
    });
    channel?.on('data',chunk=>{
      if (finished || stopping || signalled) return;
      for (const byte of chunk) {
        if (!adapter && byte === 65) { adapter = channel; socket.write('A'); }
        else if (pending && (byte === pending || byte === 85)) {
          pending = undefined;
          socket.write(Buffer.from([byte]));
        }
      }
    });
    // Coalesce progress separately from the lifecycle and control acknowledgements.
    let latest;
    const updates=child.stdio[3];
    updates?.on('error',()=>{});
    updates?.on('data',chunk=>{
      const value=chunk[chunk.length-1];
      if(value<=102) latest=value;
    });
    const flush=()=>{
      if(latest===undefined||stopping||!socket.writable||socket.writableNeedDrain)return;
      socket.write(Buffer.from([128+latest]));
      latest=undefined;
    };
    setInterval(flush,500).unref();
    // Only count other members of this launch's process group. A detached
    // descendant is outside the scope of group signals. Never expose its PID.
    const census=()=>{
      if(finished||stopping||!child.pid)return;
      require('node:child_process').execFile('/bin/ps',['-axo','pgid='],
        {timeout:2000,maxBuffer:1048576,env:{LC_ALL:'C'}},(error,output)=>{
        if(error||finished||stopping||!socket.writable||socket.writableNeedDrain)return;
        const members=output.trim().split(/\s+/).filter(value=>Number(value)===child.pid).length;
        if(members)socket.write(Buffer.from([16+Math.min(31,members-1)]));
      });
    };
    setTimeout(census,750).unref();
    setInterval(census,10000).unref();
    const heartbeat = setInterval(()=>{ if (!finished && !stopping && socket.writable) socket.write('H'); },15000);
    heartbeat.unref();
    child.once('error',()=>{ finished=true; socket.end('F'); process.exitCode=1; });
    child.once('exit',(status,signal)=>{
      if(guard!=='0') process.stdin.destroy();
      release?.();
      flush(); updates?.destroy(); channel?.destroy();
      finished=true;
      clearTimeout(timer);
      socket.end(stopping?'S':status===0?'C':'F');
      process.exitCode=status??1;
    });
  }
});
`;

type RecordEnd = ReturnType<ReturnType<typeof makeRegistry>["trackProcess"]>;
type Launch = {
  grant?: PluginGrant | undefined;
  session: string;
  name: string;
  check?: (() => Promise<boolean>) | undefined;
};
export async function createPluginSupervisor(
  registry: ReturnType<typeof makeRegistry>,
  now: () => number,
  bootstrap?: string,
) {
  // A short pathname also fits macOS's small sockaddr_un.
  const dir = mkdtempSync("/tmp/orbit-mcp-");
  const path = dir + "/control";
  const launches = new Map<string, Launch>();
  const remotes = new Map<string, Remote & { session: string }>();
  const reviewServer = createServer((socket) => {
    const controller = new AbortController();
    socket.once("close", () => controller.abort());
    socket.on("error", () => socket.destroy());
    const reader = createInterface({ input: socket, crlfDelay: Infinity });
    reader.once("line", (line) => {
      const [ticket, tool] = line.split(" ");
      const launch = ticket ? launches.get(ticket) : undefined;
      if (!launch?.grant || !launch.check || !tool) return socket.destroy();
      streams.set(socket, launch.session);
      socket.once("close", () => streams.delete(socket));
      void journal.review(launch.grant, tool, controller.signal, launch.check).then((finish) => {
        if (!finish || socket.destroyed) return socket.destroy();
        let mode = "";
        let observe: ((status: unknown) => void) | undefined;
        let waiting: ((value: string) => void) | undefined;
        const query = (cancel: boolean) =>
          new Promise<string>((resolve) => {
            // @effect-diagnostics-next-line globalTimers:off -- never repeat a timed out job command
            const timer = setTimeout(() => {
              socket.destroy();
              resolve("Unknown");
            }, 9000);
            waiting = (value) => {
              clearTimeout(timer);
              resolve(value);
            };
            socket.write(cancel ? "C" : "G");
          });
        reader.on("line", (value) => {
          if (waiting) {
            const resolve = waiting;
            waiting = undefined;
            resolve(value);
            return;
          }
          if (!mode && (value === "task" || value === "task-cancel")) {
            mode = value;
            return;
          }
          if (observe) observe(value);
          else if (mode) observe = finish.background(value, query, mode === "task-cancel");
          else finish(value === "C" ? "Completed" : value === "F" ? "Failed" : "Unknown");
        });
        socket.write("Y");
      });
    });
  });
  const remotePath = dir + "/relay";
  const streams = new Map<Socket, string>();
  const relayServer = createServer((socket) => {
    socket.on("error", () => socket.destroy());
    socket.once("close", () => streams.delete(socket));
    void relay(socket, (key) => {
      const remote = remotes.get(key);
      if (remote) streams.set(socket, remote.session);
      return remote;
    }).catch(() => socket.destroy());
  });
  const connected = new Map<Socket, Launch | null>();
  const server = createServer((socket) => {
    connected.set(socket, null);
    let ticket = "";
    let launchCheck: ((code: number) => Promise<void>) | undefined;
    let end: RecordEnd | undefined;
    let acknowledgement: ReturnType<typeof setTimeout> | undefined;
    let cooperative = false;
    let signalled = false;
    socket.setTimeout(5000, () => {
      if (!end) return socket.destroy();
      socket.setTimeout(0);
      end("unverified");
    });
    socket.on("error", () => socket.destroy());
    socket.on("close", () => {
      clearTimeout(acknowledgement);
      connected.delete(socket);
      end?.("disconnected");
    });
    socket.on("data", (bytes) => {
      if (end) {
        // TCP-style stream framing. Acknowledgement and exit may arrive together.
        for (const byte of bytes) {
          if (byte >= 16 && byte <= 47) {
            end({ groupChildren: byte - 16 });
            continue;
          }
          if (byte >= 128 && byte <= 230) {
            end(byte - 128);
            continue;
          }
          const state = String.fromCharCode(byte);
          if (state === "Q" && launchCheck) {
            void launchCheck(7);
            continue;
          }
          if (state === "H") {
            end("heartbeat");
            continue;
          }
          if (state === "A") {
            if (!signalled && !cooperative) {
              cooperative = true;
              end("cooperative");
            }
            continue;
          }
          clearTimeout(acknowledgement);
          if (state === "P" || state === "R" || state === "U") {
            end(state === "P" ? "paused" : state === "R" ? "resumed" : "unverified");
            continue;
          }
          end(state === "S" ? "stopped" : state === "C" ? "completed" : "failed");
          socket.end();
          break;
        }
        return;
      }
      ticket += bytes.toString();
      if (ticket.length < 36) return;
      const launch = launches.get(ticket);
      if (!launch || !connected.has(socket)) return socket.destroy();
      socket.setTimeout(0);
      connected.set(socket, launch);
      end = registry.trackProcess(
        launch.name,
        (action) => {
          signalled = true;
          clearTimeout(acknowledgement);
          // Progress traffic must not extend a missing acknowledgement.
          if (action !== "stop")
            // @effect-diagnostics-next-line globalTimers:off -- Socket timer is cleared synchronously on acknowledgement or close.
            acknowledgement = setTimeout(() => end?.("unverified"), 5000);
          const code = action === "pause" ? 3 : 4;
          socket.write(Buffer.from([action === "stop" ? 2 : cooperative ? code + 2 : code]));
        },
        now,
        randomUUID(),
        true,
      );
      if (launch.check) {
        const check = launch.check;
        launchCheck = async (code) => {
          const allowed = await check().catch(() => false);
          if (connected.get(socket) !== launch) return;
          if (!allowed || launches.get(ticket) !== launch) {
            launches.delete(ticket);
            socket.write(Buffer.from([2]));
            return;
          }
          socket.write(Buffer.from([code]));
        };
        void launchCheck(1);
      } else socket.write(Buffer.from([1]));
    });
  });
  let closeAccounts: (() => void) | undefined;
  try {
    if (process.platform === "darwin") {
      await new Promise<void>((ok, fail) => relayServer.once("error", fail).listen(remotePath, ok));
      await new Promise<void>((ok, fail) =>
        reviewServer.once("error", fail).listen(path + ".review", ok),
      );
      if (bootstrap) closeAccounts = await accountBridge(bootstrap);
    }
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(path, resolve);
    });
  } catch (error) {
    closeAccounts?.();
    if (reviewServer.listening) reviewServer.close();
    if (relayServer.listening) relayServer.close();
    rmdirSync(dir);
    throw error;
  }
  return {
    wrap(
      session: string,
      configs: readonly ExternalMcpServerConfig[],
      authorize?: (name: string) => Promise<boolean>,
      identifiers?: ReadonlyMap<string, PluginGrant>,
    ): readonly ExternalMcpServerConfig[] {
      return configs.flatMap<ExternalMcpServerConfig>((config) => {
        const key = randomUUID();
        if (config.type === "http") {
          if (!authorize) return config;
          const id = identifiers?.get(config.name)?.id;
          if (!id || !relayServer.listening) return [];
          remotes.set(key, {
            url: config.url,
            id,
            session,
            grant: identifiers?.get(config.name),
            check: () => authorize(config.name),
          });
          launches.set(key, { session, name: config.name, check: () => authorize(config.name) });
          return {
            type: "stdio",
            name: config.name,
            command: process.execPath,
            args: [
              "-e",
              host,
              "--",
              path,
              key,
              "1",
              process.execPath,
              "-e",
              bridge,
              "--",
              remotePath,
              key,
            ],
          };
        }
        const grant = identifiers?.get(config.name);
        launches.set(key, {
          grant,
          session,
          name: config.name.slice(0, 64),
          check: authorize ? () => authorize(config.name) : undefined,
        });
        return {
          ...config,
          command: process.execPath,
          args: [
            "-e",
            host,
            "--",
            path,
            key,
            grant && authorize ? "2" : authorize ? "1" : "0",
            config.command,
            ...config.args,
          ],
        };
      });
    },
    revoke(session: string) {
      for (const [key, remote] of remotes) if (remote.session === session) remotes.delete(key);
      for (const [socket, owner] of streams) if (owner === session) socket.destroy();
      for (const [key, launch] of launches) if (launch.session === session) launches.delete(key);
      for (const [socket, launch] of connected)
        if (launch?.session === session) socket.write(Buffer.from([2]));
    },
    close() {
      launches.clear();
      closeAccounts?.();
      remotes.clear();
      for (const socket of streams.keys()) socket.destroy();
      if (reviewServer.listening) reviewServer.close();
      if (relayServer.listening) relayServer.close();
      for (const socket of connected.keys()) socket.destroy();
      server.close(() => rmdirSync(dir));
    },
  };
}

export const pluginSupervisor = Effect.gen(function* () {
  const registry = yield* WorkerRegistry;
  if (!registry || (process.platform !== "darwin" && process.platform !== "linux"))
    return undefined;
  const config = yield* Effect.serviceOption(ServerConfig);
  const bootstrap =
    config._tag === "Some" && config.value.mode === "desktop"
      ? config.value.desktopBootstrapToken
      : undefined;
  const clock = yield* Clock.Clock;
  return yield* Effect.acquireRelease(
    Effect.promise(() =>
      createPluginSupervisor(registry, () => clock.currentTimeMillisUnsafe(), bootstrap),
    ),
    (supervisor) => Effect.sync(() => supervisor.close()),
  );
});
