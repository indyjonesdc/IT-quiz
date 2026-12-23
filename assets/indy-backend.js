/* IndyGames backend (Cloudflare Worker + D1 + Durable Objects).
   Offers the same small interface the games already use: from(), rpc(), auth, storage, channel(). */
(()=>{'use strict';
 const API='https://indygames-api.lukasek-reisinger.workers.dev',KEY='itq_verified_session_v2';

 /* ---- session: random server-issued token, never part of the displayed profile ---- */
 const session=()=>{try{const s=JSON.parse(localStorage.getItem(KEY)||'null');return s?.token&&s.expires>Date.now()?s:null;}catch{return null;}};
 const clear=()=>{try{localStorage.removeItem(KEY);}catch{}};
 const adopt=user=>{
  if(!user?.session_token||!user.id)return;
  try{localStorage.setItem(KEY,JSON.stringify({token:user.session_token,userId:user.id,expires:Date.now()+14*864e5}));}catch{}
  delete user.session_token;
 };

 async function call(path,body,raw){
  const headers={'content-type':raw?'application/octet-stream':'application/json'},s=session();
  if(s)headers['x-indy-session']=s.token;
  const stop=new AbortController(),timer=setTimeout(()=>stop.abort(),25000);
  try{
   const res=await fetch(API+path,{method:'POST',headers,body:raw||JSON.stringify(body??{}),signal:stop.signal});
   let json=null;try{json=await res.json();}catch{}
   if(res.ok&&json)return{data:json.data??null,error:null,status:res.status};
   if(res.status===401&&s&&path!=='/rpc/google_login')clear();
   return{data:null,error:json?.error||{code:String(res.status),message:'Server neodpovídá správně. Zkus to znovu.'},status:res.status};
  }catch{return{data:null,error:{code:'NETWORK',message:'Nepodařilo se připojit. Zkontroluj internet a zkus to znovu.'},status:0};}
  finally{clearTimeout(timer);}
 }

 /* ---- queries ---- */
 class Query{
  constructor(t){this.q={t,op:'select',sel:'*',f:[],order:[]};}
  select(cols='*'){if(this.q.op==='select')this.q.sel=cols;return this;}
  insert(v){this.q.op='insert';this.q.v=v;return this;}
  update(v){this.q.op='update';this.q.v=v;return this;}
  upsert(v){this.q.op='upsert';this.q.v=v;return this;}
  delete(){this.q.op='delete';this.q.v={};return this;}
  eq(c,v){this.q.f.push(['eq',c,v]);return this;}
  in(c,v){this.q.f.push(['in',c,v]);return this;}
  like(c,v){this.q.f.push(['like',c,v]);return this;}
  ilike(c,v){this.q.f.push(['ilike',c,v]);return this;}
  order(c,o){this.q.order.push([c,o?.ascending!==false]);return this;}
  limit(n){this.q.limit=n;return this;}
  single(){this.one='must';return this;}
  maybeSingle(){this.one='may';return this;}
  run(){return this.promise||=call('/q',this.q).then(r=>{
   if(r.error||!this.one||!Array.isArray(r.data))return r;
   if(r.data.length===1||(this.one==='may'&&!r.data.length))return{...r,data:r.data[0]??null};
   return{data:null,error:{code:'PGRST116',message:'Záznam se nenašel.'},status:406};
  });}
  then(a,b){return this.run().then(a,b);}
  catch(f){return this.run().catch(f);}
  finally(f){return this.run().finally(f);}
 }

 /* ---- live rooms ---- */
 class Channel{
  constructor(name,cfg={}){Object.assign(this,{name,topic:name,key:String(cfg.presence?.key||crypto.randomUUID()),self:!!cfg.broadcast?.self,ack:!!cfg.broadcast?.ack,handlers:[],peers:{},waiting:new Map(),queue:[],seq:0,tries:0,open:false,joined:false,lost:false,closed:false,meta:null});}
  on(type,filter,cb){this.handlers.push({type,event:filter?.event||'*',cb});return this;}
  emit(type,event,arg){for(const h of this.handlers)if(h.type===type&&(h.event==='*'||h.event===event)){try{h.cb(arg);}catch(e){console.error('[room]',e);}}}
  status(s){try{Promise.resolve(this.cb?.(s)).catch(e=>console.error('[room]',e));}catch(e){console.error('[room]',e);}}
  subscribe(cb){
   this.cb=cb;this.downSince=Date.now();this.connect();
   this.beat=setInterval(()=>this.pulse(),20000);
   this.wake=()=>{if(document.visibilityState==='visible')this.pulse();};
   document.addEventListener('visibilitychange',this.wake);window.addEventListener('online',this.wake);
   this.watch=setInterval(()=>{
    // A short drop is healed silently; the game hears about it only after a few seconds.
    if(!this.open&&!this.lost&&Date.now()-this.downSince>(this.joined?5000:10000)){this.lost=true;this.status(this.joined?'CHANNEL_ERROR':'TIMED_OUT');}
   },1000);
   return this;
  }
  pulse(){
   if(this.closed)return;
   if(!this.open){if(!this.ws||this.ws.readyState>1){clearTimeout(this.retry);this.connect();}return;}
   if(Date.now()-this.heard>50000){this.drop(this.ws);return;}
   try{this.ws.send('ping');}catch{this.drop(this.ws);}
  }
  connect(){
   if(this.closed)return;
   let ws;try{ws=new WebSocket(API.replace(/^http/,'ws')+'/rt/'+encodeURIComponent(this.name)+'?key='+encodeURIComponent(this.key));}catch{return;}
   this.ws=ws;
   ws.onmessage=({data})=>{
    if(ws!==this.ws||this.closed)return;
    this.heard=Date.now();if(data==='pong')return;
    let d;try{d=JSON.parse(data);}catch{return;}
    if(d.t==='b')this.emit('broadcast',d.e,{type:'broadcast',event:d.e,payload:d.p});
    else if(d.t==='ps'){this.peers=d.s||{};this.emit('presence','sync',{event:'sync'});}
    else if(d.t==='ack'){this.waiting.get(d.r)?.('ok');this.waiting.delete(d.r);}
    else if(d.t==='ok'){
     this.open=true;this.tries=0;this.peers=d.s||{};
     const fresh=!this.joined||this.lost;this.joined=true;this.lost=false;
     if(fresh)this.status('SUBSCRIBED');else if(this.meta)this.raw({t:'track',m:this.meta});
     const now=Date.now();for(const [at,text]of this.queue.splice(0))if(now-at<6000)ws.send(text);
    }
   };
   ws.onclose=ws.onerror=()=>this.drop(ws);
  }
  drop(ws){
   if(ws!==this.ws||this.closed)return;
   if(this.open)this.downSince=Date.now();
   this.open=false;this.ws=null;ws.onclose=ws.onerror=ws.onmessage=null;try{ws.close();}catch{}
   clearTimeout(this.retry);this.retry=setTimeout(()=>this.connect(),Math.min(8000,300*2**this.tries++));
  }
  raw(o){const text=JSON.stringify(o);if(this.open){try{this.ws.send(text);return;}catch{}}this.queue.push([Date.now(),text]);if(this.queue.length>60)this.queue.shift();}
  confirm(o){const r=++this.seq;return new Promise(done=>{this.waiting.set(r,done);setTimeout(()=>{if(this.waiting.delete(r))done('timed out');},9000);this.raw({...o,r});});}
  send(m){
   if(this.closed)return Promise.resolve('error');
   const o={t:'b',e:m.event,p:m.payload,self:this.self||undefined};
   if(this.ack)return this.confirm(o);
   this.raw(o);return Promise.resolve('ok');
  }
  track(meta){this.meta=meta;return this.confirm({t:'track',m:meta});}
  untrack(){this.meta=null;return this.confirm({t:'untrack'});}
  presenceState(){return this.peers;}
  unsubscribe(){
   if(this.closed)return Promise.resolve('ok');
   this.closed=true;this.open=false;clearInterval(this.beat);clearInterval(this.watch);clearTimeout(this.retry);
   document.removeEventListener('visibilitychange',this.wake);window.removeEventListener('online',this.wake);
   for(const done of this.waiting.values())done('ok');this.waiting.clear();
   try{this.ws?.close(1000);}catch{}
   this.status('CLOSED');return Promise.resolve('ok');
  }
 }

 let googleUser=null;
 const db={
  from:t=>new Query(t),
  async rpc(name,args){
   if(name==='google_login')return{data:googleUser,error:googleUser?null:{code:'42501',message:'Přihlas se přes Google.'},status:googleUser?200:401};
   const r=await call('/rpc/'+name,args);adopt(Array.isArray(r.data)?r.data[0]:r.data);return r;
  },
  auth:{
   async signInWithIdToken({token,nonce}){
    const r=await call('/rpc/google_login',{token,nonce});if(r.error)return{data:{session:null},error:r.error};
    adopt(r.data);googleUser=r.data;return{data:{session:{user:{id:r.data.id}}},error:null};
   },
   onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}}),
   getSession:async()=>({data:{session:null},error:null}),
   signOut:async()=>({error:null})
  },
  storage:{from:()=>({
   upload:(path,file)=>call('/avatar',null,file),
   getPublicUrl:path=>({data:{publicUrl:API+'/avatars/'+encodeURIComponent(String(path).split('/')[0])}})
  })},
  channel:(name,o)=>new Channel(name,o?.config),
  removeChannel:c=>c?c.unsubscribe():Promise.resolve('ok')
 };
 window.supabase={createClient:()=>db};

 // A stored profile is display data, not proof of identity.
 try{
  localStorage.removeItem('itq_verified_session_v1');
  const user=JSON.parse(localStorage.getItem('itq_user')||'null'),s=session();
  if(user&&!user.guest&&(!s||s.userId!==user.id)){
   localStorage.removeItem('itq_user');clear();
   if(!['/','/index.html'].includes(location.pathname))location.replace('/index.html');
  }
 }catch{clear();}
 window.addEventListener('storage',e=>{if(e.key==='itq_user'&&(!e.newValue||e.newValue==='null'))clear();});
 window.indyVerifiedLogout=async()=>{try{if(session())await call('/rpc/logout');}finally{clear();try{localStorage.removeItem('itq_user');}catch{}}};
 document.addEventListener('click',e=>{const b=e.target.closest?.('button');if(b&&/odhlásit/i.test(b.textContent))void window.indyVerifiedLogout().catch(()=>{});},true);
})();
