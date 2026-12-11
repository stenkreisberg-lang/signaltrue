import assert from 'node:assert/strict';
import https from 'node:https';
import http from 'node:http';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {createLegacyGateway,restoreClientAddress} from '../legacyGateway.js';
process.env.INTERNAL_SERVICE_TOKEN=randomBytes(32).toString('hex');
const listen=async s=>{s.listen(0,'127.0.0.1');await once(s,'listening');return s.address().port};
let n=0;
const target=http.createServer((q,r)=>{
  n++;
  if(q.url==='/api/health/ready'){r.writeHead(503,{'Retry-After':60}).end();return}
  const original=q.headers['x-st-proof'];
  restoreClientAddress(q,r,()=>{});
  assert(original && original!=='spoof');
  assert.equal(q.headers['x-forwarded-for'],'192.0.2.3');
  assert.equal(q.headers['x-st-proof'],undefined);
  assert.equal(q.headers['authorization'],'Bearer test');
  assert.equal(q.headers['stripe-signature'],'v1=test');
  assert.equal(q.url,'/api/test?abc=a%2Bb');
  assert.equal(q.headers.host,'signaltrue-backend-frankfurt.onrender.com');
  r.writeHead(307,{'location':'https://example.com/','set-cookie':['a=b','c=d']});q.pipe(r);
});
const port=await listen(target);
const old=https.request;
https.request=(opts,cb)=>{assert.equal(opts.hostname,'signaltrue-backend-frankfurt.onrender.com');return http.request({...opts,hostname:'127.0.0.1',port},cb)};
const proxy=createLegacyGateway();
const url='http://127.0.0.1:'+await listen(proxy);
try{
  const bytes=randomBytes(200000);
  const response=await fetch(url+'/api/test?abc=a%2Bb',{redirect:'manual',method:'POST',headers:{'x-forwarded-for':'bogus, 192.0.2.3','stripe-signature':'v1=test','x-st-proof':'spoof',authorization:'Bearer test'},body:bytes});
  assert.equal(response.status,307);assert.equal(response.headers.get('location'),'https://example.com/');assert.equal(response.headers.getSetCookie().length,2);assert(bytes.equals(Buffer.from(await response.arrayBuffer())));
  assert.equal((await fetch(url+'//external.test')).status,400);
  assert.equal((await (await fetch(url+'/api/health/ready')).json()).status,'gateway-only');
  assert.equal(n,2);
  const fake={headers:{'x-st-client':'127.0.0.1','x-st-proof':'a'.repeat(64),'x-st-time':String(Date.now())}};
  restoreClientAddress(fake,{},()=>{});assert.equal(fake.headers['x-forwarded-for'],undefined);
  console.log('PASS request body, fixed upstream, client IP, forgery rejection, redirects, auth, cookies, signatures and standby');
}finally{https.request=old;proxy.close();target.close()}
