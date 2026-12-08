import { randomBytes, createHash, pbkdf2 as derive, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { WebSocketServer, WebSocket } from 'ws';
import { cleanText } from '../../ro-survivors-frontend-2026-12-02/standalone-town-protocol.js';
import { COOP_VERSION, COOP_STAGE, COOP_PLAYERS, COOP_MIN_PLAYERS, COOP_RECONNECT_SECONDS, COOP_MAX_PACKET, coopLook, validCoopData } from '../../ro-survivors-frontend-2026-12-02/standalone-coop-protocol.js';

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
  const member = peer => ({ mid:peer.mid, name:peer.name, look:peer.look, connected:!!peer.connection });
  const state = room => ({ code:room.code, stage:COOP_STAGE, phase:room.phase, host:1, members:[...room.members].map(member), paused:room.paused });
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
  const leave = peer => {
    const room = peer?.room;
    if (!room) return;
    if (room.phase !== 'waiting' || peer.mid === 1) return closeRoom(room, peer.mid === 1 ? 'host_left' : 'partner_left');
    clearTimeout(peer.expiry); tokens.delete(peer.tokenKey); peer.room = null;
    room.members.delete(peer); room.entered.delete(peer); update(room);
  };
  const restore = room => {
    if (!room.paused || room.phase !== 'playing' || room.sync || [...room.members].some(peer => !peer.connection || peer.resumePending || !room.entered.has(peer))) return;
    if ([...room.members].some(peer => peer.ack < room.floor)) return closeRoom(room, 'history_lost');
    room.sync = 'replay'; room.ready.clear();
    for (const peer of room.members) {
      send(peer, { t:'runRestore', epoch:room.epoch, room:state(room) });
      for (const entry of room.journal) if (entry.seq > peer.ack && entry.from !== peer.mid) send(peer, entry);
      send(peer, { t:'runReplayDone', epoch:room.epoch, seq:room.seq });
      peer.needsReplay = false;
    }
  };
  const disconnect = connection => {
    const peer = connection.peer;
    if (!peer || peer.connection !== connection || !peer.room) return;
    peer.connection = null; peer.needsReplay = true;
    const room = peer.room;
    if (closing || room.version === 1 || room.phase === 'finished' || connection.terminal) return leave(peer);
    peer.expiry = setTimeout(() => leave(peer), grace); peer.expiry.unref();
    if (room.phase === 'playing') {
      room.paused = true; room.sync = null; room.epoch++; room.ready.clear();
      broadcast(room, { t:'runPause', epoch:room.epoch, seconds:Math.ceil(grace/1000), mid:peer.mid });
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
    if (![1,COOP_VERSION].includes(input.v)) throw new CoopError('version');
    if (!look || !name || /[<>&]/.test(name) || typeof input.name !== 'string' || input.name.length > 24) throw new CoopError('character');
    return {name,look};
  };
  const remember = (room, value) => {
    const bytes = Buffer.byteLength(JSON.stringify(value));
    room.journal.push(value); room.bytes += bytes;
    while (room.bytes > journalLimit || room.journal.length > 4096) {
      const removed = room.journal.shift(); room.bytes -= Buffer.byteLength(JSON.stringify(removed)); room.floor = removed.seq;
    }
  };
  async function receive(connection, data, binary) {
    if (binary) throw new CoopError('message');
    let input;
    try { input = JSON.parse(data.toString()); } catch { throw new CoopError('message'); }
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new CoopError('message');
    if (data.length > 16384 && input.t !== 'run' && input.t !== 'syncEntities') throw new CoopError('message');
    if (input.t === 'ping') { sendSocket(connection.ws, {t:'pong'}); return; }
    if (input.t === 'resume') {
      if (connection.peer || input.v !== COOP_VERSION || typeof input.token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(input.token)) throw new CoopError('resume');
      checkAttempt(connection);
      const peer = tokens.get(tokenKey(input.token));
      if (!peer?.room || peer.room.code !== input.code || peer.room.phase === 'finished') throw new CoopError('resume');
      const previous = peer.connection;
      peer.connection = connection; connection.peer = peer; peer.resumePending = true; clearTimeout(peer.expiry); clearTimeout(connection.authTimer);
      peer.needsReplay = true;
      if (peer.room.phase === 'playing' && !peer.room.paused) {
        peer.room.paused = true; peer.room.sync = null; peer.room.epoch++;
        broadcast(peer.room,{t:'runPause',epoch:peer.room.epoch,seconds:Math.ceil(grace/1000),mid:peer.mid});
      }
      previous?.ws.close(4001, 'replaced');
      send(peer, {t:'resumeWelcome', me:peer.mid, room:state(peer.room), received:peer.received}); update(peer.room); return;
    }
    if (input.t === 'lobbyCreate' || input.t === 'lobbyJoin') {
      if (connection.peer || connection.joining) throw new CoopError('joined');
      checkAttempt(connection); const {name,look} = identity(input);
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
          room = {code,version:input.v,capacity:input.v === 1 ? 2 : COOP_PLAYERS,phase:'waiting',members:new Set(),entered:new Set(),salt,digest,paused:false,epoch:0,sync:null,ready:new Set(),journal:[],seq:0,floor:0,bytes:0};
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
        const peer = {name,look,mid,room,connection,tokenKey:tokenKey(token),ack:0,received:0,resumePending:false,windowAt:0,messages:0,lastChat:-Infinity};
        connection.peer = peer; room.members.add(peer); clearTimeout(connection.authTimer);
        if (room.version === COOP_VERSION) tokens.set(peer.tokenKey,peer);
        send(peer,{t:'lobbyWelcome',me:mid,room:state(room),...(room.version === COOP_VERSION ? {token,seconds:Math.ceil(grace/1000)} : {})}); update(room);
      } finally { connection.joining = false; }
      return;
    }
    const peer = connection.peer, room = peer?.room;
    if (!room || peer.connection !== connection || !room.members.has(peer)) throw new CoopError('not_joined');
    if (input.t === 'lobbyStart') {
      if (peer.mid !== 1) throw new CoopError('not_host');
      if (room.phase !== 'waiting') throw new CoopError('started');
      if (room.members.size < COOP_MIN_PLAYERS || [...room.members].some(p => !p.connection || p.resumePending)) throw new CoopError('players');
      room.phase = 'playing'; update(room); broadcast(room,{t:'runStart',room:state(room)}); return;
    }
    if (input.t === 'runEnter') {
      if (room.phase !== 'playing' || room.entered.has(peer)) throw new CoopError('started');
      const previous = [...room.entered]; room.entered.add(peer);
      send(peer,{t:'runWelcome',me:peer.mid,host:1,mates:previous.map(member)});
      for (const other of previous) send(other,{t:'runJoin',m:member(peer)});
      restore(room); return;
    }
    if (input.t === 'syncJoin') { peer.resumePending = false; restore(room); return; }
    if (input.t === 'ack') {
      if (Number.isSafeInteger(input.seq) && input.seq >= peer.ack && input.seq <= room.seq) peer.ack = input.seq;
      return;
    }
    if (input.t === 'syncReady' || input.t === 'syncApplied') {
      if (input.epoch !== room.epoch || !room.paused || room.sync !== (input.t === 'syncReady' ? 'replay' : 'applied')) return;
      room.ready.add(peer);
      if (room.ready.size === room.members.size) {
        room.ready.clear();
        if (room.sync === 'replay') { room.sync = 'refresh'; broadcast(room,{t:'runRefreshing',epoch:room.epoch}); send([...room.members][0],{t:'runRefresh',epoch:room.epoch}); }
        else { room.paused = false; room.sync = null; broadcast(room,{t:'runResume',epoch:room.epoch}); update(room); }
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
    if (input.t === 'run') {
      if (room.phase === 'finished') return;
      if (room.phase !== 'playing' || !room.entered.has(peer)) throw new CoopError('not_started');
      if (!validCoopData(input.d,peer.mid === 1)) throw new CoopError('packet');
      if (room.version === COOP_VERSION) {
        if (!Number.isSafeInteger(input.seq) || input.seq < 1 || input.seq > peer.received + 1) throw new CoopError('packet');
        if (input.seq <= peer.received) { send(peer,{t:'runAck',seq:peer.received}); return; }
      }
      const now = performance.now();
      if (now - peer.windowAt >= 1000) { peer.windowAt = now; peer.messages = 0; }
      // Full refresh batches may temporarily exceed the normal tick rate.
      if (++peer.messages > (room.sync === 'refresh' && peer.mid === 1 ? 200 : 120)) throw new CoopError('rate');
      if (input.d.k === 'go' && room.entered.size !== room.members.size) throw new CoopError('players');
      if (room.version === COOP_VERSION) peer.received = input.seq;
      const value = {t:'run',from:peer.mid,d:input.d,...(room.version === COOP_VERSION ? {seq:++room.seq} : {})};
      if (room.version === COOP_VERSION) { remember(room,value); send(peer,{t:'runAck',seq:peer.received}); }
      for (const other of room.entered) if (other !== peer && !other.needsReplay) send(other,value);
      if (input.d.k === 'over') { room.phase = 'finished'; update(room); }
      return;
    }
    if (input.t === 'chat') {
      const text = cleanText(input.text);
      if (!text || typeof input.text !== 'string' || input.text.length > 160) throw new CoopError('message');
      if (performance.now() - peer.lastChat < 900) throw new CoopError('rate');
      peer.lastChat = performance.now(); broadcast(room,{t:'chat',name:peer.name,text}); return;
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
      const limit=connection.peer?.mid===1&&connection.peer.room?.sync==='refresh'?2097152:262144;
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
