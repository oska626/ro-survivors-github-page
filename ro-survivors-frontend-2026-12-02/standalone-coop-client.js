import { COOP_VERSION, COOP_MIN_PLAYERS, COOP_RECONNECT_SECONDS, parseCoopRoom, validCoopData } from './standalone-coop-protocol.js';
import { prepareCoopRefresh, reconcileCoopEntities, refreshCoopHost, readyCoopMates } from './standalone-coop-sync.js';

export const COOP_ERRORS = Object.freeze({
  password:'Use a password between 4 and 32 characters.', wrong_password:'That password is incorrect.',
  missing:'Party not found. Check the code or ask your friend to create a new party.',
  full:'This party already has four players.', started:'This battle has already started.',
  players:'Wait for at least two connected players before starting.', not_host:'Only the host can start the battle.',
  character:'Choose a supported character.', wait:'Too many attempts. Wait 30 seconds and try again.',
  busy:'The server is busy. Please try again shortly.', server:'The server could not complete the request.',
  connection:'Could not connect to the co-op server.', packet:'The connection sent an invalid battle update.',
  version:'Your friend is using another game version. Update both games and create a new party.',
  resume:'This party is no longer available. Create a new party to play again.',
});
const errorText = code => COOP_ERRORS[code] ?? 'The party could not complete that request.';

export function connectStandaloneCoop({ url, mode, code = '', password, name, look, onRoom = () => {}, onStart = () => {}, onClosed = () => {}, onError = () => {}, onStatus = () => {}, Socket = globalThis.WebSocket, timeout = 20000, reconnectDelay = 500, version = COOP_VERSION }) {
  let socket, resolveReady, rejectReady, joined=false, authenticated=false, requestedClose=false, handlers=null, world=null, started=false, entered=false;
  let room=null, me=0, closed=false, endReason='', worldReady=false, token='', seconds=COOP_RECONNECT_SECONDS;
  let retryTimer, deadlineTimer, heartbeatTimer, ackTimer, retryCount=0, retryDeadline=0, lastPong=0, lastSeq=0, outSeq=0, outBytes=0;
  let paused=false, refreshing=false, epoch=0, pauseAt=0;
  const pending = new Map();
  const ready = new Promise((resolve,reject) => { resolveReady=resolve; rejectReady=reject; });
  const raw = value => { if (!closed && socket?.readyState===1) { socket.send(JSON.stringify(value)); return true; } return false; };
  const send = value => authenticated && raw(value);
  const status = (state, message='', countdown=seconds) => onStatus({state,message,seconds:countdown});
  const pause = message => {
    if (!paused) pauseAt=Date.now();
    paused=true; if(world) {world.standaloneConnectionPaused=true;world.releaseKeys?.();}
    status('paused',message);
  };
  const unpause = () => {
    const coop=world?.coop;
    if (paused && coop) {
      for (const roll of coop.rolls.values()) roll.until+=Date.now()-pauseAt;
      if (coop.started) coop.syncPause();
    }
    paused=false; refreshing=false; retryDeadline=0; clearTimeout(deadlineTimer);
    if(world)world.standaloneConnectionPaused=false;
    handlers?.status('online');status('online');
  };
  const stopWorld = message => {
    if (!world || world.state==='over') return;
    world.standaloneConnectionPaused=false;world.state='over';world.events.onAnnounce(message);world.events.onGameOver(false);
  };
  const timer=setTimeout(()=>{finish(errorText('connection'));socket?.close();},timeout);
  const finish = reason => {
    if(closed)return;
    closed=true;endReason=reason;
    clearTimeout(timer);clearTimeout(retryTimer);clearTimeout(deadlineTimer);clearTimeout(ackTimer);clearInterval(heartbeatTimer);
    pending.clear();
    if(!joined)rejectReady(new Error(reason));
    handlers?.status('offline');status('closed',reason);
    if(!requestedClose){stopWorld(reason);onClosed(reason);}
  };
  const ack = () => {
    if(ackTimer || version===1)return;
    ackTimer=setTimeout(()=>{ackTimer=null;send({t:'ack',seq:lastSeq});},100);
  };
  const flush = () => { for(const packet of pending.values())send(packet); };
  const begin = next => {
    if(started || next.phase!=='playing' || next.members.length<COOP_MIN_PLAYERS)return;
    started=true;room=next;onStart(session);
  };
  const welcome = () => {
    if(!world?.coop?.me)handlers?.welcome(me,room.host,room.members.filter(member=>member.mid!==me));
    handlers?.status('online');
  };
  const barrier = async (value, type) => {
    const current=()=>!closed&&epoch===value.epoch&&authenticated;
    try {
      await readyCoopMates(world,current);
      if(!current())return;
      world?.coop?.sendMe();
      send({t:'ack',seq:lastSeq});send({t:type,epoch});
    } catch(error) {finish(error.message);socket?.close();}
  };
  const session = {
    ready,
    get room(){return room;},get me(){return me;},get host(){return room?.host??1;},get members(){return room?.members??[];},get closed(){return closed;},
    get online(){return joined&&!closed&&authenticated&&socket?.readyState===1;},get paused(){return paused;},
    start(){return send({t:'lobbyStart'});},
    sendData(data){
      if(!entered||closed)return false;
      if(version===1)return send({t:'run',d:data});
      const packet={t:'run',seq:++outSeq,d:data},bytes=JSON.stringify(packet).length;
      pending.set(packet.seq,packet);outBytes+=bytes;
      if(pending.size>512||outBytes>1048576){finish('Connection lost for too long. This co-op run has ended.');socket?.close();return false;}
      send(packet);return true;
    },
    say(text){return send({t:'chat',text});},
    attach(next){handlers=next;handlers.status(closed?'offline':'connecting');if(!closed&&worldReady&&!entered&&authenticated){entered=true;send({t:'runEnter'});}},
    async bindWorld(next){
      world=next;world.standaloneConnectionPaused=paused;
      if(endReason)return stopWorld(endReason);
      try{await world.world3d?.whenReady();}catch{finish('The battlefield could not load.');socket?.close();return;}
      if(closed)return stopWorld(endReason);
      worldReady=true;if(handlers&&!entered&&authenticated){entered=true;send({t:'runEnter'});}
    },
    abandon(){send({t:'leave'});stopWorld('You left the co-op party.');session.close();},
    close(){if(closed)return;requestedClose=true;send({t:'leave'});finish('Party closed.');socket?.close(1000,'left');},
  };
  const retry = () => {
    if(closed)return;
    if(!joined || !token || version===1){finish(joined?'Connection lost. This co-op run has ended.':errorText('connection'));return;}
    authenticated=false;clearInterval(heartbeatTimer);
    pause('Connection lost. Reconnecting…');handlers?.status('connecting');
    if(!retryDeadline){retryDeadline=Date.now()+seconds*1000;deadlineTimer=setTimeout(()=>{finish('Reconnection timed out. This co-op run has ended.');socket?.close();},seconds*1000);}
    status('reconnecting','Connection lost. Reconnecting…',Math.max(0,Math.ceil((retryDeadline-Date.now())/1000)));
    clearTimeout(retryTimer);retryTimer=setTimeout(()=>open(true),Math.min(reconnectDelay*2**Math.min(retryCount++,3),4000));
  };
  function open(resume=false){
    let next;
    try{next=new Socket(url);}catch{if(resume)retry();else queueMicrotask(()=>finish(errorText('connection')));return;}
    socket=next;
    next.addEventListener('open',()=>{
      if(closed||socket!==next)return;
      raw(resume?{t:'resume',v:version,code:room.code,token}:{t:mode==='create'?'lobbyCreate':'lobbyJoin',v:version,code,password,name,look});
      lastPong=Date.now();clearInterval(heartbeatTimer);
      heartbeatTimer=setInterval(()=>{
        if(closed||socket!==next)return;
        if(Date.now()-lastPong>6500){next.close(4000,'retry');retry();}else raw({t:'ping'});
      },1500);
    });
    next.addEventListener('message',event=>{
      if(closed||socket!==next||typeof event.data!=='string')return;
      let value;try{value=JSON.parse(event.data);}catch{return;}
      if(!value||typeof value!=='object')return;
      if(value.t==='pong'){lastPong=Date.now();return;}
      if(value.t==='error'){
        const message=errorText(value.code);onError(message);
        if(!joined||resume&&value.code==='resume'||['packet','rate'].includes(value.code)){finish(message);next.close();}return;
      }
      if(value.t==='lobbyWelcome'){
        const parsed=parseCoopRoom(value.room);
        if(joined||!parsed||!parsed.members.some(member=>member.mid===value.me))return;
        joined=true;authenticated=true;me=value.me;room=parsed;token=typeof value.token==='string'?value.token:'';seconds=Number.isFinite(value.seconds)?value.seconds:seconds;
        clearTimeout(timer);onRoom(room);status('online');resolveReady(session);return;
      }
      if(!joined)return;
      if(value.t==='resumeWelcome'){
        const parsed=parseCoopRoom(value.room);
        if(!parsed||parsed.code!==room.code||value.me!==me)return;
        room=parsed;authenticated=true;retryCount=0;entered=value.entered===true;
        for(const [seq,packet] of pending)if(seq<=value.received){outBytes-=JSON.stringify(packet).length;pending.delete(seq);}
        flush();send({t:'syncJoin'});
        if(!started)begin(room);
        if(worldReady&&handlers&&!entered){entered=true;send({t:'runEnter'});}
        if(room.phase==='waiting')unpause();
        onRoom(room);return;
      }
      if(value.t==='lobby'){
        const parsed=parseCoopRoom(value.room);
        if(parsed&&parsed.code===room.code&&parsed.members.some(member=>member.mid===me)){room=parsed;onRoom(room);}
      }else if(value.t==='runStart'){
        const parsed=parseCoopRoom(value.room);if(parsed&&parsed.code===room.code)begin(parsed);
      }else if(value.t==='runWelcome'&&handlers&&value.me===me&&value.host===room.host&&Array.isArray(value.mates)){
        const mates=value.mates.map(peer=>room.members.find(member=>member.mid===peer?.mid&&member.mid!==me));
        if(mates.some(member=>!member))return;
        handlers.welcome(me,room.host,mates);handlers.status('online');
      }else if(value.t==='runJoin'&&handlers){
        const member=room.members.find(entry=>entry.mid===value.m?.mid&&entry.mid!==me);if(member)handlers.join(member);
      }else if(value.t==='run'&&handlers&&value.from!==me&&room.members.some(member=>member.mid===value.from)&&validCoopData(value.d,value.from===room.host)){
        if(version!==1){if(!Number.isSafeInteger(value.seq)||value.seq<=lastSeq)return;lastSeq=value.seq;ack();}
        if(refreshing)prepareCoopRefresh(world,value.d);
        handlers.data(value.from,value.d);
      }else if(value.t==='runAck'){
        for(const [seq,packet] of pending)if(seq<=value.seq){outBytes-=JSON.stringify(packet).length;pending.delete(seq);}
      }else if(value.t==='runPause'){
        epoch=value.epoch;refreshing=false;pause('Battle paused. Waiting for a teammate to reconnect…');
      }else if(value.t==='runRestore'){
        const parsed=parseCoopRoom(value.room);if(!parsed||parsed.code!==room.code)return;
        epoch=value.epoch;room=parsed;pause('Teammates connected. Restoring the battle…');welcome();
      }else if(value.t==='runReplayDone'&&value.epoch===epoch){
        lastSeq=Math.max(lastSeq,value.seq);void barrier(value,'syncReady');
      }else if(value.t==='runRefreshing'&&value.epoch===epoch){refreshing=true;
      }else if(value.t==='runRefresh'&&value.epoch===epoch&&me===room.host){refreshCoopHost(world,send,epoch);
      }else if(value.t==='syncEntities'&&value.epoch===epoch){reconcileCoopEntities(world,value.enemies,value.pickups);
      }else if(value.t==='runReady'&&value.epoch===epoch){lastSeq=Math.max(lastSeq,value.seq);void barrier(value,'syncApplied');
      }else if(value.t==='runResume'&&value.epoch===epoch){unpause();
      }else if(value.t==='chat'&&handlers&&typeof value.name==='string'&&typeof value.text==='string')handlers.chat({name:value.name,text:value.text});
      else if(value.t==='runClosed'){
        const reason=value.reason==='history_lost'?'The battle could not be restored safely. Create a new party.':value.reason==='server_restart'?'The server restarted. This co-op run has ended.':value.reason==='partner_left'?'A teammate left or did not reconnect in time. This co-op run has ended.':'The host left or did not reconnect in time. This co-op run has ended.';
        finish(reason);next.close(1000,'party_closed');
      }
    });
    next.addEventListener('error',()=>{});
    next.addEventListener('close',event=>{
      if(socket!==next||closed)return;
      if([1008,4001,4003].includes(event.code)){finish('The co-op connection was closed. Create a new party.');return;}
      retry();
    });
  }
  open();return session;
}

export function standaloneCoopTransport(session){
  return class{
    constructor(_url,_hello,handlers){this.session=session;session.attach(handlers);}
    get online(){return this.session.online;}
    send(data){return this.session.sendData(data);}
    say(text){return this.session.say(text);}
    close(){this.session.close();}
  };
}
