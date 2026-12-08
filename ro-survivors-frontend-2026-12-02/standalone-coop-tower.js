const fields=['left','score','waveScore','points','cleared','quota','combo','bestCombo'];
export function coopTowerState(world) {
  const tower=world?.endless;if(!tower)return null;
  return {k:'tower',event:'state',floor:tower.wave.n,state:tower.state,failed:tower.failed??'',...Object.fromEntries(fields.map(key=>[key,Number.isFinite(tower[key])?tower[key]:0]))};
}
export function installCoopTower(world,session) {
  const tower=world?.endless,coop=world?.coop;if(!tower||!coop||tower.coopInstalled)return;
  tower.coopInstalled=true;tower.lastWave=Math.max(1,session.room.towerMax);
  const econ=world.netEcon?.bind(world);
  if(econ)world.netEcon=(level,exp,next,...rest)=>coop.replica?econ(world.level,world.exp,world.expNext,...rest):econ(level,exp,next,...rest);

  const send=value=>{if(coop.isHost)session.sendData(value);};
  const start=tower.hooks.onStart,clear=tower.hooks.onCleared,complete=tower.hooks.onComplete;
  tower.hooks.onStart=(floor)=>{start?.(floor);send({k:'tower',event:'start',floor});};
  tower.hooks.onCleared=(floor,points)=>{clear?.(floor,points);send({k:'tower',event:'clear',floor});};
  tower.hooks.onComplete=()=>{send(coopTowerState(world));if(coop.isHost)coop.gameOver(!tower.failed);complete?.();};
  const choose=tower.choose.bind(tower);
  tower.choose=choice=>{const ok=choose(choice);if(ok&&coop.replica&&tower.remoteState==='fight'&&!tower.offer)tower.startWave_();return ok;};
  const update=coop.update.bind(coop);let next=0;
  coop.update=elapsed=>{update(elapsed);if(coop.isHost&&(next-=elapsed)<=0){next=.5;send(coopTowerState(world));}else if(coop.replica)tower.render();};
}
function chooseIntermediate(tower) {
  for(let i=0;tower.offer&&i<100;i++)tower.choose(0);
}
export function applyCoopTower(world,data) {
  const tower=world?.endless;if(!tower||!world.coop?.replica)return;
  const destination=data.event==='clear'?data.floor+1:data.floor;
  for(let i=0;tower.wave.n<destination&&tower.state!=='done'&&i<60;i++){
    chooseIntermediate(tower);tower.clearWave();
    if(tower.wave.n<destination)chooseIntermediate(tower);
  }
  if(data.event==='clear')return;
  if(tower.wave.n!==data.floor)return;
  if(data.event==='start'){tower.remoteState='fight';if(!tower.offer)tower.startWave_();return;}
  tower.remoteState=data.state;
  if(!tower.offer||data.state==='pick')tower.state=data.state;
  for(const key of fields)if(typeof data[key]==='number'&&Number.isFinite(data[key]))tower[key]=data[key];
  if(typeof data.failed==='string')tower.failed=data.failed||null;
  tower.render();
}
