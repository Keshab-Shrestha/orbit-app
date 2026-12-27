// Loopback schema fixture. It can discover tools; it cannot execute an Orbit action.
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import * as Effect from 'effect/Effect';
import { make as makeExposure } from '../src/mcp/McpToolExposure.ts';

export async function createToolMeasurementFixture(inventory, { onToolCall } = {}) {
  if (inventory.formatVersion!==1 || !Array.isArray(inventory.full) || !Array.isArray(inventory.deferred)) throw new Error('Invalid schema inventory');
  const token=randomBytes(24).toString('hex'), sessions=new Map(), observations=[];
  const definitions=[...inventory.full,...inventory.deferred.filter(t=>!inventory.full.some(f=>f.name===t.name))];
  const server=createServer(async(req,res)=>{
    const label=req.url?.split('/').at(-1);
    if(!['mcp-full','mcp-deferred','self-test'].includes(label)||req.headers.authorization!==`Bearer ${token}`){res.writeHead(403).end();return;}
    const mode=req.headers['orbit-tool-exposure']==='deferred'?'deferred':'full';
    const session=sessions.get(req.headers['mcp-session-id']);
    if(req.method==='GET'){
      if(!session){res.writeHead(404).end();return;}
      res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-cache'});res.write(': connected\n\n');
      session.streams.add(res);req.on('close',()=>session.streams.delete(res));return;
    }
    if(req.method==='DELETE'){if(session)for(const stream of session.streams)stream.end();sessions.delete(req.headers['mcp-session-id']);res.writeHead(200).end();return;}
    if(req.method!=='POST'){res.writeHead(405).end();return;}
    let body='';
    try{for await(const chunk of req){body+=chunk;if(body.length>1024*1024){res.writeHead(413).end();return;}}}catch{res.destroy();return;}
    let message;try{message=JSON.parse(body)}catch{res.writeHead(400).end();return;}
    const reply=(result,extra={})=>{res.writeHead(200,{'content-type':'application/json',...extra});res.end(JSON.stringify({jsonrpc:'2.0',id:message.id,result}));};
    if(message.method==='initialize'){
      const id=randomBytes(16).toString('hex');
      const state={id,mode,label,streams:new Set()};
      state.exposure=makeExposure(()=>definitions.map(({name,description})=>({name,description:description??''})),()=>Effect.sync(()=>{
        for(const stream of state.streams)stream.write(`event: message\ndata: ${JSON.stringify({jsonrpc:'2.0',method:'notifications/tools/list_changed'})}\n\n`);
      }));
      sessions.set(id,state);
      reply({protocolVersion:message.params?.protocolVersion??'2025-06-18',capabilities:{tools:{listChanged:true}},serverInfo:{name:'orbit-schema-fixture',version:'1.0.0'}},{'mcp-session-id':id});return;
    }
    if(message.id===undefined){res.writeHead(202).end();return;}
    if(!session){res.writeHead(404).end();return;}
    if(message.method==='tools/list'){
      const tools=session.mode==='full'?inventory.full:definitions.filter(t=>session.exposure.isListed(session.id,t.name));
      observations.push({variant:session.label,method:'tools/list',mode:session.mode,toolCount:tools.length});reply({tools});return;
    }
    if(message.method==='tools/call'){
      const name=message.params?.name;observations.push({variant:session.label,method:'tools/call',name});onToolCall?.(name);
      if(name==='tool_search'&&session.mode==='deferred'&&typeof message.params?.arguments?.query==='string'&&message.params.arguments.query.length<=500){
        const tools=await Effect.runPromise(session.exposure.search(session.id,message.params.arguments.query));
        reply({content:[{type:'text',text:JSON.stringify({tools})}],structuredContent:{tools},isError:false});return;
      }
      reply({content:[{type:'text',text:'Measurement fixture refuses tool execution.'}],isError:true});return;
    }
    if(['resources/list','resources/templates/list','prompts/list'].includes(message.method)){
      reply(message.method==='resources/list'?{resources:[]}:message.method==='prompts/list'?{prompts:[]}:{resourceTemplates:[]});return;
    }
    if(message.method==='ping'){reply({});return;}
    res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({jsonrpc:'2.0',id:message.id,error:{code:-32601,message:'Unsupported fixture method'}}));
  });
  await new Promise((done,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',done)});
  return {
    endpoint:name=>`http://127.0.0.1:${server.address().port}/mcp/${name}`,
    authorization:`Bearer ${token}`,
    observations,
    close:async()=>{for(const state of sessions.values())for(const stream of state.streams)stream.end();server.closeAllConnections();await new Promise(done=>server.close(done));},
  };
}
