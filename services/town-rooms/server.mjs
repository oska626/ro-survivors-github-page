import { createServer } from 'node:http';
import { randomBytes, randomUUID, pbkdf2 as derive, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import { createWhisperIdentity } from '../../ro-survivors-frontend-2026-12-02/standalone-town-whisper.js';
import { cleanText, validPeerId, validWhisperKey } from '../../ro-survivors-frontend-2026-12-02/standalone-town-protocol.js';
import { createCoopGateway } from './coop.mjs';
import { COOP_VERSION, COOP_STAGES } from '../../ro-survivors-frontend-2026-12-02/standalone-coop-protocol.js';

const pbkdf2 = promisify(derive);
const AUTH_SCOPE = 'ro-town-rooms-auth-v1:';
const scopePattern = /^[a-z0-9-]{1,80}$/;
class RoomError extends Error { constructor(code) { super(code); this.code = code; } }
const fail = code => { throw new RoomError(code); };
const titleText = value => typeof value === 'string' ? cleanText(value, 32).replace(/\s+/gu, ' ').trim() : '';
const validPassword = value => typeof value === 'string' && Array.from(value).length >= 4
  && Array.from(value).length <= 32 && !!value.trim();

// Each socket proves possession of the existing town session's ECDH key.
// Room membership and message delivery are enforced here, not in the webpage.
export async function createTownRoomService(options = {}) {
  const identity = await createWhisperIdentity();
  const rooms = new Map(), peers = new Map(), connections = new Set(), failures = new Map();
  const maxClients = options.maxClients ?? 500, iterations = options.passwordIterations ?? 600000;
  const messageInterval = options.messageInterval ?? 650;
  let closing = false, passwordJobs = 0;
  const derivePassword=async(value,salt)=>{
    if(passwordJobs>=32)fail('service_busy');passwordJobs++;
    try{return await pbkdf2(value,salt,iterations,32,'sha256');}finally{passwordJobs--;}
  };
  const peerKey = peer => `${peer.scope}:${peer.id}`;
  const send = (peer, value) => {
    if (peer.ws.readyState !== WebSocket.OPEN) return false;
    if (peer.ws.bufferedAmount > 262144) { peer.ws.close(1013, 'slow_connection'); return false; }
    try { peer.ws.send(JSON.stringify(value)); return true; } catch { return false; }
  };
  const metadata = room => ({ id: room.id, ownerId: room.ownerId, ownerName: room.ownerName,
    title: room.title, count: room.members.size, limit: room.limit, locked: !!room.password });
  const members = room => [...room.members].map(id => peers.get(`${room.scope}:${id}`)).filter(Boolean);
  const roomState = room => ({ ...metadata(room), members: members(room).map(({id,name}) => ({id,name})) });
  const catalog = (scope, value) => {
    for (const peer of peers.values()) if (peer.scope === scope) send(peer, {type:'catalog', ...value});
  };
  const update = room => {
    const state = roomState(room);
    for (const peer of members(room)) send(peer, {type:'room', room:state});
    catalog(room.scope, {upserts:[metadata(room)], removes:[]});
  };
  const closeRoom = (room, reason = 'owner_left') => {
    rooms.delete(room.id);
    for (const peer of members(room)) { peer.roomId = null; send(peer, {type:'room',room:null,reason}); }
    catalog(room.scope, {upserts:[], removes:[room.id]});
  };
  const leave = (peer, reason = 'left') => {
    const room = rooms.get(peer.roomId);
    peer.roomId = null;
    if (!room) return;
    if (room.ownerId === peer.id) return closeRoom(room);
    room.members.delete(peer.id);
    send(peer, {type:'room',room:null,reason});
    update(room);
  };
  const current = peer => {
    const room = rooms.get(peer.roomId);
    if (!room || !room.members.has(peer.id)) return fail('not_in_room');
    return room;
  };
  const owner = peer => {
    const room = current(peer);
    if (room.ownerId !== peer.id) fail('not_owner');
    return room;
  };
  const validateSettings = input => {
    const title = titleText(input.title), limit = input.limit;
    if (!title || Array.from(String(input.title)).length > 32) fail('invalid_title');
    if (!Number.isInteger(limit) || limit < 2 || limit > 20) fail('invalid_limit');
    return {title,limit};
  };
  const passwordHash = async value => {
    if (!validPassword(value) || !value) fail('invalid_password');
    const salt = randomBytes(16);
    return {salt, digest:await derivePassword(value,salt)};
  };
  const checkPassword = async (room, peer, value) => {
    if (!room.password) return;
    const key = `${room.id}:${peer.ip}`, now = Date.now(), attempts = failures.get(key);
    if (attempts && attempts.until > now && attempts.count >= 20) fail('password_wait');
    // Reserve before hashing: parallel attempts must share the same quota.
    const reservation={count:attempts?.until>now?attempts.count+1:1,until:now+30000};
    failures.set(key,reservation);
    if (failures.size > 1000) failures.delete(failures.keys().next().value);
    if (!validPassword(value)) fail('wrong_password');
    const password = room.password;
    const digest = await derivePassword(value,password.salt);
    if (!timingSafeEqual(digest, password.digest)) {
      fail('wrong_password');
    }
    // Password changes while a hash is being checked must not admit with the old one.
    if (room.password !== password) fail('room_changed');
    if(failures.get(key)===reservation)failures.delete(key);
  };
  async function command(peer, input) {
    if (!peer.ready) fail('not_authenticated');
    if(peer.ws.readyState!==WebSocket.OPEN||peers.get(peerKey(peer))!==peer)fail('offline');
    if (input.type === 'create') {
      if (peer.roomId) fail('already_in_room');
      const settings = validateSettings(input);
      const password = input.password ? await passwordHash(input.password) : null;
      if (closing || peers.get(peerKey(peer)) !== peer) fail('offline');
      const room = {id:randomUUID(),scope:peer.scope,ownerId:peer.id,ownerName:peer.name,
        ...settings,password,members:new Set([peer.id]),banned:new Set()};
      rooms.set(room.id,room); peer.roomId=room.id; update(room); return;
    }
    if (input.type === 'join') {
      if (peer.roomId) fail('already_in_room');
      const room = rooms.get(input.roomId);
      if (!room || room.scope !== peer.scope) fail('room_missing');
      if (room.banned.has(peer.id)) fail('kicked');
      if (room.members.size >= room.limit) fail('room_full');
      const admittedPassword=room.password;
      await checkPassword(room,peer,input.password ?? '');
      // This check and insertion are synchronous, so concurrent joins cannot overfill.
      if (closing || peers.get(peerKey(peer)) !== peer) fail('offline');
      if (rooms.get(room.id) !== room) fail('room_missing');
      if(room.password!==admittedPassword)fail('room_changed');
      if (room.banned.has(peer.id)) fail('kicked');
      if (room.members.size >= room.limit) fail('room_full');
      room.members.add(peer.id); peer.roomId=room.id; update(room); return;
    }
    if (input.type === 'leave') { leave(peer); return; }
    if (input.type === 'edit') {
      const room = owner(peer), settings = validateSettings(input);
      if (settings.limit < room.members.size) fail('limit_too_small');
      let password = room.password;
      if (input.passwordMode === 'set') password = await passwordHash(input.password);
      else if (input.passwordMode === 'clear') password = null;
      else if (input.passwordMode !== 'keep') fail('invalid_password');
      if (closing || rooms.get(room.id) !== room || peers.get(peerKey(peer)) !== peer) fail('room_missing');
      if (settings.limit < room.members.size) fail('limit_too_small');
      Object.assign(room,settings,{password}); update(room); return;
    }
    if (input.type === 'kick') {
      const room = owner(peer);
      if (input.peerId === peer.id || !room.members.has(input.peerId)) fail('member_missing');
      const target = peers.get(`${room.scope}:${input.peerId}`);
      room.banned.add(input.peerId);
      if (target) leave(target,'kicked'); else {room.members.delete(input.peerId);update(room);}
      return;
    }
    if (input.type === 'chat') {
      const room = current(peer), text = cleanText(input.text);
      if (typeof input.text !== 'string' || !text || Array.from(input.text).length > 160) fail('invalid_message');
      if (performance.now()-peer.lastChat < messageInterval) fail('message_wait');
      peer.lastChat=performance.now();
      const message={type:'chat',roomId:room.id,messageId:randomUUID(),id:peer.id,name:peer.name,text,at:Date.now()};
      for (const member of members(room)) send(member,message);
      return;
    }
    fail('unknown_command');
  }
  async function receive(peer, data, binary) {
    if (binary) fail('invalid_message');
    let input;
    try { input=JSON.parse(data.toString()); } catch { fail('invalid_message'); }
    if (!input || typeof input !== 'object' || Array.isArray(input)) fail('invalid_message');
    if (input.type === 'hello') {
      if (peer.started) fail('already_authenticated');
      peer.started=true;
      if (input.v !== 1 || !validPeerId(input.id) || !validWhisperKey(input.publicKey)
        || !scopePattern.test(input.scope) || !titleText(input.name)) fail('invalid_identity');
      peer.id=input.id;peer.scope=input.scope;peer.name=cleanText(input.name,24);
      peer.challenge={id:randomUUID(),nonce:randomBytes(32).toString('base64url')};
      let packet;
      try {packet=await identity.seal(input.publicKey,{from:identity.id,to:peer.id,messageId:peer.challenge.id,kind:'message'},AUTH_SCOPE+peer.scope,peer.challenge.nonce);}
      catch {fail('invalid_identity');}
      send(peer,{type:'challenge',publicKey:identity.publicKey,packet}); return;
    }
    if (input.type === 'authenticate') {
      const challenge=peer.challenge;
      if (peer.ready || !challenge || input.challengeId !== challenge.id || typeof input.nonce !== 'string') fail('invalid_identity');
      const received=Buffer.from(input.nonce),expected=Buffer.from(challenge.nonce);
      if(received.length!==expected.length || !timingSafeEqual(received,expected))fail('invalid_identity');
      if(peer.ws.readyState!==WebSocket.OPEN||!connections.has(peer))fail('offline');
      clearTimeout(peer.authTimer);peer.challenge=null;peer.ready=true;
      const previous=peers.get(peerKey(peer));
      if(previous){peer.roomId=previous.roomId;previous.ws.close(4001,'replaced');}
      peers.set(peerKey(peer),peer);
      send(peer,{type:'ready',id:peer.id});
      send(peer,{type:'catalog',reset:true,upserts:[...rooms.values()].filter(r=>r.scope===peer.scope).map(metadata),removes:[]});
      if(peer.roomId&&rooms.has(peer.roomId))update(rooms.get(peer.roomId));
      return;
    }
    if (!Number.isSafeInteger(input.requestId) || input.requestId<1) fail('invalid_request');
    await command(peer,input);
    send(peer,{type:'result',requestId:input.requestId,ok:true});
  }
  const server=createServer((request,response)=>{
    if(request.method==='GET'&&request.url?.split('?')[0]==='/coop/healthz'){
      response.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});response.end(JSON.stringify({ok:true,version:COOP_VERSION,stage:'prontera',stages:COOP_STAGES,players:4,reconnectSeconds:60,reconnectPause:'host-only',supportedProtocols:[1,2,3]}));return;
    }
    if(request.method==='GET'&&request.url?.split('?')[0]==='/town-rooms/healthz'){
      response.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});response.end('{"ok":true}');
    }else{response.writeHead(404);response.end();}
  });
  const wss=new WebSocketServer({noServer:true,maxPayload:16384,perMessageDeflate:false});
  const coop=createCoopGateway(options);
  server.on('upgrade',(request,socket,head)=>{
    if(!closing&&request.url?.split('?')[0]==='/coop/v1'){coop.handleUpgrade(request,socket,head);return;}
    if(closing||connections.size>=maxClients||request.url?.split('?')[0]!=='/town-rooms/v1'){
      socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');return;
    }
    wss.handleUpgrade(request,socket,head,ws=>wss.emit('connection',ws,request));
  });
  wss.on('connection',(ws,request)=>{
    const peer={ws,ip:options.trustProxy?String(request.headers['x-ro-client-ip']??request.socket.remoteAddress):request.socket.remoteAddress,ready:false,started:false,roomId:null,lastChat:-Infinity,
      alive:true,queued:0,chain:Promise.resolve()};
    connections.add(peer);
    peer.authTimer=setTimeout(()=>ws.close(4003,'authentication_timeout'),options.challengeTimeout??10000);
    peer.authTimer.unref();
    ws.on('pong',()=>{peer.alive=true;});
    ws.on('error',()=>{});
    ws.on('message',(data,binary)=>{
      if(++peer.queued>16){ws.close(1008,'too_many_requests');return;}
      peer.chain=peer.chain.then(()=>receive(peer,data,binary)).catch(error=>{
        if(!peer.ready){ws.close(4003,error instanceof RoomError?error.code:'invalid_identity');return;}
        let requestId;try{requestId=JSON.parse(data.toString()).requestId;}catch{}
        send(peer,{type:'result',requestId,ok:false,code:error instanceof RoomError?error.code:'server_error'});
      }).finally(()=>{peer.queued--;});
    });
    ws.on('close',()=>{
      clearTimeout(peer.authTimer);connections.delete(peer);
      if(peer.ready&&peers.get(peerKey(peer))===peer){leave(peer,'disconnected');peers.delete(peerKey(peer));}
    });
  });
  const heartbeat=setInterval(()=>{
    for(const peer of connections){if(peer.ws.readyState!==WebSocket.OPEN)continue;if(!peer.alive)peer.ws.terminate();else{peer.alive=false;peer.ws.ping();}}
  },options.heartbeatInterval??25000);heartbeat.unref();
  return {
    server,
    async listen(port=0,host='127.0.0.1'){await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,host,resolve);});return server.address();},
    async close(){closing=true;clearInterval(heartbeat);for(const peer of connections)peer.ws.terminate();await coop.close();await Promise.all([new Promise(r=>wss.close(r)),new Promise(r=>server.close(r))]);},
  };
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const service=await createTownRoomService({trustProxy:process.env.TRUST_PROXY==='1'});
  const address=await service.listen(Number(process.env.PORT??8899),'0.0.0.0');
  console.log(`Town room service listening on ${address.port}`);
  for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>void service.close().then(()=>process.exit(0)));
}
