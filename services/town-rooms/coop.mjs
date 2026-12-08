import { randomBytes, pbkdf2 as derive, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { WebSocketServer, WebSocket } from 'ws';
import { cleanText } from '../../ro-survivors-frontend-2026-12-02/standalone-town-protocol.js';
import { COOP_VERSION, COOP_STAGE, COOP_PLAYERS, COOP_MAX_PACKET, coopLook, validCoopData } from '../../ro-survivors-frontend-2026-12-02/standalone-coop-protocol.js';

const pbkdf2 = promisify(derive);
const passwordValid = value => typeof value === 'string' && value.length >= 4 && value.length <= 32 && !!value.trim();
const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
class CoopError extends Error {}

export function createCoopGateway(options = {}) {
  const wss = new WebSocketServer({ noServer:true, maxPayload:COOP_MAX_PACKET, perMessageDeflate:false });
  const rooms = new Map(), peers = new Set(), attempts = new Map();
  const iterations = options.coopPasswordIterations ?? 600000;
  const maxRooms = options.coopMaxRooms ?? 8;
  let closing = false, hashing = 0;
  const send = (peer, value) => {
    if (peer.ws.readyState !== WebSocket.OPEN) return;
    if (peer.ws.bufferedAmount > 524288) return peer.ws.close(1013, 'slow_connection');
    peer.ws.send(JSON.stringify(value));
  };
  const member = peer => ({ mid:peer.mid, name:peer.name, look:peer.look });
  const state = room => ({ code:room.code, stage:COOP_STAGE, phase:room.phase, host:1, members:[...room.members].map(member) });
  const broadcast = (room, value, except) => { for (const peer of room.members) if (peer !== except) send(peer, value); };
  const update = room => broadcast(room, { t:'lobby', room:state(room) });
  const closeRoom = (room, reason) => {
    if (!rooms.delete(room.code)) return;
    for (const peer of room.members) {
      peer.room = null;
      send(peer, { t:'runClosed', reason });
      peer.ws.close(1000, reason);
    }
    room.members.clear();
  };
  const leave = peer => {
    const room = peer.room;
    peer.room = null;
    if (!room) return;
    if (room.phase !== 'waiting' || peer.mid === 1) return closeRoom(room, peer.mid === 1 ? 'host_left' : 'partner_left');
    room.members.delete(peer); room.entered.delete(peer); update(room);
  };
  const hash = async (password, salt) => {
    if (hashing >= 8) throw new CoopError('busy');
    hashing++;
    try { return await pbkdf2(password, salt, iterations, 32, 'sha256'); }
    finally { hashing--; }
  };
  const checkAttempt = peer => {
    const now = Date.now(), previous = attempts.get(peer.ip);
    const entry = previous?.until > now ? previous : { count:0, until:now + 30000 };
    if (++entry.count > 20) throw new CoopError('wait');
    attempts.set(peer.ip, entry);
    if (attempts.size > 1000) attempts.delete(attempts.keys().next().value);
  };
  const connectIdentity = (peer, input) => {
    const look = coopLook(input.look), name = cleanText(input.name, 24);
    if (input.v !== COOP_VERSION || !look || !name || /[<>&]/.test(name) || typeof input.name !== 'string' || input.name.length > 24) throw new CoopError('character');
    peer.name = name; peer.look = look;
  };
  async function receive(peer, data, binary) {
    if (binary) throw new CoopError('message');
    let input;
    try { input = JSON.parse(data.toString()); } catch { throw new CoopError('message'); }
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new CoopError('message');
    if (data.length > 16384 && input.t !== 'run') throw new CoopError('message');
    if (input.t === 'lobbyCreate' || input.t === 'lobbyJoin') {
      if (peer.room || peer.joining) throw new CoopError('joined');
      checkAttempt(peer); connectIdentity(peer, input);
      if (!passwordValid(input.password)) throw new CoopError('password');
      peer.joining = true;
      try {
        let room;
        if (input.t === 'lobbyCreate') {
          if (rooms.size + hashing >= maxRooms) throw new CoopError('busy');
          const salt = randomBytes(16), digest = await hash(input.password, salt);
          if (closing || peer.ws.readyState !== WebSocket.OPEN) return;
          let code;
          do { code = [...randomBytes(8)].map(byte => alphabet[byte % alphabet.length]).join(''); } while (rooms.has(code));
          room = { code, phase:'waiting', members:new Set(), entered:new Set(), salt, digest };
          rooms.set(code, room); peer.mid = 1;
        } else {
          const code = typeof input.code === 'string' ? input.code.trim().toUpperCase() : '';
          room = rooms.get(code);
          if (!room) throw new CoopError('missing');
          if (room.phase !== 'waiting') throw new CoopError('started');
          if (room.members.size >= COOP_PLAYERS) throw new CoopError('full');
          const digest = await hash(input.password, room.salt);
          if (!timingSafeEqual(digest, room.digest)) throw new CoopError('wrong_password');
          if (closing || peer.ws.readyState !== WebSocket.OPEN) return;
          if (rooms.get(code) !== room) throw new CoopError('missing');
          if (room.phase !== 'waiting') throw new CoopError('started');
          if (room.members.size >= COOP_PLAYERS) throw new CoopError('full');
          peer.mid = 2;
        }
        peer.room = room; room.members.add(peer); clearTimeout(peer.authTimer);
        send(peer, { t:'lobbyWelcome', me:peer.mid, room:state(room) }); update(room);
      } finally { peer.joining = false; }
      return;
    }
    const room = peer.room;
    if (!room || !room.members.has(peer)) throw new CoopError('not_joined');
    if (input.t === 'lobbyStart') {
      if (peer.mid !== 1) throw new CoopError('not_host');
      if (room.phase !== 'waiting') throw new CoopError('started');
      if (room.members.size !== COOP_PLAYERS) throw new CoopError('players');
      room.phase = 'playing'; update(room);
      broadcast(room, { t:'runStart', room:state(room) }); return;
    }
    if (input.t === 'runEnter') {
      if (room.phase !== 'playing' || room.entered.has(peer)) throw new CoopError('started');
      const previous = [...room.entered]; room.entered.add(peer);
      send(peer, { t:'runWelcome', me:peer.mid, host:1, mates:previous.map(member) });
      for (const other of previous) send(other, { t:'runJoin', m:member(peer) });
      return;
    }
    if (input.t === 'run') {
      if (room.phase === 'finished') return;
      if (room.phase !== 'playing' || !room.entered.has(peer)) throw new CoopError('not_started');
      const now = performance.now();
      if (now - peer.windowAt >= 1000) { peer.windowAt = now; peer.messages = 0; }
      if (++peer.messages > 120) throw new CoopError('rate');
      if (!validCoopData(input.d, peer.mid === 1)) throw new CoopError('packet');
      if (input.d.k === 'go' && room.entered.size !== COOP_PLAYERS) throw new CoopError('players');
      for (const other of room.entered) if (other !== peer) send(other, { t:'run', from:peer.mid, d:input.d });
      if (input.d.k === 'over') { room.phase = 'finished'; update(room); }
      return;
    }
    if (input.t === 'chat') {
      const text = cleanText(input.text);
      if (!text || typeof input.text !== 'string' || input.text.length > 160) throw new CoopError('message');
      if (performance.now() - peer.lastChat < 900) throw new CoopError('rate');
      peer.lastChat = performance.now(); broadcast(room, { t:'chat', name:peer.name, text }); return;
    }
    if (input.t === 'leave') { leave(peer); peer.ws.close(1000, 'left'); return; }
    throw new CoopError('message');
  }
  wss.on('connection', (ws, request) => {
    const peer = { ws, ip:request.socket.remoteAddress, room:null, joining:false, alive:true, queue:0, chain:Promise.resolve(), windowAt:0, messages:0, lastChat:-Infinity };
    peers.add(peer);
    peer.authTimer = setTimeout(() => ws.close(4003, 'join_timeout'), 20000); peer.authTimer.unref();
    ws.on('pong', () => { peer.alive = true; }); ws.on('error', () => {});
    ws.on('message', (data, binary) => {
      if (++peer.queue > 16) return ws.close(1008, 'too_many_requests');
      peer.chain = peer.chain.then(() => receive(peer, data, binary)).catch(error => {
        send(peer, { t:'error', code:error instanceof CoopError ? error.message : 'server' });
        if (error instanceof CoopError && ['packet','rate'].includes(error.message)) ws.close(1008, error.message);
      }).finally(() => { peer.queue--; });
    });
    ws.on('close', () => { clearTimeout(peer.authTimer); peers.delete(peer); leave(peer); });
  });
  const heartbeat = setInterval(() => {
    for (const peer of peers) {
      if (!peer.alive) peer.ws.terminate();
      else { peer.alive = false; peer.ws.ping(); }
    }
  }, 25000); heartbeat.unref();
  return {
    handleUpgrade(request, socket, head) {
      if (closing || peers.size >= maxRooms * COOP_PLAYERS) return socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
      wss.handleUpgrade(request, socket, head, ws => wss.emit('connection', ws, request));
    },
    async close() { closing = true; clearInterval(heartbeat); for (const peer of peers) peer.ws.terminate(); await new Promise(resolve => wss.close(resolve)); },
  };
}
