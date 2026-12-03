import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import http from 'node:http';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createAiServer} from '../ai/server.mjs';
import {MODEL} from '../ai/provider.mjs';
import {validateDesign} from '../ai/schema.mjs';
import {HOUR, DAY} from '../ai/quota.mjs';

const design = {
  name:'Moon lab', title:'Observatory', width:1280, height:720, background:'#123456',
  shapes:[
    {kind:'rect', x:15,y:25,w:180,h:72,r:10,fill:'#123456'},
    {kind:'ellipse', cx:100,cy:90,rx:10,ry:20,fill:'#123456'},
    {kind:'polygon', points:[[3,4],[5,6],[8,2]],fill:'#123456'},
    {kind:'polyline', points:[[20,20],[80,70]],stroke:'#123456',weight:1},
    {kind:'line', x1:10,y1:20,x2:50,y2:50,stroke:'#123456',weight:1}
  ],
  labels:[{text:'Observatory',x:80,y:60,size:48,color:'#FFFFFF',align:'left',weight:'bold'}],
  sensors:['cpu','gpu','ram'].map((key,i) => ({key, x:100+180*i,y:600,size:30,color:'#FFFFFF',hidden:false}))
};

function providerResponse({model=MODEL, answer=JSON.stringify(design), reason='end_turn', stop=true}={}) {
  const events = [
    {type:'message_start',message:{model}},
    {type:'content_block_delta',delta:{type:'thinking_delta',thinking:'private'}},
    {type:'content_block_delta',delta:{type:'text_delta',text:answer}},
    {type:'message_delta',delta:{stop_reason:reason}}
  ];
  if (stop) events.push({type:'message_stop'});
  const encoded = new TextEncoder().encode(events.map(x => 'data: '+JSON.stringify(x)+'\n\n').join(''));
  return new Response(new ReadableStream({
    start(controller) {
      for (let i=0;i<encoded.length;i+=67) controller.enqueue(encoded.subarray(i,i+67));
      controller.close();
    }
  }),{headers:{'Content-Type':'text/event-stream; charset=utf-8'}});
}

async function storage(t) {
  const dir = await mkdtemp(join(tmpdir(),'turzx-ai-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  return join(dir,'quota.json');
}

async function listen(t,options) {
  const server = createAiServer({key:'test-provider-key',fetchImpl:async () => providerResponse(),...options});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const origin='http://127.0.0.1:'+server.address().port;
  return {
    origin,
    status:() => fetch(origin+'/api/ai/status').then(r=>r.json()),
    async post(data={idea:'Lunar observatory'},extraHeaders={}) {
      const res=await fetch(origin+'/api/ai/theme',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',...extraHeaders},body:JSON.stringify(data)});
      return {status:res.status,body:await res.json()};
    }
  };
}

test('only bounded drawing data and three unique native sensors reach the client', () => {
  const other = structuredClone(design);
  other.shapes[0].arbitraryUrl = 'unused';
  assert.deepEqual(validateDesign(other),design);
  for (const mutate of [
    d=>{d.shapes[1].kind='svg';}, d=>{d.shapes[2].points[1][0]=90000;},
    d=>{d.shapes[0].fill='red';}, d=>{d.labels[0].text='A\u0000B';},
    d=>{d.sensors[2].key='cpu';}, d=>{d.sensors.forEach(s=>{s.hidden=true;});},
    d=>{d.sensors[1].size=Infinity;}, d=>{d.shapes=Array(71).fill(d.shapes[0]);}
  ]) {
    const changed = structuredClone(design);
    mutate(changed); assert.throws(() => validateDesign(changed));
  }
});

test('at largest font size, three coincident sensors fit at each corner without overlapping', () => {
  // Actual GDI+ MeasureString bounds (Consolas Bold, 70 pt, 96 dpi).
  const measuredWidth=243, measuredHeight=121;
  for (const [x,y] of [[-2,-3],[1280,0],[0,720],[1280,720],[640,360]]) {
    const input=structuredClone(design);
    input.sensors.forEach(s => Object.assign(s,{x,y,size:70}));
    const {sensors}=validateDesign(input);
    assert.deepEqual(validateDesign({...input,sensors}).sensors,sensors);
    for (const [i,s] of sensors.entries()) {
      assert.ok(s.x>=4 && s.x+measuredWidth<=1276 && s.y>=4 && s.y+measuredHeight<=716);
      for (const other of sensors.slice(0,i)) {
        assert.ok(Math.abs(s.x-other.x)>=measuredWidth+6 || Math.abs(s.y-other.y)>=measuredHeight+6);
      }
    }
  }
});

test('design names remain valid Windows filenames independently of the display title', () => {
  for (const [input,expected] of [
    ['Orbit: Dawn/West. ','Orbit Dawn West'],['PRN.txt','_PRN.txt'],['LPT1','_LPT1'],
    ['  ','原创主题'],['<>:"/\\|?*.','原创主题'],['.','原创主题'],['星空。','星空。']
  ]) {
    const output=validateDesign({...design,name:input,title:'Orbit: Dawn'});
    assert.equal(output.name,expected);assert.equal(output.title,'Orbit: Dawn');
  }
  assert.equal([...validateDesign({...design,name:'星'.repeat(60)}).name].length,48);
});

test('preserves fitting positions and only moves an overlapping visible value the shortest distance', () => {
  const input=structuredClone(design);
  input.sensors[0]={...input.sensors[0],x:200,y:100,size:30};
  input.sensors[1]={...input.sensors[1],x:200,y:101,size:30};
  input.sensors[2]={...input.sensors[2],x:200,y:101,size:30,hidden:true};
  const {sensors}=validateDesign(input);
  assert.deepEqual(sensors[0],input.sensors[0]);
  assert.deepEqual(sensors[2],input.sensors[2]);
  assert.equal(sensors[1].x,200);assert.equal(sensors[1].y,162);
  assert.equal(input.sensors[1].y,101);
});

test('submits one fixed-model request, validates streamed response and filters private fields',async t=>{
  let requests=0;
  const app=await listen(t,{stateFile:await storage(t),fetchImpl:async (url,options)=>{
    requests++;
    assert.equal(url,'https://api.routemux.com/anthropic/v1/messages');
    assert.equal(options.headers['x-api-key'],'test-provider-key');
    const body=JSON.parse(options.body);
    assert.equal(body.model,MODEL); assert.equal(body.stream,true);
    assert.equal(body.messages[0].content,'Lunar observatory');
    return providerResponse();
  }});
  assert.deepEqual(await app.post(),{status:200,body:{design,model:MODEL}});
  const status=await app.status();
  assert.deepEqual(status,{configured:true,quota:{hourlyLimit:4,dailyLimit:12,hourlyRemaining:3,dailyRemaining:11},busy:false});
  assert.equal(requests,1);
});

test('enforces request origin, JSON type, idea bounds and provider availability before charging',async t=>{
  const app=await listen(t,{stateFile:await storage(t),key:''});
  assert.equal((await app.post(undefined,{Origin:'https://unrelated.example'})).status,403);
  assert.equal((await app.post(undefined,{Origin:''})).status,403);
  assert.equal((await app.post(undefined,{'Content-Type':'text/plain'})).status,415);
  assert.equal((await app.post({idea:'a'.repeat(801)})).status,400);
  assert.equal((await app.post({idea:'a'.repeat(9000)})).status,413);
  assert.equal((await app.post({idea:'x',model:'other'})).status,400);
  assert.equal((await app.post()).body.code,'disabled');
  assert.deepEqual(await app.status(),{configured:false,quota:{hourlyLimit:4,dailyLimit:12,hourlyRemaining:4,dailyRemaining:12},busy:false});
});

test('serializes in-flight generations and keeps rolling limits across server starts',async t=>{
  const stateFile=await storage(t);
  let time=2*DAY, enter, release;
  const started=new Promise(resolve=>{enter=resolve;});
  const gate=new Promise(resolve=>{release=resolve;});
  const opts={stateFile,hourlyLimit:1,dailyLimit:2,now:()=>time};
  const first=await listen(t,{...opts,fetchImpl:async ()=>{enter();await gate;return providerResponse();}});
  const waiting=first.post();
  await started;
  assert.equal((await first.post()).body.code,'busy');
  assert.equal((await first.status()).busy,true);
  release();
  assert.equal((await waiting).status,200);
  const restarted=await listen(t,opts);
  assert.equal((await restarted.post()).body.code,'quota');
  time+=HOUR;
  assert.equal((await restarted.post()).status,200);
  time+=HOUR;
  assert.equal((await restarted.post()).body.code,'quota');
  time+=DAY;
  assert.deepEqual((await restarted.status()).quota,{hourlyLimit:1,dailyLimit:2,hourlyRemaining:1,dailyRemaining:2});
});

test('malformed or partial provider results fail safely without retry or quota reset',async t=>{
  let next='wrong-model';
  const respond=async ()=>{
    if(next==='wrong-model') return providerResponse({model:'unknown'});
    if(next==='cutoff') return providerResponse({reason:'max_tokens'});
    if(next==='unterminated') return providerResponse({stop:false});
    if(next==='bad-design') return providerResponse({answer:'{"design":{}}'});
    return new Response('private provider info',{status:401});
  };
  const app=await listen(t,{stateFile:await storage(t),hourlyLimit:8,dailyLimit:8,fetchImpl:respond});
  for(next of ['wrong-model','cutoff','unterminated','bad-design','denied']) {
    const result=await app.post();
    assert.equal(result.status,502); assert.equal(result.body.code,'provider');
    assert.doesNotMatch(JSON.stringify(result.body),/private|test-provider-key/);
  }
  assert.equal((await app.status()).quota.dailyRemaining,3);
});

test('quota corruption prevents paid requests',async t=>{
  const stateFile=await storage(t);
  await writeFile(stateFile,'{"oops":true}');
  let called=false;
  const app=await listen(t,{stateFile,fetchImpl:async()=>{called=true;return providerResponse();}});
  assert.equal((await app.post()).body.code,'storage');
  assert.equal(called,false);
});

test('pinned public origin must match both forwarded scheme and Host',async t=>{
  const origin='https://studio.example:8443';
  const host='studio.example:8443';
  const app=await listen(t,{stateFile:await storage(t),allowedOrigin:origin});
  // A reverse proxy controls Host. Browser-style fetch rewrites that header,
  // so use a raw HTTP request for this specific integration check.
  function proxyPost(headers) {
    return new Promise((resolve,reject)=>{
      const req=http.request(app.origin+'/api/ai/theme',{method:'POST',headers:{'Content-Type':'application/json',...headers}},res=>{
        res.resume();res.once('end',()=>resolve(res.statusCode));
      });
      req.once('error',reject);req.end(JSON.stringify({idea:'Lunar observatory'}));
    });
  }
  assert.equal((await app.post()).status,403);
  assert.equal(await proxyPost({Origin:origin,Host:host}),403);
  assert.equal(await proxyPost({Origin:origin,Host:'other.example:8443','X-Forwarded-Proto':'https'}),403);
  assert.equal(await proxyPost({Origin:origin,Host:host,'X-Forwarded-Proto':'https'}),200);
});

test('rejects oversize chunked input without contacting the provider',async t=>{
  const app=await listen(t,{stateFile:await storage(t)});
  const data=new ReadableStream({start(controller){
    controller.enqueue(new Uint8Array(6000));controller.enqueue(new Uint8Array(6000));controller.close();
  }});
  const res=await fetch(app.origin+'/api/ai/theme',{method:'POST',headers:{Origin:app.origin,'Content-Type':'application/json'},body:data,duplex:'half'});
  assert.equal(res.status,413);
  assert.equal((await res.json()).code,'oversized');
  assert.equal((await app.status()).quota.dailyRemaining,12);
});

test('time-bounded provider calls release the slot and return a sanitized error',async t=>{
  const app=await listen(t,{stateFile:await storage(t),timeoutMs:40,fetchImpl:async(_url,{signal})=>{
    await once(signal,'abort'); throw new Error('private endpoint details');
  }});
  const result=await app.post();
  assert.equal(result.status,504); assert.equal(result.body.code,'timeout');
  assert.doesNotMatch(result.body.error,/private/);
  assert.equal((await app.status()).busy,false);
});
