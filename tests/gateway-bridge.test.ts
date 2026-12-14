import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

const load = (file:string) => import(new URL('../apps/bridge/adapters/'+file+'.mjs',import.meta.url).href);
const { createClaudeAdapter } = await load('claude-code');
const { createCodexAdapter } = await load('codex');
const { executeRemoteAgent } = await load('remote-agent');
const job = { version:3, operation:'agent.text.generate', connection:randomUUID(), device:randomUUID(),
  id:randomUUID(), model:'small', prompt:'synthetic', expiresAt:Date.now()+90000 };
const ok = () => new Response(null,{status:204});
const codex = [
  { id:1, result:{userAgent:'fixture',codexHome:'fixture',platformFamily:'unix',platformOs:'linux'} },
  { id:4, result:{data:[], nextCursor:null} },
  { id:2, result:{thread:{id:'thread'},model:job.model,sandbox:{type:'readOnly'},approvalPolicy:'untrusted'} },
  { id:3, result:{turn:{id:'turn'}} },
  { method:'item/agentMessage/delta',params:{threadId:'thread',turnId:'turn',delta:'answer'} },
  { method:'turn/completed',params:{threadId:'thread',turn:{id:'turn',status:'completed'}} }
];
const claude = [
  { type:'system',subtype:'init',session_id:'s',tools:[] },
  { type:'stream_event',session_id:'s',uuid:'a',parent_tool_use_id:null,
    event:{type:'content_block_delta',delta:{type:'text_delta',text:'answer'}} },
  { type:'result',session_id:'s',uuid:'b',subtype:'success',is_error:false }
];

for (const id of ['codex','claude-code']) test(id+' · aprovação, despacho e transporte sintético',async () => {
  for (const mode of ['deny','expired','replay','revoked','invalid','ok','cancel']) {
    const sent: unknown[] = [];
    const events: string[] = [];
    let calls=0;
    type Protocol = (send:(item:unknown)=>void, input:AsyncIterable<unknown>)=>AsyncIterable<string>;
    const transport = (binary:string,args:string[], signal:AbortSignal, protocol:Protocol) => {
      calls++;
      assert.equal(binary,id);
      assert(!args.includes(job.prompt));
      const frames = id==='codex' ? codex : claude;
      return protocol(msg => sent.push(msg),(async function* () {
        if (mode==='invalid') {
          yield frames[0];
          yield { id:2,method:'item/commandExecution/requestApproval' };
          return;
        }
        for (const frame of frames) {
          yield frame;
          if (mode==='cancel' && events.length) {
            await new Promise<void>(resolve => signal.addEventListener('abort',()=>resolve(),{once:true}));
            signal.throwIfAborted();
          }
        }
      })());
    };
    const adapter = (id==='codex' ? createCodexAdapter : createClaudeAdapter)(transport);
    let dispatched = false;
    const request = async (path:string, data:Record<string,string>) => {
      assert.equal(data.connection,job.connection);
      switch(path) {
        case 'next': return Response.json({...job,adapter:id});
        case 'state': return Response.json({state:mode==='revoked' && dispatched ? 'revoked' :
          mode==='cancel' && events.length ? 'cancelling' : 'running'});
        case 'grant': return Response.json({token:'x'.repeat(43),expiresAt:Date.now()+(mode==='expired'?-50:5000)});
        case 'dispatch': dispatched=true; return mode==='replay' ? new Response(null,{status:409}) : ok();
        case 'event':
          assert.equal(data.sequence,String(events.length+1));
          if (data.action==='text') assert.equal(data.text,'answer');
          events.push(data.action);
          return ok();
        default: throw new Error('unexpected');
      }
    };
    const result = await executeRemoteAgent({model:job.model,connection:job.connection,request,adapter,approve:async()=>mode!=='deny'});
    assert.equal(calls,['ok','cancel','invalid'].includes(mode)?1:0);
    // Claude receives stdin before its first output frame. Codex negotiates before turn/start.
    const submitted = ['ok','cancel'].includes(mode) || (mode==='invalid' && id==='claude-code');
    assert.equal(sent.filter(x=>JSON.stringify(x).includes(job.prompt)).length,Number(submitted));
    if (mode==='ok') {
      assert.equal(result,'completed');
      assert.deepEqual(events,['text','completed']);
    }
    if (mode==='cancel') assert.deepEqual(events,['text','cancelled']);
    if (mode==='deny') assert.deepEqual(events,['deny']);
    if (mode==='invalid') assert.deepEqual(events,['failed']);
  }
});

test('relay sintético só encaminha a decisão da tentativa após aprovação local e despacho',async()=>{
  const calls:string[]=[];
  const request=async (path:string,fields:Record<string,string>)=>{
    calls.push(path);
    if(path!=='next') assert.equal(fields.id,job.id);
    if(path==='next') return Response.json({...job,adapter:'fixture'});
    if(path==='grant') return Response.json({token:'x'.repeat(43),expiresAt:Date.now()+4000});
    if(path==='state') return Response.json({state:'running'});
    if(path==='approval') return Response.json({approval:'synthetic'},{status:201});
    if(path==='decision') {
      assert.equal(fields.approval,'synthetic');
      return Response.json({decision:'allow'});
    }
    return ok();
  };
  const adapter={
    id:'fixture',capabilities:()=>['approval.relay'],
    async *start(req:{beforeSend:()=>Promise<void>;requestApproval:(q:Record<string,string>)=>Promise<boolean>}) {
      await req.beforeSend();
      assert(await req.requestApproval({ref:'synthetic',kind:'read',scope:'demo'}));
      yield 'done';
    }
  };
  const result=await executeRemoteAgent({request,adapter,connection:job.connection,model:job.model,
    approve:async()=>{calls.push('local');return true;}});
  assert.equal(result,'completed');
  assert.deepEqual(calls.filter(c=>c!=='state'),['next','local','grant','dispatch','approval','decision','event','event']);
});
