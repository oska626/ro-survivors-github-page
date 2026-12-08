import { COOP_VERSION, COOP_PLAYERS, parseCoopRoom, validCoopData } from './standalone-coop-protocol.js';

export const COOP_ERRORS = Object.freeze({
  password:'Use a password between 4 and 32 characters.', wrong_password:'That password is incorrect.',
  missing:'Party not found. Check the code or ask your friend to create a new party.',
  full:'This party already has two players.', started:'This battle has already started.',
  players:'Wait for a second player before starting.', not_host:'Only the host can start the battle.',
  character:'Choose a supported character.', wait:'Too many attempts. Wait 30 seconds and try again.',
  busy:'The server is busy. Please try again shortly.', server:'The server could not complete the request.',
  connection:'Could not connect to the co-op server.', packet:'The connection sent an invalid battle update.',
});
const errorText = code => COOP_ERRORS[code] ?? 'The party could not complete that request.';

export function connectStandaloneCoop({ url, mode, code = '', password, name, look, onRoom = () => {}, onStart = () => {}, onClosed = () => {}, onError = () => {}, Socket = globalThis.WebSocket, timeout = 20000 }) {
  let socket, resolveReady, rejectReady, joined = false, requestedClose = false, handlers = null, world = null, started = false, entered = false;
  let room = null, me = 0, closed = false, endReason = '', worldReady = false;
  const ready = new Promise((resolve,reject) => { resolveReady = resolve; rejectReady = reject; });
  const send = value => { if (!closed && socket?.readyState === 1) { socket.send(JSON.stringify(value)); return true; } return false; };
  const stopWorld = message => {
    if (!world || world.state === 'over') return;
    world.state = 'over'; world.events.onAnnounce(message); world.events.onGameOver(false);
  };
  const finish = reason => {
    if (closed) return;
    closed = true; endReason = reason; clearTimeout(timer);
    if (!joined) rejectReady(new Error(reason));
    handlers?.status('offline');
    if (!requestedClose) { stopWorld(reason); onClosed(reason); }
  };
  const session = {
    ready,
    get room() { return room; }, get me() { return me; }, get host() { return room?.host ?? 1; },
    get members() { return room?.members ?? []; }, get closed() { return closed; },
    get online() { return joined && !closed && socket?.readyState === 1; },
    start() { return send({ t:'lobbyStart' }); },
    sendData(data) { return entered && send({ t:'run', d:data }); },
    say(text) { return send({ t:'chat', text }); },
    attach(next) {
      handlers = next; handlers.status(closed ? 'offline' : 'connecting');
      if (!closed && worldReady && !entered) { entered = true; send({ t:'runEnter' }); }
    },
    async bindWorld(next) {
      world = next;
      if (endReason) return stopWorld(endReason);
      try { await world.world3d?.whenReady(); }
      catch { finish('The battlefield could not load.'); socket?.close(); return; }
      if (closed) return stopWorld(endReason);
      worldReady = true;
      if (handlers && !entered) { entered = true; send({ t:'runEnter' }); }
    },
    close() {
      if (closed) return;
      requestedClose = true; send({ t:'leave' }); finish('Party closed.'); socket?.close(1000, 'left');
    },
  };
  const timer = setTimeout(() => { finish(errorText('connection')); socket?.close(); }, timeout);
  try { socket = new Socket(url); }
  catch { queueMicrotask(() => finish(errorText('connection'))); return session; }
  socket.addEventListener('open', () => send({ t:mode === 'create' ? 'lobbyCreate' : 'lobbyJoin', v:COOP_VERSION, code, password, name, look }));
  socket.addEventListener('message', event => {
    if (closed || typeof event.data !== 'string') return;
    let value;
    try { value = JSON.parse(event.data); } catch { return; }
    if (!value || typeof value !== 'object') return;
    if (value.t === 'error') {
      const message = errorText(value.code); onError(message);
      if (!joined) { finish(message); socket.close(); }
      return;
    }
    if (value.t === 'lobbyWelcome') {
      const next = parseCoopRoom(value.room);
      if (joined || !next || !next.members.some(member => member.mid === value.me)) return;
      joined = true; me = value.me; room = next; clearTimeout(timer); onRoom(room); resolveReady(session); return;
    }
    if (!joined) return;
    if (value.t === 'lobby') {
      const next = parseCoopRoom(value.room);
      if (next && next.code === room.code && next.members.some(member => member.mid === me)) { room = next; onRoom(room); }
    } else if (value.t === 'runStart') {
      const next = parseCoopRoom(value.room);
      if (started || !next || next.code !== room.code || next.phase !== 'playing' || next.members.length !== COOP_PLAYERS) return;
      started = true; room = next; onStart(session);
    } else if (value.t === 'runWelcome' && handlers && value.me === me && value.host === room.host && Array.isArray(value.mates)) {
      const mates = value.mates.map(peer => room.members.find(member => member.mid === peer?.mid && member.mid !== me));
      if (mates.some(member => !member)) return;
      handlers.welcome(me, room.host, mates); handlers.status('online');
    } else if (value.t === 'runJoin' && handlers) {
      const member = room.members.find(entry => entry.mid === value.m?.mid && entry.mid !== me);
      if (member) handlers.join(member);
    } else if (value.t === 'run' && handlers && value.from !== me && room.members.some(member => member.mid === value.from) && validCoopData(value.d, value.from === room.host)) handlers.data(value.from, value.d);
    else if (value.t === 'chat' && handlers && typeof value.name === 'string' && typeof value.text === 'string') handlers.chat({ name:value.name, text:value.text });
    else if (value.t === 'runClosed') {
      const reason = value.reason === 'partner_left' ? 'Your partner disconnected. This co-op run has ended.' : 'The host disconnected. This co-op run has ended.';
      finish(reason); socket.close(1000, 'party_closed');
    }
  });
  socket.addEventListener('error', () => {});
  socket.addEventListener('close', () => finish(joined ? 'Connection lost. This co-op run has ended.' : errorText('connection')));
  return session;
}

export function standaloneCoopTransport(session) {
  return class {
    constructor(_url, _hello, handlers) { this.session = session; session.attach(handlers); }
    get online() { return this.session.online; }
    send(data) { return this.session.sendData(data); }
    say(text) { return this.session.say(text); }
    close() { this.session.close(); }
  };
}
