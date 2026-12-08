import test from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import { createTownRoomService } from '../services/town-rooms/server.mjs';
import { connectStandaloneCoop } from '../ro-survivors-frontend-2026-12-02/standalone-coop-client.js';
import { coopEndpoint, coopLook, validCoopData } from '../ro-survivors-frontend-2026-12-02/standalone-coop-protocol.js';

const look = { job:'swordsman', gender:'m', hair:1, hairColor:0, cloth:0, equip:{ weapon:1101 } };
const delay = ms => new Promise(resolve => setTimeout(resolve,ms));
async function until(check) {
  for (let i = 0; i < 200; i++) { if (check()) return; await delay(10); }
  assert.ok(check(),'Timed out waiting for the co-op protocol');
}
async function fixture(t) {
  const service = await createTownRoomService({ coopPasswordIterations:1000 });
  const address = await service.listen(0,'127.0.0.1');
  const url = `ws://127.0.0.1:${address.port}/coop/v1`, sessions = [];
  t.after(async () => { for (const session of sessions) session.close(); await service.close(); });
  async function player(mode,name,code = '',password = 'test-password') {
    const record = { errors:[], data:[], joins:[], welcome:null, starts:0, ended:0 };
    const world = { state:'playing', events:{onAnnounce(){},onGameOver(){record.ended++;}} };
    const session = connectStandaloneCoop({ url, mode, name, code, password, look, Socket:WebSocket,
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

test('password-protected parties enforce two players, host start, and reject a wrong password',async t => {
  const f = await fixture(t), host = await f.player('create','Host');
  await assert.rejects(f.player('create','<img src=x onerror=1>'),/supported character/);
  host.session.start(); await until(() => host.errors.length); assert.match(host.errors[0],/second player/);
  await assert.rejects(f.player('join','Wrong password',host.session.room.code,'incorrect'),/incorrect/);
  const guest = await f.player('join','Guest',host.session.room.code);
  await until(() => host.session.room.members.length === 2);
  await assert.rejects(f.player('join','Third player',host.session.room.code),/two players/);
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
  await until(() => host.session.closed && guest.session.closed);
  assert.equal(host.data.some(entry => entry.data.k === 'over'),false);
  assert.equal(host.ended,1); assert.equal(guest.ended,1);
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
