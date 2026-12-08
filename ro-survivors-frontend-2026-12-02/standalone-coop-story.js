export function installCoopStory(world,session) {
  const coop=world?.coop;if(!world?.isStory||!coop||world.coopStoryInstalled)return;
  world.coopStoryInstalled=true;
  const spawn=world.spawnEnemy.bind(world);
  world.spawnEnemy=(id,...args)=>{
    if(coop.replica){
      const existing=world.enemies.find(enemy=>enemy.def.id===id&&enemy.nid&&!enemy.dead&&!enemy.removed);
      if(existing)return existing;
    }
    const enemy=spawn(id,...args);
    if(enemy&&coop.replica){enemy.netMine=false;enemy.hiddenUntil=1e9;}
    return enemy;
  };
  const originalFinish=world.events.onGameOver;
  const hideDialogue=()=>{for(const id of ['story','npc-dialog'])globalThis.document?.getElementById(id)?.classList.add('hidden');};
  const finish=win=>{hideDialogue();originalFinish(win);};
  let waiting=false;
  world.events.onGameOver=win=>{
    if(!win||world.standaloneHostFinish)return finish(win);
    world.standaloneStoryComplete=true;hideDialogue();
    if(coop.replica||[...coop.mates.values()].some(mate=>mate.busy)){
      waiting=true;world.state='partywait';world.events.onAnnounce('Waiting for the party to finish the story…');return;
    }
    finish(true);
  };
  const update=coop.update.bind(coop);
  coop.update=elapsed=>{
    update(elapsed);
    if(waiting&&coop.isHost&&session.online&&![...coop.mates.values()].some(mate=>mate.busy)){
      waiting=false;finish(true);
    }
  };
}
export function adoptCoopStoryEnemies(world,data) {
  if(!world?.isStory||!world.coop?.replica||data.k!=='mobs')return;
  for(const row of data.n){
    if(world.enemies.some(enemy=>enemy.nid===row[0]))continue;
    const enemy=world.enemies.find(enemy=>!enemy.nid&&!enemy.dead&&!enemy.removed&&enemy.def.id===row[1]);
    if(!enemy)continue;
    enemy.nid=row[0];enemy.maxHp=row[3];enemy.x=row[4];enemy.y=row[5];enemy.hp=enemy.netHp=row[6];enemy.killed=false;enemy.netPendingKill=false;
  }
}
