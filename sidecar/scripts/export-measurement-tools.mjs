// Export real registered schemas; handlers are mocks and are never invoked.
import { writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { McpServer } from 'effect/ai';
import * as McpHttpServer from '../src/mcp/McpHttpServer.ts';
import { toolHandlerServices } from '../src/mcp/McpToolHandlerServices.testkit.ts';
import { DIRECT_TOOLS, TOOL_SEARCH } from '../src/mcp/McpToolExposure.ts';

const { values }=parseArgs({options:{output:{type:'string'}}});
if(!values.output) throw new Error('--output is required');
const registrations=Layer.mergeAll(McpHttpServer.layerTools,McpHttpServer.layerToolSearch).pipe(
  Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),Layer.provide(toolHandlerServices),
);
const inventory=await Effect.runPromise(Effect.scoped(Effect.gen(function*(){
  const server=yield* McpServer.McpServer;
  const tools=server.tools.map(({tool})=>({name:tool.name,description:tool.description,inputSchema:tool.inputSchema}));
  return {formatVersion:1,scope:'All Orbit capabilities except computer control',
    full:tools.filter(tool=>tool.name!==TOOL_SEARCH&&!tool.name.startsWith('computer_')),
    deferred:tools.filter(tool=>DIRECT_TOOLS.has(tool.name)),
    direct:tools.filter(tool=>tool.name==='orbit_thread_wait'),
  };
})).pipe(Effect.provide(registrations)));
if(inventory.direct.length!==1||inventory.deferred.length!==4) throw new Error('Unexpected tool registration shape');
await writeFile(values.output,JSON.stringify(inventory,null,2)+'\n',{mode:0o600});
console.log(JSON.stringify({full:inventory.full.length,deferred:inventory.deferred.length,direct:inventory.direct.length,
  fullBytes:Buffer.byteLength(JSON.stringify(inventory.full)),deferredBytes:Buffer.byteLength(JSON.stringify(inventory.deferred))}));
