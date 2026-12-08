import test from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import { createTownRoomService } from '../services/town-rooms/server.mjs';
import { connectStandaloneCoop } from '../ro-survivors-frontend-2026-12-02/standalone-coop-client.js';
import { coopEndpoint, coopLook, validCoopData, COOP_STAGES } from '../ro-survivors-frontend-2026-12-02/standalone-coop-protocol.js';

const look = { job:'swordsman', gender:'m', hair:1, hairColor:0, cloth:0, equip:{ weapon:1101 } };
const delay = ms => new Promise(resolve => setTimeout(resolve,ms));
async function until(check) {
  for (let i = 0; i < 600; i++) { if (check()) return; await delay(10); }
  assert.ok(check(),'Timed out waiting for the co-op protocol');
}
async function fixture(t, options = {}) {
  const service = await createTownRoomService({ coopPasswordIterations:1000, ...options });
  const address = await service.listen(0,'127.0.0.1');
  const url = `ws://127.0.0.1:${address.port}/coop/v1`, sessions = [];
  t.after(async () => { for (const session of sessions) session.close(); await service.close(); });
  async function player(mode,name,code = '',password = 'test-password', clientOptions = {}) {
    const record = { errors:[], data:[], joins:[], sockets:[], statuses:[], welcome:null, starts:0, ended:0 };
    class Socket extends WebSocket {
      constructor(url) { super(url); record.sockets.push(this); }
      send(value,...args) { if(record.dropEnter&&JSON.parse(value).t==='runEnter')return;return super.send(value,...args); }
      emit(type,...args) { if(type==='message'&&record.dropAcks&&JSON.parse(args[0]).t==='runAck')return true;return super.emit(type,...args); }
    }
    const world = { state:'playing', events:{onAnnounce(){},onGameOver(){record.ended++;}} };
    const session = connectStandaloneCoop({ url, mode, name, code, password, look, facts:{stages:COOP_STAGES,towerMax:60}, Socket, reconnectDelay:50, ...clientOptions,
      onStatus:value => record.statuses.push(value),
      onError:message => record.errors.push(message),
      onStart:() => { record.starts++; },
    });
    record.session = session; record.world = world; sessions.push(session);
    await session.ready;
    record.enter = async ready => {
      world.world3d = { whenReady:() => ready ?? Promise.resolve() };
      session.attach({ status(){}, welcome:(me,host,mates) => { record.welcome = {me,host,mates}; }, join:member => record.joins.push(member), data:(from,data) => record.data.push({from,data}), chat(){}, leave(){}, host(){} });
      await session.bindWorld(world);
    };
    return record;
  }
  return {service,url,player};
}

test('co-op preserves bounded character looks and only permits secure or loopback connections',() => {
  assert.equal(coopLook(look).equip.weapon,1101);
  assert.equal(coopLook({...look,job:'../../remote'}),null);
  assert.equal(coopLook({...look,equip:{weapon:-1}}).equip.weapon,undefined);
  assert.equal(coopEndpoint('wss://example.test/town-rooms/v1?x=1','https://game.test/'),'wss://example.test/coop/v1');
  assert.equal(coopEndpoint('ws://127.0.0.1:8899/town-rooms/v1','http://localhost:8765/'),'ws://127.0.0.1:8899/coop/v1');
  for (const url of ['ws://example.test/','wss://user:password@example.test/','https://example.test/']) assert.throws(() => coopEndpoint(url,'https://game.test/'));
});

test('malformed battle packets and guest authority changes are rejected',() => {
  assert.equal(validCoopData({k:'mobs',n:[],u:[],d:[],g:[]},true),true);
  assert.equal(validCoopData({k:'mobs',n:[],u:[],d:[],g:[]},false),false);
  assert.equal(validCoopData({k:'over',win:true},false),false);
  assert.equal(validCoopData({k:'mobs'},true),false);
  assert.equal(validCoopData({k:'hits',h:[[1,NaN]]},false),false);
  assert.equal(validCoopData({k:'me',x:1,y:1,f:0,hp:10,mhp:10},false),true);
});

test('password-protected parties support two to four players, host start, and reject a wrong password',async t => {
  const f = await fixture(t), host = await f.player('create','Host');
  await assert.rejects(f.player('create','<img src=x onerror=1>'),/supported character/);
  host.session.start(); await until(() => host.errors.length); assert.match(host.errors[0],/at least two/);
  await assert.rejects(f.player('join','Wrong password',host.session.room.code,'incorrect'),/incorrect/);
  const guest = await f.player('join','Guest',host.session.room.code);
  await until(() => host.session.room.members.length === 2);
  const third = await f.player('join','Third player',host.session.room.code);
  const fourth = await f.player('join','Fourth player',host.session.room.code);
  await until(() => host.session.room.members.length === 4);
  assert.deepEqual(host.session.room.members.map(member=>member.mid),[1,2,3,4]);
  await assert.rejects(f.player('join','Fifth player',host.session.room.code),/four players/);
  guest.session.start(); await until(() => guest.errors.length); assert.match(guest.errors[0],/Only the host/);
  host.session.start(); await until(() => host.starts === 1 && guest.starts === 1);
  assert.equal(host.session.room.stage,'prontera');
});

test('both maps must load before the host can share the world; participant IDs come from the server',async t => {
  const f = await fixture(t), host = await f.player('create','Host'), guest = await f.player('join','Guest',host.session.room.code);
  host.session.start(); await until(() => guest.starts === 1);
  let loaded;
  const loading = new Promise(resolve => { loaded = resolve; });
  const waiting = host.enter(loading); await guest.enter(); await until(() => guest.welcome);
  assert.deepEqual(guest.welcome.mates,[],'an unloaded host is not advertised as ready');
  assert.equal(host.session.sendData({k:'go',secs:3}),false);
  loaded(); await waiting; await until(() => host.welcome && guest.joins.length === 1);
  assert.equal(host.welcome.mates[0].mid,2); assert.equal(guest.joins[0].mid,1);
  host.session.sendData({k:'mobs',n:[[1,'poring',0,10,20,50,50]],u:[],d:[],g:[]});
  await until(() => guest.data.length === 1); assert.equal(guest.data[0].from,1);
  guest.session.sendData({k:'hits',h:[[1,7]],from:1});
  await until(() => host.data.length === 1); assert.equal(host.data[0].from,2,'a client cannot impersonate the host');
  host.session.close(); await until(() => guest.session.closed);
  assert.equal(guest.world.state,'over'); assert.equal(guest.ended,1);
});

test('a forged guest victory cannot change the shared world and ends the invalid connection',async t => {
  const f = await fixture(t), host = await f.player('create','Host'), guest = await f.player('join','Guest',host.session.room.code);
  host.session.start(); await until(() => guest.starts === 1); await Promise.all([host.enter(),guest.enter()]);
  await until(() => host.welcome && guest.welcome);
  guest.session.sendData({k:'over',win:true});
  await until(()=>guest.session.closed&&host.session.members.length===1);
  assert.equal(host.data.some(entry=>entry.data.k==='over'),false);
  assert.equal(host.ended,0);assert.equal(guest.ended,1);assert.equal(host.session.closed,false);
});

test('separate private parties never receive each other\'s battle updates',async t => {
  const f = await fixture(t);
  const a = await f.player('create','A'), b = await f.player('join','B',a.session.room.code);
  const c = await f.player('create','C'), d = await f.player('join','D',c.session.room.code);
  a.session.start(); c.session.start(); await until(() => b.starts && d.starts);
  await Promise.all([a.enter(),b.enter(),c.enter(),d.enter()]); await until(() => [a,b,c,d].every(peer => peer.welcome));
  a.session.sendData({k:'me',x:10,y:20,f:0,hp:10,mhp:10}); await until(() => b.data.length === 1); await delay(30);
  assert.equal(c.data.length,0); assert.equal(d.data.length,0);
});

async function startParty(f, count=2) {
  const players=[await f.player('create','Host')];
  for(let i=1;i<count;i++)players.push(await f.player('join',`Guest ${i}`,players[0].session.room.code));
  players[0].session.start();await until(()=>players.every(player=>player.starts));
  await Promise.all(players.map(player=>player.enter()));await until(()=>players.every(player=>player.welcome));
  return players;
}

test('four players receive one shared host world and every teammate can send movement',async t=>{
  const f=await fixture(t), players=await startParty(f,4);
  for(const player of players)assert.equal(player.session.members.length,4);
  players[0].session.sendData({k:'mobs',n:[[1,'poring',0,100,20,30,100]],u:[],d:[],g:[]});
  await until(()=>players.slice(1).every(player=>player.data.length===1));
  players[3].session.sendData({k:'me',x:50,y:25,f:0,hp:10,mhp:10});
  await until(()=>players.slice(0,3).every(player=>player.data.some(packet=>packet.from===4)));
  assert.equal(players[3].data.some(packet=>packet.from===4),false);
});

test('guest reconnection keeps the seat, replays missed rewards once, and restores every player',async t=>{
  const f=await fixture(t),[host,guest]=await startParty(f);
  host.session.sendData({k:'mobs',n:[[1,'poring',0,100,20,30,100]],u:[],d:[],g:[]});
  await until(()=>guest.data.length===1);await delay(120);
  guest.sockets[0].terminate();await until(()=>host.session.members.some(member=>!member.connected));
  const before=guest.data.length;
  host.session.sendData({k:'got',kind:'meat',value:1});
  await until(()=>guest.sockets.length===2&&!guest.session.paused&&!host.session.paused);
  assert.equal(guest.session.me,2);assert.equal(host.session.members.length,2);
  assert.equal(guest.world.state,'playing');assert.equal(guest.ended,0);
  assert.equal(guest.data.filter(packet=>packet.data.k==='got').length,1);
  assert.ok(guest.data.length>before);
  assert.ok(!host.world.standaloneConnectionPaused);
});

test('host reconnection restores all three guests without starting a second battle',async t=>{
  const f=await fixture(t),players=await startParty(f,4),host=players[0];
  host.sockets[0].terminate();await until(()=>players.slice(1).every(player=>player.session.paused));
  players[2].session.sendData({k:'hits',h:[[7,9]]});
  await until(()=>host.sockets.length===2&&players.every(player=>!player.session.paused));
  assert.equal(host.data.filter(packet=>packet.from===3&&packet.data.k==='hits').length,1);
  for(const player of players){assert.equal(player.starts,1);assert.equal(player.ended,0);assert.equal(player.world.state,'playing');}
});

test('resume credentials cannot be guessed or used in another private party',async t=>{
  const f=await fixture(t),[host,guest]=await startParty(f);
  const socket=new WebSocket(f.url);t.after(()=>socket.terminate());
  await new Promise(resolve=>socket.once('open',resolve));
  const error=new Promise(resolve=>socket.once('message',data=>resolve(JSON.parse(data))));
  socket.send(JSON.stringify({t:'resume',v:3,code:host.session.room.code,token:'A'.repeat(43)}));
  assert.equal((await error).code,'resume');await delay(30);
  assert.equal(host.session.closed,false);assert.equal(guest.session.closed,false);
});

test('a seat stays reserved during a lobby disconnect and resumes before start',async t=>{
  const f=await fixture(t),host=await f.player('create','Host'),guest=await f.player('join','Guest',host.session.room.code);
  guest.sockets[0].terminate();await until(()=>host.session.members.some(member=>!member.connected));
  host.session.start();await until(()=>host.errors.length);assert.match(host.errors[0],/connected players/);
  await until(()=>guest.sockets.length===2&&guest.session.online&&!guest.session.paused);
  host.session.start();await until(()=>host.starts&&guest.starts);
});

test('the grace deadline ends a battle when a player cannot reconnect',async t=>{
  const f=await fixture(t,{coopReconnectMs:120}),host=await f.player('create','Host'),guest=await f.player('join','Guest',host.session.room.code,'test-password',{reconnectDelay:500});
  host.session.start();await until(()=>guest.starts);await Promise.all([host.enter(),guest.enter()]);await until(()=>host.welcome&&guest.welcome);
  guest.sockets[0].terminate();await until(()=>guest.session.closed&&host.session.members.length===1);
  assert.equal(host.ended,0);assert.equal(guest.ended,1);assert.equal(host.session.closed,false);
});

test('an exhausted replay journal fails closed instead of silently losing rewards',async t=>{
  const f=await fixture(t,{coopJournalBytes:120}),host=await f.player('create','Host'),guest=await f.player('join','Guest',host.session.room.code,'test-password',{reconnectDelay:200});
  host.session.start();await until(()=>guest.starts);await Promise.all([host.enter(),guest.enter()]);await until(()=>host.welcome&&guest.welcome);
  guest.sockets[0].terminate();await until(()=>guest.session.paused);
  for(let i=0;i<5;i++)host.session.sendData({k:'got',kind:'meat',value:i});
  await until(()=>guest.session.closed&&host.session.members.length===1);
  assert.equal(host.ended,0);assert.equal(guest.ended,1);
});

test('the gateway still supports existing version-one two-player clients during deployment',async t=>{
  const f=await fixture(t),host=await f.player('create','Old host','','test-password',{version:1}),guest=await f.player('join','Old guest',host.session.room.code,'test-password',{version:1});
  await assert.rejects(f.player('join','New client',host.session.room.code),/another game version/);
  host.session.start();await until(()=>guest.starts);await Promise.all([host.enter(),guest.enter()]);await until(()=>host.welcome&&guest.welcome);
  host.session.sendData({k:'me',x:50,y:25,f:0,hp:10,mhp:10});await until(()=>guest.data.length===1);
  guest.sockets[0].terminate();await until(()=>host.session.closed&&guest.session.closed);
});

test('a battle entry lost before the server receives it is resent after reconnect',async t=>{
  const f=await fixture(t),host=await f.player('create','Host');
  const second=await f.player('join','Guest',host.session.room.code);
  host.session.start();await until(()=>second.starts);await host.enter();second.dropEnter=true;await second.enter();
  await delay(30);assert.equal(second.welcome,null);
  second.sockets[0].terminate();await until(()=>second.session.paused);second.dropEnter=false;
  await until(()=>second.sockets.length===2&&second.welcome&&!host.session.paused&&!second.session.paused);
  assert.equal(second.starts,1);assert.equal(second.ended,0);
});

test('a hit received by the server but missing its acknowledgement is not applied twice',async t=>{
  const f=await fixture(t),[host,guest]=await startParty(f);
  guest.dropAcks=true;guest.session.sendData({k:'hits',h:[[3,35]]});
  await until(()=>host.data.some(packet=>packet.data.k==='hits'));
  guest.sockets[0].terminate();await until(()=>guest.session.paused);
  await until(()=>guest.sockets.length===2&&!guest.session.paused&&!host.session.paused);
  assert.equal(host.data.filter(packet=>packet.data.k==='hits').length,1);
});

test('a guest outage does not pause the host or other guests, including a two-player party',async t=>{
  const f=await fixture(t),[host,guest]=await startParty(f);
  guest.sockets[0].terminate();await until(()=>guest.session.paused);
  assert.equal(host.session.paused,false);
  host.session.sendData({k:'me',x:100,y:20,f:0,hp:10,mhp:10});
  await until(()=>guest.sockets.length===2&&!guest.session.paused);
  assert.equal(host.session.closed,false);assert.equal(guest.session.me,2);
});

test('the host can recover while another guest remains offline',async t=>{
  const f=await fixture(t),players=await startParty(f,4),[host,guest]=players;
  guest.sockets[0].terminate();await until(()=>guest.session.paused);
  host.sockets[0].terminate();await until(()=>players.slice(2).every(p=>p.session.paused));
  await until(()=>host.sockets.length===2&&players.slice(2).every(p=>!p.session.paused));
  await until(()=>players.every(p=>!p.session.paused));
  assert.ok(players.every(p=>p.ended===0));
});

test('version-two clients retain their existing all-party pause during a rolling deployment',async t=>{
  const f=await fixture(t),host=await f.player('create','Old host','','test-password',{version:2}),guest=await f.player('join','Old guest',host.session.room.code,'test-password',{version:2});
  host.session.start();await until(()=>guest.starts);await Promise.all([host.enter(),guest.enter()]);await until(()=>host.welcome&&guest.welcome);
  guest.sockets[0].terminate();await until(()=>host.session.paused);
  await until(()=>guest.sockets.length===2&&!host.session.paused&&!guest.session.paused);
});

test('map selection checks every character and never falls back silently to Prontera',async t=>{
  const f=await fixture(t),host=await f.player('create','Host'),guest=await f.player('join','Guest',host.session.room.code,'test-password',{facts:{stages:['prontera'],towerMax:0}});
  host.session.start('pyramid');await until(()=>host.errors.length);assert.match(host.errors.at(-1),/Every player must unlock/);
  assert.equal(host.starts,0);assert.equal(guest.starts,0);
  guest.session.character(look,{stages:COOP_STAGES,towerMax:60});await until(()=>host.session.members.find(m=>m.mid===2).stages.includes('pyramid'));
  host.session.start('pyramid');await until(()=>guest.starts);
  assert.equal(host.session.room.stage,'pyramid');assert.equal(guest.session.room.stage,'pyramid');
});

test('tower parties use one seed and the lowest unlocked floor limit',async t=>{
  const f=await fixture(t),host=await f.player('create','Host'),guest=await f.player('join','Guest',host.session.room.code,'test-password',{facts:{stages:COOP_STAGES,towerMax:30}});
  host.session.start('endless');await until(()=>guest.starts);
  assert.equal(host.session.room.towerMax,30);assert.equal(guest.session.room.seed,host.session.room.seed);
});

test('party members can gather and move privately in town without closing their party',async t=>{
  const f=await fixture(t),host=await f.player('create','Host'),guest=await f.player('join','Guest',host.session.room.code),other=await f.player('create','Other party');
  const h={joins:[],moves:[]},g={joins:[],moves:[]},o={joins:[],moves:[]};
  const handlers=record=>({status(){},welcome(){},join:m=>record.joins.push(m),leave(){},moves:m=>record.moves.push(m),chat(){}});
  host.session.attachTown(()=>({x:10,y:20,f:0}),handlers(h));guest.session.attachTown(()=>({x:11,y:20,f:0}),handlers(g));other.session.attachTown(()=>({x:12,y:20,f:0}),handlers(o));
  await until(()=>h.joins.length===1);guest.session.sendTown({t:'townMove',x:30,y:40,f:1});await until(()=>h.moves.length===1);
  assert.deepEqual(h.moves[0],[[2,30,40,1]]);assert.equal(o.moves.length,0);
  guest.session.detachTown();assert.equal(guest.session.closed,false);
});

test('returning after a battle preserves the party and allows another map with fresh sequence numbers',async t=>{
  const f=await fixture(t),[host,guest]=await startParty(f);
  host.session.sendData({k:'over',win:false});await until(()=>host.session.room.phase==='finished'&&guest.session.room.phase==='finished');
  host.session.detach();guest.session.detach();await until(()=>host.session.room.phase==='waiting'&&guest.session.room.phase==='waiting');
  assert.equal(host.session.closed,false);assert.equal(guest.session.closed,false);assert.equal(host.session.members.length,2);
  host.session.start('payon');await until(()=>host.starts===2&&guest.starts===2);
  host.welcome=guest.welcome=null;await Promise.all([host.enter(),guest.enter()]);await until(()=>host.welcome&&guest.welcome);
  host.session.sendData({k:'me',x:10,y:20,f:0,hp:10,mhp:10});await until(()=>guest.data.some(packet=>packet.data.k==='me'));
  assert.equal(host.session.room.stage,'payon');
});


test('completed parties do not queue further battle ticks while players review their results',async t=>{
  const f=await fixture(t),host=await f.player('create','Host'),guest=await f.player('join','Guest',host.session.room.code);
  await until(()=>host.session.members.length===2);host.session.start();await until(()=>host.starts===1&&guest.starts===1);
  await Promise.all([host.enter(),guest.enter()]);await until(()=>host.welcome&&guest.welcome);
  host.session.sendData({k:'over',win:false});await until(()=>host.session.room.phase==='finished'&&guest.session.room.phase==='finished');
  for(let i=0;i<600;i++)for(const peer of [host,guest])assert.equal(peer.session.sendData({k:'me',x:0,y:0,f:0,hp:100,mhp:100}),false);
  assert.equal(host.session.closed,false);assert.equal(guest.session.closed,false);
  host.session.detach();guest.session.detach();await until(()=>host.session.room.phase==='waiting'&&guest.session.room.phase==='waiting');
  host.session.start('payon');await until(()=>host.starts===2&&guest.starts===2);
  assert.equal(host.session.room.stage,'payon');assert.equal(host.session.closed,false);
});
