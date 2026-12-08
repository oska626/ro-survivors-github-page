import { coopTowerState } from './standalone-coop-tower.js';
// Reconnect reconciles the existing world so character progress and skill timers
// stay in memory. Confirmed rewards are replayed before this host refresh.
export function prepareCoopRefresh(world, data) {
  if (!world?.coop?.replica || data.k !== 'mobs') return;
  for (const [id,,,,,,hp] of data.n) {
    if(hp<=0)continue;
    const enemy = world.enemies.find(entry => entry.nid === id);
    world.netDead.delete(id);
    if (enemy?.dead || enemy?.removed) {
      world.vanishEnemy(enemy); enemy.view.destroy({children:true});
      world.enemies = world.enemies.filter(entry => entry !== enemy);
      world.netDead.delete(id);
    } else if (enemy){enemy.hp=enemy.netHp=hp;enemy.killed=false;enemy.netPendingKill=false;}
  }
  // An unconfirmed pickup request can leave its replica hidden or magnetized.
  for (const [id,,x,y] of data.pn ?? []) {
    const pickup = world.pickups.find(entry => entry.nid === id);
    if (pickup && !pickup.dead) { pickup.x=x; pickup.y=y; pickup.magnet=false; pickup.view.visible=true; }
  }
}

export function reconcileCoopEntities(world, enemies, pickups) {
  if (!world?.coop?.replica) return;
  const live = new Set(enemies), drops = new Set(pickups);
  for (const enemy of world.enemies) if (enemy.nid && !live.has(enemy.nid) && !enemy.dead) world.vanishEnemy(enemy);
  for (const pickup of world.pickups) if (pickup.nid && !drops.has(pickup.nid)) world.netPickupGone(pickup.nid);
}

export function refreshCoopHost(world, sendControl, epoch) {
  const coop = world?.coop;
  if (coop?.isHost) {
    coop.known.clear(); coop.prevPos.clear(); coop.knownPk.clear(); coop.resyncAt=0;
    const live = world.enemies.filter(enemy => !enemy.dead && !enemy.removed);
    // The native packet limit is 200 enemy definitions. Continue until every
    // live enemy has a definition, even in a crowded battle.
    for (let i=0;i<=Math.ceil(world.enemies.length/100)+2;i++) {
      coop.sendMobs();
      if (live.every(enemy => coop.known.has(enemy.nid))) break;
    }
    // A host kill just before its socket failed may not have reached a tick.
    // Confirm it before reconciling the live roster; native netPaid prevents
    // rewarding a kill twice on clients that already received it.
    const paid=world.enemies.filter(enemy=>enemy.dead&&enemy.netPaid&&enemy.nid);
    for(let offset=0;offset<paid.length;offset+=200) {
      const batch=paid.slice(offset,offset+200);
      coop.link.send({k:'mobs',n:batch.map(enemy=>[enemy.nid,enemy.def.id,enemy.elite?1:0,Math.round(enemy.maxHp),Math.round(enemy.x),Math.round(enemy.y),0]),u:[],d:batch.map(enemy=>enemy.nid),g:[]});
    }
    const tower=coopTowerState(world);if(tower)coop.link.send(tower);
    coop.link.send({k:'go',secs:coop.started ? 0 : Math.max(0,coop.startIn)});
    sendControl({t:'syncEntities',epoch,enemies:live.map(enemy=>enemy.nid),pickups:world.pickups.filter(pickup=>!pickup.dead&&pickup.nid).map(pickup=>pickup.nid)});
  }
  sendControl({t:'syncRefreshDone',epoch});
}

export async function readyCoopMates(world, stillCurrent) {
  if (!world?.coop) return;
  const deadline = Date.now()+20000;
  while (stillCurrent() && [...world.coop.mates.values()].some(mate => !mate.avatar.player)) {
    if (Date.now()>deadline) throw new Error('A teammate could not reload.');
    await new Promise(resolve=>setTimeout(resolve,25));
  }
}

export function alignCoopClock(world,time){if(world?.coop?.replica&&Number.isFinite(time)&&time>=0){world.time=Math.max(world.time,time);world.hostLag=0;}}

export function applyCoopEnemyAttributes(world,data) {
  if(!world?.coop?.replica||data.k!=='mobs')return;
  for(const row of data.n){
    const enemy=world.enemies.find(enemy=>enemy.nid===row[0]);
    if(enemy&&Number.isFinite(row[7]))enemy.damage=Math.max(0,row[7]);
    if(enemy&&Number.isFinite(row[8]))enemy.speedMult=Math.max(0,row[8]);
  }
}

export function captureCoopPeerSnapshot(world,send,target,epoch) {
  const coop=world?.coop;
  if(!coop?.isHost){send({t:'peerSnapshotStart',target,epoch});send({t:'peerSnapshotDone',target,epoch,enemies:[],pickups:[]});return;}
  const snapshot=coopTowerState(world);
  send({t:'peerSnapshotStart',target,epoch,time:world.time});
  if(snapshot)send({t:'peerSnapshot',target,epoch,d:snapshot});
  const live=world.enemies.filter(enemy=>!enemy.dead&&!enemy.removed),paid=world.enemies.filter(enemy=>enemy.dead&&enemy.netPaid);
  for(const enemy of [...live,...paid])if(!enemy.nid)enemy.nid=coop.nextNid++;
  const n=enemy=>[enemy.nid,enemy.def.id,enemy.elite?1:0,Math.round(enemy.maxHp),Math.round(enemy.x),Math.round(enemy.y),Math.max(0,Math.round(enemy.hp)),enemy.damage,enemy.speedMult];
  for(let offset=0;offset<live.length;offset+=200){
    const batch=live.slice(offset,offset+200);
    send({t:'peerSnapshot',target,epoch,d:{k:'mobs',n:batch.map(n),u:batch.map(enemy=>[enemy.nid,Math.round(enemy.x),Math.round(enemy.y),Math.max(0,Math.round(enemy.hp)),enemy.hiddenUntil>world.time?2:enemy.state==='attack'?1:0,enemy.netTo||coop.me,0,0]),d:[],g:[]}});
  }
  for(let offset=0;offset<paid.length;offset+=200){const batch=paid.slice(offset,offset+200);send({t:'peerSnapshot',target,epoch,d:{k:'mobs',n:batch.map(n),u:[],d:batch.map(enemy=>enemy.nid),g:[]}});}
  const drops=world.pickups.filter(pickup=>!pickup.dead&&pickup.kind!=='ball');
  for(const drop of drops)if(!drop.nid)drop.nid=coop.nextNid++;
  for(let offset=0;offset<drops.length;offset+=200)send({t:'peerSnapshot',target,epoch,d:{k:'mobs',n:[],u:[],d:[],g:[],pn:drops.slice(offset,offset+200).map(drop=>[drop.nid,drop.kind,Math.round(drop.x),Math.round(drop.y),drop.value,drop.ref,drop.quality])}});
  send({t:'peerSnapshot',target,epoch,d:{k:'mobs',n:[],u:[],d:[],g:[],e:[world.level,world.exp,world.expNext,world.zeny,world.chestsOpened,world.mobLoot,world.bossesOut],...(world.mvpUntil>=0?{t:Math.max(0,world.mvpUntil-world.time)}:{tu:world.secsToTimeUp()})}});
  send({t:'peerSnapshot',target,epoch,d:{k:'go',secs:coop.started?0:Math.max(0,coop.startIn)}});
  send({t:'peerSnapshotDone',target,epoch,enemies:live.map(enemy=>enemy.nid),pickups:drops.map(drop=>drop.nid)});
}
