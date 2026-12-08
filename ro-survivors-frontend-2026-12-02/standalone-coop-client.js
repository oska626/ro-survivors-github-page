import { installCoopStory, adoptCoopStoryEnemies } from './standalone-coop-story.js';
import { COOP_VERSION, COOP_MIN_PLAYERS, COOP_RECONNECT_SECONDS, parseCoopRoom, validCoopData } from './standalone-coop-protocol.js';
import { installCoopTower, applyCoopTower } from './standalone-coop-tower.js';
import { prepareCoopRefresh, reconcileCoopEntities, refreshCoopHost, readyCoopMates, captureCoopPeerSnapshot, applyCoopEnemyAttributes, alignCoopClock } from './standalone-coop-sync.js';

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
  stage_locked:'Every player must unlock this map before the party can enter.',
});
const errorText = code => COOP_ERRORS[code] ?? 'The party could not complete that request.';

export function connectStandaloneCoop({ url, mode, code = '', password, name, look, onRoom = () => {}, onStart = () => {}, onClosed = () => {}, onError = () => {}, onStatus = () => {}, onTown = () => {}, onNotice = () => {}, facts = {stages:["prontera"],towerMax:0}, Socket = globalThis.WebSocket, timeout = 20000, reconnectDelay = 500, version = COOP_VERSION }) {
  let socket, resolveReady, rejectReady, joined=false, authenticated=false, requestedClose=false, handlers=null, world=null, started=false, entered=false;
  let room=null, me=0, closed=false, endReason='', worldReady=false, token='', seconds=COOP_RECONNECT_SECONDS;
  let retryTimer, deadlineTimer, heartbeatTimer, ackTimer, retryCount=0, retryDeadline=0, lastPong=0, lastSeq=0, outSeq=0, outBytes=0;
  let paused=false, refreshing=false, epoch=0, pauseAt=0, peerEpoch=0, holdOutgoing=false;
  let townHandlers=null,townHello=null,townPlace="prontera";
  const nativeMembers=new Set();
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
  const syncMembers = () => {
    if(!handlers||!room)return;
    for(const id of [...nativeMembers])if(!room.members.some(m=>m.mid===id&&m.connected&&m.active)){handlers.leave?.(id);nativeMembers.delete(id);}
    for(const member of room.members)if(member.mid!==me&&member.connected&&member.active&&!nativeMembers.has(member.mid)){handlers.join(member);nativeMembers.add(member.mid);}
    if(world?.coop)world.coop.expected=room.members.filter(m=>m.mid===me||m.connected&&m.active);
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
    handlers?.status('offline');for(const member of room?.members??[])if(member.mid!==me)townHandlers?.leave(member.mid);townHandlers?.status('offline');status('closed',reason);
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
    if(!world?.coop?.me){const mates=room.members.filter(member=>member.mid!==me&&member.connected&&member.active);handlers?.welcome(me,room.host,mates);nativeMembers.clear();for(const member of mates)nativeMembers.add(member.mid);}else syncMembers();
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
  const peerBarrier=async(value,type)=>{
    const current=()=>!closed&&peerEpoch===value.epoch&&authenticated;
    try{await readyCoopMates(world,current);if(!current())return;send({t:'ack',seq:lastSeq});send({t:type,epoch:peerEpoch});}
    catch(error){finish(error.message);socket?.close();}
  };
  const session = {
    ready,
    get room(){return room;},get me(){return me;},get host(){return room?.host??1;},get members(){return room?.members??[];},get closed(){return closed;},
    get online(){return joined&&!closed&&authenticated&&socket?.readyState===1;},get paused(){return paused;},
    selectStage(stage){return send({t:'lobbyStage',stage});},
    start(stage='prontera'){return send({t:'lobbyStart',stage});},
    character(look,nextFacts){return send({t:'character',look,facts:nextFacts});},
    travelTown(place='prontera',all=false){return session.canTravel&&send({t:'lobbyTown',place,all});},
    get canTravel(){return !world||world.state==='over';},
    get characterFacts(){return facts;},
    detach(){
      if(version<3)return session.close();
      if(!closed&&room?.phase==='playing')return session.close();
      handlers=null;world=null;worldReady=false;entered=false;nativeMembers.clear();send({t:'runExit'});status('online');
    },
    attachTown(hello,next,place='prontera'){townHello=hello;townHandlers=next;townPlace=place;next.status('connecting');send({t:'townEnter',place,...hello()});},
    detachTown(){send({t:'townExit'});townHandlers=null;townHello=null;},
    sendTown(value){if(value.place)townPlace=value.place;return send({...value,place:townPlace});},
    sendData(data){
      if(!entered||closed||room?.phase==='finished')return false;
      if(version===1)return send({t:'run',d:data});
      const packet={t:'run',seq:++outSeq,d:data},bytes=JSON.stringify(packet).length;
      pending.set(packet.seq,packet);outBytes+=bytes;
      if(pending.size>512||outBytes>1048576){finish('Connection lost for too long. This co-op run has ended.');socket?.close();return false;}
      if(!holdOutgoing)send(packet);return true;
    },
    say(text){return send({t:'chat',text});},
    attach(next){handlers=next;nativeMembers.clear();handlers.status(closed?'offline':'connecting');if(!closed&&worldReady&&!entered&&authenticated){entered=true;send({t:'runEnter'});}},
    async bindWorld(next){
      world=next;world.standaloneConnectionPaused=paused;installCoopTower(world,session);installCoopStory(world,session);
      if(endReason)return stopWorld(endReason);
      try{await world.world3d?.whenReady();await world.story?.ready;}catch{finish('The battlefield could not load.');socket?.close();return;}
      if(closed)return stopWorld(endReason);
      worldReady=true;if(handlers&&!entered&&authenticated){entered=true;send({t:'runEnter'});}
    },
    abandon(){send({t:'leave'});stopWorld('You left the co-op party.');session.close();},
    close(){if(closed)return;requestedClose=true;send({t:'leave'});finish('Party closed.');socket?.close(1000,'left');},
  };
  const retry = () => {
    if(closed)return;
    if(!joined || !token || version===1){finish(joined?'Connection lost. This co-op run has ended.':errorText('connection'));return;}
    authenticated=false;holdOutgoing=version>=3;clearInterval(heartbeatTimer);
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
      raw(resume?{t:'resume',v:version,code:room.code,token}:{t:mode==='create'?'lobbyCreate':'lobbyJoin',v:version,code,password,name,look,facts});
      lastPong=Date.now();clearInterval(heartbeatTimer);
      heartbeatTimer=setInterval(()=>{
        if(closed||socket!==next)return;
        if(Date.now()-lastPong>30000){next.close(4000,'retry');retry();}else raw({t:'ping'});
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
        if(version>=3&&room.phase==='waiting'&&started){started=false;lastSeq=outSeq=outBytes=0;pending.clear();}
        for(const [seq,packet] of pending)if(seq<=value.received){outBytes-=JSON.stringify(packet).length;pending.delete(seq);}
        if(version<3)flush();send({t:'syncJoin'});
        if(!started)begin(room);
        if(worldReady&&handlers&&!entered){entered=true;send({t:'runEnter'});}
        if(room.phase==='waiting'){holdOutgoing=false;flush();unpause();if(townHello)send({t:'townEnter',place:townPlace,...townHello()});}
        onRoom(room);return;
      }
      if(value.t==='lobby'){
        const parsed=parseCoopRoom(value.room);
        if(parsed&&parsed.code===room.code&&parsed.members.some(member=>member.mid===me)){room=parsed;if(version>=3)syncMembers();onRoom(room);}
      }else if(value.t==='runStart'){
        const parsed=parseCoopRoom(value.room);if(parsed&&parsed.code===room.code)begin(parsed);
      }else if(value.t==='runWelcome'&&handlers&&value.me===me&&value.host===room.host&&Array.isArray(value.mates)){
        const mates=value.mates.map(peer=>room.members.find(member=>member.mid===peer?.mid&&member.mid!==me));
        if(mates.some(member=>!member))return;
        handlers.welcome(me,room.host,mates);nativeMembers.clear();for(const member of mates)nativeMembers.add(member.mid);handlers.status('online');
      }else if(value.t==='runJoin'&&handlers){
        const member=room.members.find(entry=>entry.mid===value.m?.mid&&entry.mid!==me);if(member){handlers.join(member);nativeMembers.add(member.mid);}
      }else if(value.t==='run'&&handlers&&value.from!==me&&room.members.some(member=>member.mid===value.from)&&validCoopData(value.d,value.from===room.host)){
        if(version!==1){if(!Number.isSafeInteger(value.seq)||value.seq<=lastSeq)return;lastSeq=value.seq;ack();}
        alignCoopClock(world,value.d.ct);adoptCoopStoryEnemies(world,value.d);if(value.d.k==='over'&&world)world.standaloneHostFinish=true;
        if(refreshing)prepareCoopRefresh(world,value.d);
        if(value.d.k==='tower')applyCoopTower(world,value.d);else{handlers.data(value.from,value.d);applyCoopEnemyAttributes(world,value.d);}
      }else if(value.t==='runAck'){
        for(const [seq,packet] of pending)if(seq<=value.seq){outBytes-=JSON.stringify(packet).length;pending.delete(seq);}
      }else if(value.t==='roundReset'){
        const parsed=parseCoopRoom(value.room);if(!parsed||parsed.code!==room.code)return;
        room=parsed;started=false;entered=false;lastSeq=outSeq=outBytes=0;pending.clear();holdOutgoing=false;paused=false;onRoom(room);
      }else if(value.t==='townTravel'){onTown(value.place);
      }else if(value.t==='townWelcome'&&townHandlers){townHandlers.welcome(me,value.members,false);townHandlers.status('online');
      }else if(value.t==='townJoin'&&townHandlers){townHandlers.join(value.member);
      }else if(value.t==='townLeave'&&townHandlers){townHandlers.leave(value.id);
      }else if(value.t==='townLook'&&townHandlers){townHandlers.look(value.id,value.look);
      }else if(value.t==='townMove'&&townHandlers){townHandlers.moves([[value.id,value.x,value.y,value.f]]);
      }else if(value.t==='runPeerOffline'){
        handlers?.leave?.(value.mid);nativeMembers.delete(value.mid);onNotice(`${value.name} disconnected. The party can keep playing.`);
      }else if(value.t==='runMemberLeft'){
        handlers?.leave?.(value.mid);nativeMembers.delete(value.mid);townHandlers?.leave(value.mid);
      }else if(value.t==='runPeerJoined'){
        const member=room.members.find(m=>m.mid===value.member?.mid);if(member&&handlers){handlers.join({...member,active:true});nativeMembers.add(member.mid);}
      }else if(value.t==='runPeerRestore'){
        const parsed=parseCoopRoom(value.room);if(!parsed||parsed.code!==room.code)return;
        peerEpoch=value.epoch;room=parsed;pause('Restoring your connection to the battle…');welcome();
      }else if(value.t==='runPeerReplayDone'&&value.epoch===peerEpoch){lastSeq=Math.max(lastSeq,value.seq);void peerBarrier(value,'syncPeerReady');
      }else if(value.t==='runPeerRefresh'&&me===room.host){captureCoopPeerSnapshot(world,send,value.target,value.epoch);
      }else if(value.t==='runPeerSnapshotStart'&&value.epoch===peerEpoch){refreshing=true;alignCoopClock(world,value.time);
      }else if(value.t==='runPeerSnapshot'&&value.epoch===peerEpoch&&handlers&&validCoopData(value.d,true)){
        if(value.d.k==='tower')applyCoopTower(world,value.d);else{adoptCoopStoryEnemies(world,value.d);prepareCoopRefresh(world,value.d);handlers.data(room.host,value.d);applyCoopEnemyAttributes(world,value.d);}
      }else if(value.t==='runPeerEntities'&&value.epoch===peerEpoch){reconcileCoopEntities(world,value.enemies,value.pickups);
      }else if(value.t==='runPeerReady'&&value.epoch===peerEpoch){refreshing=false;lastSeq=Math.max(lastSeq,value.seq);void peerBarrier(value,'syncPeerApplied');
      }else if(value.t==='runPeerResume'&&value.epoch===peerEpoch){holdOutgoing=false;flush();unpause();world?.coop?.sendMe();
      }else if(value.t==='runPause'){
        epoch=value.epoch;refreshing=false;pause('Battle paused. Waiting for a teammate to reconnect…');
      }else if(value.t==='runRestore'){
        const parsed=parseCoopRoom(value.room);if(!parsed||parsed.code!==room.code)return;
        epoch=value.epoch;room=parsed;pause('Host connected. Restoring the battle…');welcome();holdOutgoing=false;flush();
      }else if(value.t==='runReplayDone'&&value.epoch===epoch){
        lastSeq=Math.max(lastSeq,value.seq);void barrier(value,'syncReady');
      }else if(value.t==='runRefreshing'&&value.epoch===epoch){refreshing=true;
      }else if(value.t==='runRefresh'&&value.epoch===epoch&&me===room.host){refreshCoopHost(world,send,epoch);
      }else if(value.t==='syncEntities'&&value.epoch===epoch){reconcileCoopEntities(world,value.enemies,value.pickups);
      }else if(value.t==='runReady'&&value.epoch===epoch){lastSeq=Math.max(lastSeq,value.seq);void barrier(value,'syncApplied');
      }else if(value.t==='runResume'&&value.epoch===epoch){unpause();
      }else if(value.t==='chat'&&typeof value.name==='string'&&typeof value.text==='string'){handlers?.chat({name:value.name,text:value.text});townHandlers?.chat({id:value.id,name:value.name,text:value.text,ch:'party'});}
      else if(value.t==='runClosed'){
        const reason=value.reason==='history_lost'?'The battle could not be restored safely. Create a new party.':value.reason==='server_restart'?'The server restarted. This co-op run has ended.':value.reason==='seat_expired'?'Your reconnect seat expired. The rest of the party can keep playing.':value.reason==='partner_left'?'A teammate left or did not reconnect in time. This co-op run has ended.':'The host left or did not reconnect in time. This co-op run has ended.';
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
    close(){this.session.detach();}
  };
}
