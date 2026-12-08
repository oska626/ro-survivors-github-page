// Reconnect reconciles the existing world so character progress and skill timers
// stay in memory. Confirmed rewards are replayed before this host refresh.
export function prepareCoopRefresh(world, data) {
  if (!world?.coop?.replica || data.k !== 'mobs') return;
  for (const [id,,,,,,hp] of data.n) {
    const enemy = world.enemies.find(entry => entry.nid === id);
    world.netDead.delete(id);
    if (enemy?.dead || enemy?.removed) {
      world.vanishEnemy(enemy); enemy.view.destroy({children:true});
      world.enemies = world.enemies.filter(entry => entry !== enemy);
      world.netDead.delete(id);
    } else if (enemy) enemy.hp = enemy.netHp = hp;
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
