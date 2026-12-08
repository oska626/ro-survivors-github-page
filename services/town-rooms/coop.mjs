import { randomBytes, createHash, pbkdf2 as derive, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { WebSocketServer, WebSocket } from 'ws';
import { cleanText } from '../../ro-survivors-frontend-2026-12-02/standalone-town-protocol.js';
import { COOP_VERSION, COOP_STAGE, COOP_STAGES, coopCharacterFacts, COOP_PLAYERS, COOP_MIN_PLAYERS, COOP_RECONNECT_SECONDS, COOP_MAX_PACKET, coopLook, validCoopData } from '../../ro-survivors-frontend-2026-12-02/standalone-coop-protocol.js';

const pbkdf2 = promisify(derive);
const passwordValid = value => typeof value === 'string' && value.length >= 4 && value.length <= 32 && !!value.trim();
const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const tokenKey = token => createHash('sha256').update(token).digest('hex');
class CoopError extends Error {}

export function createCoopGateway(options = {}) {
  const wss = new WebSocketServer({ noServer:true, maxPayload:COOP_MAX_PACKET, perMessageDeflate:false });
  const rooms = new Map(), connections = new Set(), attempts = new Map(), tokens = new Map();
  const iterations = options.coopPasswordIterations ?? 600000, maxRooms = options.coopMaxRooms ?? 8;
  const grace = options.coopReconnectMs ?? COOP_RECONNECT_SECONDS * 1000;
  const journalLimit = options.coopJournalBytes ?? 4 * 1024 * 1024;
  let closing = false, hashing = 0;
  const sendSocket = (ws, value) => {
    if (ws?.readyState !== WebSocket.OPEN) return;
    if (ws.bufferedAmount > 524288) return ws.close(1013, 'slow_connection');
    ws.send(JSON.stringify(value));
  };
  const send = (peer, value) => sendSocket(peer.connection?.ws, value);
  const member = peer => ({mid:peer.mid,name:peer.name,look:peer.look,connected:!!peer.connection,active:peer.active,town:peer.town,place:peer.place,stages:peer.facts.stages,towerMax:peer.facts.towerMax});
  const state = room => ({ code:room.code, stage:room.stage,phase:room.phase,host:1,members:[...room.members].map(member),paused:room.paused,run:room.run,seed:room.seed,towerMax:room.towerMax });
  const broadcast = (room, value, except) => { for (const peer of room.members) if (peer !== except) send(peer, value); };
  const update = room => broadcast(room, { t:'lobby', room:state(room) });
  const closeRoom = (room, reason) => {
    if (!rooms.delete(room.code)) return;
    for (const peer of room.members) {
      clearTimeout(peer.expiry); tokens.delete(peer.tokenKey); peer.room = null;
      send(peer, { t:'runClosed', reason }); peer.connection?.ws.close(1000, reason);
    }
    room.members.clear();
  };
  const activePeers = room => [...room.entered].filter(peer=>peer.connection&&peer.active&&!peer.resumePending);
  const townMember = peer => ({id:peer.mid,name:peer.name,look:peer.look,guest:true,...peer.pose});
  const townPeers = peer => [...peer.room.members].filter(other=>other!==peer&&other.connection&&other.town&&other.place===peer.place&&other.pose);
  const resetRound = room => {
    if(room.version<3||room.phase!=='finished'||[...room.members].some(peer=>!peer.town))return;
    room.phase='waiting';room.paused=false;room.sync=null;room.entered.clear();room.ready.clear();room.journal=[];room.bytes=room.seq=room.floor=0;
    for(const peer of room.members){peer.ack=peer.received=0;peer.needsReplay=false;peer.active=true;peer.peerSync=null;}
    broadcast(room,{t:'roundReset',room:state(room)});update(room);
  };
  const leave = peer => {
    const room=peer?.room;if(!room)return;
    if(peer.mid===1||room.version<3&&room.phase!=='waiting')return closeRoom(room,peer.mid===1?'host_left':'partner_left');
    clearTimeout(peer.expiry);tokens.delete(peer.tokenKey);peer.room=null;
    room.members.delete(peer);room.entered.delete(peer);room.ready.delete(peer);
    broadcast(room,{t:'runMemberLeft',mid:peer.mid});broadcast(room,{t:'townLeave',id:peer.mid});
    send(peer,{t:'runClosed',reason:'seat_expired'});peer.connection?.ws.close(1000,'left');
    resetRound(room);update(room);
    if(room.paused){room.sync=null;restore(room);}
  };
  const restore = room => {
    const participants=room.version<3?[...room.members]:[...room.entered].filter(peer=>peer.connection&&!peer.resumePending);
    if(!room.paused||room.phase!=='playing'||room.sync||!participants.length||participants.some(peer=>!peer.connection||peer.resumePending||!room.entered.has(peer))||!participants.some(peer=>peer.mid===1))return;
    if(participants.some(peer=>peer.ack<room.floor))return closeRoom(room,'history_lost');
    room.sync='replay';room.ready.clear();
    for(const peer of participants)peer.active=true;
    for(const peer of participants){
      send(peer,{t:'runRestore',epoch:room.epoch,room:state(room)});
      for(const entry of room.journal)if(entry.seq>peer.ack&&entry.from!==peer.mid)send(peer,entry);
      send(peer,{t:'runReplayDone',epoch:room.epoch,seq:room.seq});peer.needsReplay=false;
    }
  };
  const restorePeer = peer => {
    const room=peer.room;
    if(!room||room.version<3||room.paused||peer.resumePending||!peer.connection||!room.entered.has(peer)||peer.peerSync)return;
    if(peer.ack<room.floor)return leave(peer);
    peer.peerSync='replay';peer.peerEpoch=(peer.peerEpoch??0)+1;
    send(peer,{t:'runPeerRestore',epoch:peer.peerEpoch,room:state(room)});
    for(const entry of room.journal)if(entry.seq>peer.ack&&entry.from!==peer.mid)send(peer,entry);
    send(peer,{t:'runPeerReplayDone',epoch:peer.peerEpoch,seq:room.seq,first:true});
  };
  const disconnect = connection => {
    const peer=connection.peer;if(!peer||peer.connection!==connection||!peer.room)return;
    peer.connection=null;peer.needsReplay=true;peer.active=false;peer.peerSync=null;
    const room=peer.room;
    if(closing||room.version===1||connection.terminal)return leave(peer);
    peer.expiry=setTimeout(()=>leave(peer),grace);peer.expiry.unref();
    broadcast(room,{t:'townLeave',id:peer.mid});
    if(room.phase==='playing'){
      if(peer.mid===1||room.version===2){
        room.paused=true;room.sync=null;room.epoch++;room.ready.clear();
        broadcast(room,{t:'runPause',epoch:room.epoch,seconds:Math.ceil(grace/1000),mid:peer.mid});
      }else{
        broadcast(room,{t:'runPeerOffline',mid:peer.mid,name:peer.name,seconds:Math.ceil(grace/1000)});
        if(room.paused){room.sync=null;room.ready.delete(peer);restore(room);}
      }
    }
    update(room);
  };
  const hash = async (password, salt) => {
    if (hashing >= 8) throw new CoopError('busy');
    hashing++;
    try { return await pbkdf2(password, salt, iterations, 32, 'sha256'); }
    finally { hashing--; }
  };
  const checkAttempt = connection => {
    const now = Date.now(), previous = attempts.get(connection.ip);
    const entry = previous?.until > now ? previous : { count:0, until:now + 30000 };
    if (++entry.count > 20) throw new CoopError('wait');
    attempts.set(connection.ip, entry);
    if (attempts.size > 1000) attempts.delete(attempts.keys().next().value);
  };
  const identity = input => {
    const look = coopLook(input.look), name = cleanText(input.name, 24);
    if (![1,2,COOP_VERSION].includes(input.v)) throw new CoopError('version');
    if (!look || !name || /[<>&]/.test(name) || typeof input.name !== 'string' || input.name.length > 24) throw new CoopError('character');
    return {name,look};
  };
  const remember = (room, value) => {
    const bytes = Buffer.byteLength(JSON.stringify(value));
    room.journal.push(value); room.bytes += bytes;
    while (room.bytes > journalLimit || room.journal.length > (room.version>=3?12000:4096)) {
      const removed = room.journal.shift(); room.bytes -= Buffer.byteLength(JSON.stringify(removed)); room.floor = removed.seq;
    }
  };
  async function receive(connection, data, binary) {
    if (binary) throw new CoopError('message');
    let input;
    try { input = JSON.parse(data.toString()); } catch { throw new CoopError('message'); }
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new CoopError('message');
    if(data.length>16384&&!['run','syncEntities','peerSnapshot','peerSnapshotDone'].includes(input.t)) throw new CoopError('message');
    if (input.t === 'ping') { sendSocket(connection.ws, {t:'pong'}); return; }
    if (input.t === 'resume') {
      if (connection.peer || ![2,COOP_VERSION].includes(input.v) || typeof input.token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(input.token)) throw new CoopError('resume');
      checkAttempt(connection);
      const peer = tokens.get(tokenKey(input.token));
      if (!peer?.room || peer.room.code !== input.code || peer.room.version !== input.v || peer.room.phase === 'finished' && peer.room.version < 3) throw new CoopError('resume');
      const previous = peer.connection;
      peer.connection = connection; connection.peer = peer; peer.resumePending = true; clearTimeout(peer.expiry); clearTimeout(connection.authTimer);
      peer.needsReplay = true;
      if (peer.room.phase === 'playing' && !peer.room.paused && (peer.mid===1||peer.room.version===2)) {
        peer.room.paused = true; peer.room.sync = null; peer.room.epoch++;
        broadcast(peer.room,{t:'runPause',epoch:peer.room.epoch,seconds:Math.ceil(grace/1000),mid:peer.mid});
      }
      previous?.ws.close(4001, 'replaced');
      send(peer,{t:'resumeWelcome',me:peer.mid,room:state(peer.room),received:peer.received,entered:peer.room.entered.has(peer)}); update(peer.room); return;
    }
    if (input.t === 'lobbyCreate' || input.t === 'lobbyJoin') {
      if (connection.peer || connection.joining) throw new CoopError('joined');
      checkAttempt(connection);const {name,look}=identity(input);
      const facts=input.v>=3?coopCharacterFacts(input.facts):{stages:[COOP_STAGE],towerMax:0};if(!facts)throw new CoopError('character');
      if (!passwordValid(input.password)) throw new CoopError('password');
      connection.joining = true;
      try {
        let room, mid = 1;
        if (input.t === 'lobbyCreate') {
          if (rooms.size + hashing >= maxRooms) throw new CoopError('busy');
          const salt = randomBytes(16), digest = await hash(input.password, salt);
          if (closing || connection.ws.readyState !== WebSocket.OPEN) return;
          let code;
          do { code = [...randomBytes(8)].map(byte => alphabet[byte % alphabet.length]).join(''); } while (rooms.has(code));
          room = {stage:COOP_STAGE,run:0,seed:0,towerMax:0,code,version:input.v,capacity:input.v === 1 ? 2 : COOP_PLAYERS,phase:'waiting',members:new Set(),entered:new Set(),salt,digest,paused:false,epoch:0,sync:null,ready:new Set(),journal:[],seq:0,floor:0,bytes:0};
          rooms.set(code,room);
        } else {
          const code = typeof input.code === 'string' ? input.code.trim().toUpperCase() : '';
          room = rooms.get(code);
          if (!room) throw new CoopError('missing');
          if (room.version !== input.v) throw new CoopError('version');
          if (room.phase !== 'waiting') throw new CoopError('started');
          if (room.members.size >= room.capacity) throw new CoopError('full');
          const digest = await hash(input.password, room.salt);
          if (!timingSafeEqual(digest,room.digest)) throw new CoopError('wrong_password');
          if (closing || connection.ws.readyState !== WebSocket.OPEN) return;
          if (rooms.get(code) !== room) throw new CoopError('missing');
          if (room.phase !== 'waiting') throw new CoopError('started');
          if (room.members.size >= room.capacity) throw new CoopError('full');
          while ([...room.members].some(peer => peer.mid === mid)) mid++;
        }
        const token = randomBytes(32).toString('base64url');
        const peer = {name,look,mid,room,connection,facts,active:true,town:false,place:'prontera',pose:null,peerSync:null,tokenKey:tokenKey(token),ack:0,received:0,resumePending:false,windowAt:0,messages:0,lastChat:-Infinity};
        connection.peer = peer; room.members.add(peer); clearTimeout(connection.authTimer);
        if (room.version >= 2) tokens.set(peer.tokenKey,peer);
        send(peer,{t:'lobbyWelcome',me:mid,room:state(room),...(room.version >= 2 ? {token,seconds:Math.ceil(grace/1000)} : {})}); update(room);
      } finally { connection.joining = false; }
      return;
    }
    const peer = connection.peer, room = peer?.room;
    if (!room || peer.connection !== connection || !room.members.has(peer)) throw new CoopError('not_joined');
    if(input.t==='lobbyStage'){if(peer.mid!==1)throw new CoopError('not_host');if(room.phase!=='waiting'||!COOP_STAGES.includes(input.stage))throw new CoopError('started');room.stage=input.stage;update(room);return;}
    if (input.t === 'lobbyStart') {
      if (peer.mid !== 1) throw new CoopError('not_host');
      if (room.phase !== 'waiting') throw new CoopError('started');
      if (room.members.size < COOP_MIN_PLAYERS || [...room.members].some(p => !p.connection || p.resumePending)) throw new CoopError('players');
      const stage=room.version>=3?input.stage??COOP_STAGE:COOP_STAGE;
      if(!COOP_STAGES.includes(stage)||room.version>=3&&[...room.members].some(p=>!p.facts.stages.includes(stage)))throw new CoopError('stage_locked');
      room.stage=stage;room.run++;room.seed=randomBytes(4).readUInt32BE();room.towerMax=stage==='endless'?Math.min(...[...room.members].map(p=>p.facts.towerMax)):0;
      room.phase='playing';for(const p of room.members){p.town=false;p.pose=null;}update(room);broadcast(room,{t:'runStart',room:state(room)});return;
    }
    if (input.t === 'runEnter') {
      if (room.phase !== 'playing' || room.entered.has(peer)) throw new CoopError('started');
      const previous=activePeers(room);room.entered.add(peer);peer.active=!peer.needsReplay;
      send(peer,{t:'runWelcome',me:peer.mid,host:1,mates:previous.map(member)});
      if(peer.active)for(const other of previous)send(other,{t:'runJoin',m:member(peer)});
      restore(room);if(peer.needsReplay&&!room.paused)restorePeer(peer);return;
    }
    if(input.t==='syncJoin'){peer.resumePending=false;if(room.phase==='waiting'){peer.needsReplay=false;peer.active=true;}else if(room.paused)restore(room);else restorePeer(peer);return;}
    if (input.t === 'ack') {
      if (Number.isSafeInteger(input.seq) && input.seq >= peer.ack && input.seq <= room.seq) peer.ack = input.seq;
      return;
    }
    if (input.t === 'syncReady' || input.t === 'syncApplied') {
      if (input.epoch !== room.epoch || !room.paused || room.sync !== (input.t === 'syncReady' ? 'replay' : 'applied')) return;
      room.ready.add(peer);
      if (room.ready.size === (room.version<3?room.members.size:activePeers(room).length)) {
        room.ready.clear();
        if (room.sync === 'replay') { room.sync = 'refresh'; broadcast(room,{t:'runRefreshing',epoch:room.epoch}); send([...room.members][0],{t:'runRefresh',epoch:room.epoch}); }
        else{room.paused=false;room.sync=null;for(const p of activePeers(room))send(p,{t:'runResume',epoch:room.epoch});update(room);for(const p of room.entered)if(p.connection&&!p.active)restorePeer(p);}
      }
      return;
    }
    if (input.t === 'syncEntities' || input.t === 'syncRefreshDone') {
      if (peer.mid !== 1) throw new CoopError('not_host');
      if (!room.paused || room.sync !== 'refresh' || input.epoch !== room.epoch) return;
      if (input.t === 'syncEntities') {
        const ids = list => Array.isArray(list) && list.length <= 10000 && list.every(id => Number.isSafeInteger(id) && id > 0);
        if (!ids(input.enemies) || !ids(input.pickups)) throw new CoopError('packet');
        broadcast(room,input,peer);
      } else { room.sync = 'applied'; room.ready.clear(); broadcast(room,{t:'runReady',epoch:room.epoch,seq:room.seq}); }
      return;
    }
    if(input.t==='character'){
      if(room.version<3||room.phase==='playing')return;
      const facts=coopCharacterFacts(input.facts),look=coopLook(input.look);if(!facts||!look)throw new CoopError('character');
      peer.facts=facts;peer.look=look;for(const other of townPeers(peer))send(other,{t:'townLook',id:peer.mid,look});update(room);return;
    }
    if(input.t==='runExit'){
      if(room.version<3)return;
      if(room.phase==='playing')return leave(peer);
      room.entered.delete(peer);peer.town=true;peer.active=true;resetRound(room);update(room);return;
    }
    if(input.t==='lobbyTown'){
      if(room.version<3||room.phase==='playing')throw new CoopError('started');
      const place=input.place==='southgate'?'southgate':'prontera';
      if(input.all&&peer.mid!==1)throw new CoopError('not_host');
      if(input.all)broadcast(room,{t:'townTravel',place});else send(peer,{t:'townTravel',place});return;
    }
    if(input.t==='townEnter'||input.t==='townMove'||input.t==='townExit'){
      if(room.version<3||room.phase==='playing')return;
      if(input.t==='townExit'){peer.pose=null;broadcast(room,{t:'townLeave',id:peer.mid},peer);return;}
      if(![input.x,input.y].every(n=>typeof n==='number'&&Number.isFinite(n)&&Math.abs(n)<1000000)||!Number.isInteger(input.f)||input.f<0||input.f>255)throw new CoopError('packet');
      if(input.t==='townEnter'){
        broadcast(room,{t:'townLeave',id:peer.mid},peer);peer.town=true;peer.place=input.place==='southgate'?'southgate':'prontera';peer.pose={x:input.x,y:input.y,f:input.f};
        send(peer,{t:'townWelcome',me:peer.mid,members:townPeers(peer).map(townMember)});
        for(const other of townPeers(peer))send(other,{t:'townJoin',member:townMember(peer)});
        resetRound(room);update(room);
      }else if(peer.town&&peer.pose){peer.pose={x:input.x,y:input.y,f:input.f};for(const other of townPeers(peer))send(other,{t:'townMove',id:peer.mid,...peer.pose});}
      return;
    }
    if(input.t==='syncPeerReady'||input.t==='syncPeerApplied'){
      if(room.version<3||input.epoch!==peer.peerEpoch||room.paused)return;
      if(input.t==='syncPeerReady'&&peer.peerSync==='replay'){
        if(room.phase==='finished'){peer.peerSync='applied';send(peer,{t:'runPeerReady',epoch:peer.peerEpoch,seq:room.seq});}
        else{peer.peerSync='refresh';send([...room.members][0],{t:'runPeerRefresh',target:peer.mid,epoch:peer.peerEpoch});}
      }else if(input.t==='syncPeerApplied'&&peer.peerSync==='applied'){
        peer.peerSync=null;peer.needsReplay=false;peer.active=true;
        if(room.phase==='playing')broadcast(room,{t:'runPeerJoined',member:member(peer)},peer);
        send(peer,{t:'runPeerResume',epoch:peer.peerEpoch});update(room);
      }return;
    }
    if(['peerSnapshotStart','peerSnapshot','peerSnapshotDone'].includes(input.t)){
      if(peer.mid!==1)throw new CoopError('not_host');
      const target=[...room.members].find(p=>p.mid===input.target);
      if(!target||target.peerSync!=='refresh'||target.peerEpoch!==input.epoch||room.paused)return;
      if(input.t==='peerSnapshotStart'){target.snapshotSeq=room.seq;if(input.time!==undefined&&(!Number.isFinite(input.time)||input.time<0||input.time>1000000))throw new CoopError('packet');send(target,{t:'runPeerSnapshotStart',epoch:input.epoch,time:input.time});}
      else if(input.t==='peerSnapshot'){
        if(!validCoopData(input.d,true))throw new CoopError('packet');
        send(target,{t:'runPeerSnapshot',epoch:input.epoch,d:input.d});
      }else{
        if(!Number.isSafeInteger(target.snapshotSeq)||target.snapshotSeq<room.floor)return leave(target);
        if(!Array.isArray(input.enemies)||!Array.isArray(input.pickups)||[...input.enemies,...input.pickups].some(id=>!Number.isSafeInteger(id)||id<1))throw new CoopError('packet');
        send(target,{t:'runPeerEntities',epoch:input.epoch,enemies:input.enemies,pickups:input.pickups});
        for(const entry of room.journal)if(entry.seq>target.snapshotSeq&&entry.from!==target.mid)send(target,entry);
        target.peerSync='applied';target.needsReplay=false;send(target,{t:'runPeerReady',epoch:input.epoch,seq:room.seq});
      }return;
    }
    if (input.t === 'run') {
      if (room.phase === 'finished') return;
      if (room.phase !== 'playing' || !room.entered.has(peer)) throw new CoopError('not_started');
      if (!validCoopData(input.d,peer.mid === 1)) throw new CoopError('packet');
      if (room.version >= 2) {
        if (!Number.isSafeInteger(input.seq) || input.seq < 1 || input.seq > peer.received + 1) throw new CoopError('packet');
        if (input.seq <= peer.received) { send(peer,{t:'runAck',seq:peer.received}); return; }
      }
      const now = performance.now();
      if (now - peer.windowAt >= 1000) { peer.windowAt = now; peer.messages = 0; }
      // Full refresh batches may temporarily exceed the normal tick rate.
      if (++peer.messages > (room.sync === 'refresh' && peer.mid === 1 ? 200 : 120)) throw new CoopError('rate');
      if (input.d.k === 'go' && room.version<3 && room.entered.size !== room.members.size) throw new CoopError('players');
      if (room.version >= 2) peer.received = input.seq;
      const value = {t:'run',from:peer.mid,d:input.d,...(room.version >= 2 ? {seq:++room.seq} : {})};
      if (room.version >= 2) { remember(room,value); send(peer,{t:'runAck',seq:peer.received}); }
      for (const other of room.entered) if (other !== peer && !other.needsReplay) send(other,value);
      if (input.d.k === 'over') { room.phase = 'finished'; update(room); }
      return;
    }
    if (input.t === 'chat') {
      const text = cleanText(input.text);
      if (!text || typeof input.text !== 'string' || input.text.length > 160) throw new CoopError('message');
      if (performance.now() - peer.lastChat < 900) throw new CoopError('rate');
      peer.lastChat=performance.now();broadcast(room,{t:'chat',name:peer.name,text,id:peer.mid}); return;
    }
    if (input.t === 'leave') { connection.terminal = true; leave(peer); connection.ws.close(1000,'left'); return; }
    throw new CoopError('message');
  }
  wss.on('connection',(ws,request) => {
    const connection = {ws,ip:request.socket.remoteAddress,peer:null,joining:false,alive:true,queue:0,queueBytes:0,chain:Promise.resolve(),terminal:false};
    connections.add(connection);
    connection.authTimer = setTimeout(() => ws.close(4003,'join_timeout'),20000); connection.authTimer.unref();
    ws.on('pong',() => { connection.alive = true; }); ws.on('error',() => {});
    ws.on('message',(data,binary) => {
      connection.queueBytes+=data.length;
      const limit=connection.peer?.mid===1&&(connection.peer.room?.sync==='refresh'||[...connection.peer.room?.members??[]].some(p=>p.peerSync==='refresh'))?2097152:262144;
      if (++connection.queue > 128 || connection.queueBytes > limit) { connection.terminal = true; return ws.close(1008,'too_many_requests'); }
      connection.chain = connection.chain.then(() => receive(connection,data,binary)).catch(error => {
        const code = error instanceof CoopError ? error.message : 'server'; sendSocket(ws,{t:'error',code});
        if (['packet','rate','resume'].includes(code)) { connection.terminal = true; ws.close(1008,code); }
      }).finally(() => { connection.queue--; connection.queueBytes-=data.length; });
    });
    ws.on('close',() => { clearTimeout(connection.authTimer); connections.delete(connection); disconnect(connection); });
  });
  const heartbeat = setInterval(() => {
    for (const connection of connections) {
      if (!connection.alive) connection.ws.terminate();
      else { connection.alive = false; connection.ws.ping(); }
    }
  },options.coopHeartbeatMs ?? 2000); heartbeat.unref();
  return {
    handleUpgrade(request,socket,head) {
      if (closing || connections.size >= maxRooms * (COOP_PLAYERS + 2)) return socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
      wss.handleUpgrade(request,socket,head,ws => wss.emit('connection',ws,request));
    },
    async close() {
      closing = true; clearInterval(heartbeat);
      for (const room of [...rooms.values()]) closeRoom(room,'server_restart');
      for (const connection of connections) connection.ws.terminate();
      await new Promise(resolve => wss.close(resolve));
    },
  };
}
