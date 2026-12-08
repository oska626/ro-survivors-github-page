import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {installCoopStory,adoptCoopStoryEnemies} from '../ro-survivors-frontend-2026-12-02/standalone-coop-story.js';
import {installCoopTower} from '../ro-survivors-frontend-2026-12-02/standalone-coop-tower.js';
import {prepareCoopRefresh,alignCoopClock} from '../ro-survivors-frontend-2026-12-02/standalone-coop-sync.js';
const source=readFileSync(new URL('../ro-survivors-frontend-2026-12-02/build/main-B5fPZH1M.js',import.meta.url),'utf8');
function method(name){
  const start=source.search(new RegExp(`${name}\\(e(?:,[^)]*)?\\)\\{`));assert.ok(start>=0);
  const opening=source.indexOf('{',start);let depth=0,quote=null;
  for(let i=opening;i<source.length;i++){
    const c=source[i];if(quote){if(c==='\\')i++;else if(c===quote)quote=null;continue;}
    if(['"',"'",'`'].includes(c)){quote=c;continue;}
    if(c==='{')depth++;else if(c==='}'&&--depth===0)return source.slice(start,i+1);
  }throw Error('Native method was not found');
}

test('a story replica keeps its original boss reference when the host announces that enemy',()=>{
  const boss={def:{id:'high_orc'},nid:0,dead:false,removed:false};
  const world={isStory:true,coop:{replica:true},enemies:[boss]};
  adoptCoopStoryEnemies(world,{k:'mobs',n:[[99,'high_orc',0,5000,20,30,4000]]});
  assert.equal(world.enemies[0],boss);assert.equal(boss.nid,99);assert.equal(boss.hp,4000);
});

test('native story kills wait for host confirmation and award character progress once',()=>{
  const context=vm.createContext({ns:{kill:[]}});
  vm.runInContext(`class World{${method('killEnemy')} ${method('netKill')} ${method('payKill')}};globalThis.World=World;`,context);
  const world=new context.World();let experience=0;
  Object.assign(world,{standaloneCoop:true,isStory:true,coop:{replica:true},player:{dead:false},kills:0,killsBy:new Map(),charExp:{kill(_level,exp){experience+=exp;}},seasonBall(){},zenyPayout(){},replicaDeath(enemy){enemy.dead=true;}});
  const enemy={def:{id:'poring',level:1,exp:4},hp:0,dead:false,killed:false};
  world.killEnemy(enemy);assert.equal(enemy.dead,false);assert.equal(experience,0);
  world.netKill(enemy);world.netKill(enemy);assert.equal(enemy.dead,true);assert.equal(experience,4);assert.equal(world.kills,1);
});

test('host story completion waits for teammate dialogue and guests require the host result',()=>{
  const calls=[],mate={busy:true},coop={isHost:true,replica:false,mates:new Map([[2,mate]]),update(){}};
  const world={isStory:true,coop,enemies:[],spawnEnemy(){},events:{onGameOver:win=>calls.push(win),onAnnounce(){}}};
  installCoopStory(world,{online:true});world.events.onGameOver(true);assert.deepEqual(calls,[]);
  mate.busy=false;coop.update(.1);assert.deepEqual(calls,[true]);
  const guestCalls=[],guest={isStory:true,enemies:[],spawnEnemy(){},coop:{replica:true,isHost:false,mates:new Map(),update(){}},events:{onGameOver:win=>guestCalls.push(win),onAnnounce(){}}};
  installCoopStory(guest,{online:true});guest.events.onGameOver(true);assert.deepEqual(guestCalls,[]);
  guest.standaloneHostFinish=true;guest.events.onGameOver(true);assert.deepEqual(guestCalls,[true]);
});

test('refreshing a paid corpse cannot remove the native kill deduplication marker',()=>{
  const world={coop:{replica:true},netDead:new Set([7]),enemies:[],pickups:[]};
  prepareCoopRefresh(world,{k:'mobs',n:[[7,'poring',0,10,20,30,0]],pn:[]});assert.equal(world.netDead.has(7),true);
  world.time=10;world.hostLag=5;alignCoopClock(world,25);assert.equal(world.time,25);assert.equal(world.hostLag,0);
});


test('tower snapshots preserve local floor-card levels and do not create ordinary XP choices',()=>{
  const context=vm.createContext({});
  vm.runInContext(`class World{${method('netEcon')}};globalThis.World=World;`,context);
  const world=new context.World();let upgrades=0;
  Object.assign(world,{level:7,exp:0,expNext:50,pendingLevelUps:0,mobLoot:0,nextBoss:0,script:{bosses:[]},leveledUp(count){upgrades+=count;},coop:{replica:true,isHost:false,update(){}},endless:{hooks:{},choose(){return true;},render(){}}});
  installCoopTower(world,{room:{towerMax:60},sendData(){}});
  world.netEcon(9,20,200,80,2,3,0);
  assert.equal(world.level,7);assert.equal(world.exp,0);assert.equal(world.expNext,50);
  assert.equal(world.pendingLevelUps,0);assert.equal(upgrades,0);
  assert.equal(world.zeny,80);assert.equal(world.chestsOpened,2);
  world.coop.replica=false;world.netEcon(8,10,100,90,3,4,0);
  assert.equal(world.level,8);assert.equal(world.pendingLevelUps,1);assert.equal(upgrades,1);
});
