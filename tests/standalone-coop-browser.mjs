import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createTownRoomService } from '../services/town-rooms/server.mjs';

const repo = fileURLToPath(new URL('../',import.meta.url));
const output = new URL('../test-results/coop/',import.meta.url);
await mkdir(output,{recursive:true});
const service = await createTownRoomService({coopPasswordIterations:1000});
const address = await service.listen(0,'127.0.0.1');
const roomsUrl = `ws://127.0.0.1:${address.port}/town-rooms/v1`;
const server = spawn('python3',['serve_local.py','--no-browser','--port','0','--rooms-url',roomsUrl],{cwd:repo});
let browser;
const report = {errors:[],checks:[]};
const participants=[];
function checked(message){report.checks.push(message);console.log(message);}
try {
  const url = await new Promise((resolve,reject) => {
    let text = '';
    const timer = setTimeout(() => reject(new Error('Local game server did not start')),10000);
    server.stdout.on('data',chunk => {text += chunk;const match = text.match(/http:\/\/127\.0\.0\.1:\d+\//);if(match){clearTimeout(timer);resolve(match[0]);}});
    server.once('error',reject);
  });
  const main = await readFile(new URL('../ro-survivors-frontend-2026-12-02/build/main-B5fPZH1M.js',import.meta.url),'utf8');
  const config = JSON.parse(await readFile(new URL('../ro-survivors-frontend-2026-12-02/standalone-town-config.json',import.meta.url),'utf8'));
  config.roomsUrl = roomsUrl;
  const hook = `\nwindow.__coopTest={world:()=>W,capFPS:()=>{Es.ticker.maxFPS=8;},app:Es,close:cl,start:Zi,get:st,hideLobby:Ws,hideGameover:()=>ve('gameover'),returnToPlaza:os,savedRun:Ah,clearSavedRun:td,checkpoint:()=>({...W.snapshot(),...Jx()}),saveCheckpoint:(id,snapshot)=>kI(id,snapshot),defaultDifficulty:An,
    make(job,name,gender){const c={...OI(job),id:crypto.randomUUID(),name,slot:0,job,look:{gender,hair:1,hairColor:0,cloth:0},record:II(),createdAt:Date.now(),level:1,jobLevel:1};rC(c);io(c);window.dispatchEvent(new Event('ro-local-save-imported'));return c.id;}};`;
  const chrome = process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  browser = await chromium.launch({...(existsSync(chrome)?{executablePath:chrome}:{}),headless:true,args:['--enable-unsafe-swiftshader']});
  async function participant(name,job,gender,mobile=false) {
    const context = await browser.newContext({viewport:mobile?{width:390,height:844}:{width:1280,height:900},isMobile:mobile,hasTouch:mobile,serviceWorkers:'block'});
    const page = await context.newPage();
    await page.addInitScript(() => {
      const Native=window.WebSocket;
      window.__coopNetwork={offline:false,socket:null,events:[]};
      window.WebSocket=class extends Native {
        constructor(url,...args) {
          const coop=String(url).endsWith('/coop/v1');
          if(coop&&window.__coopNetwork.offline)throw new Error('Test network is offline');
          super(url,...args);if(coop){window.__coopNetwork.socket=this;this.addEventListener('close',e=>window.__coopNetwork.events.push({type:'close',code:e.code,reason:e.reason}));this.addEventListener('message',e=>{try{const m=JSON.parse(e.data);if(['error','runClosed'].includes(m.t))window.__coopNetwork.events.push({type:m.t,code:m.code,reason:m.reason});}catch{}});}
        }
        send(value) { if(this.url.endsWith('/coop/v1')&&window.__coopNetwork.offline)return;super.send(value); }
      };
    });
    page.on('pageerror',error => report.errors.push(`${name}: ${error.message}`));
    page.on('console',message => {
      if(message.type()!=='error')return;
      const text=message.text();
      // The existing loopback server deliberately blocks optional Google Fonts.
      // Keep all application and other policy errors in the failure report.
      if(text.includes("Loading the stylesheet 'https://fonts.googleapis.com/")&&text.includes('Content Security Policy')){
        report.blockedOptionalFontStylesheets=(report.blockedOptionalFontStylesheets??0)+1;return;
      }
      if(!text.includes('Failed to load resource'))report.errors.push(`${name}: ${text}`);
    });
    await page.route('**/build/main-B5fPZH1M.js',route => route.fulfill({contentType:'text/javascript',body:main+hook}));
    await page.route('**/standalone-town-config.json',route => route.fulfill({json:config}));
    await page.goto(url,{waitUntil:'domcontentloaded'});
    await page.waitForFunction(() => window.__coopTest&&!document.querySelector('#sp-play').disabled,null,{timeout:120000});
    await page.evaluate(()=>window.__coopTest.capFPS());
    await page.locator('#sp-play').click();
    await page.locator('#charselect:not(.hidden)').waitFor();
    const id = await page.evaluate(({name,job,gender}) => window.__coopTest.make(job,name,gender),{name,job,gender});
    await page.locator('#btn-coop').click();
    await page.locator('#coop-character').selectOption(id);
    const person={page,context,id,name};participants.push(person);return person;
  }
  const host = await participant('Co-op Host','swordsman','f');
  const guest = await participant('Co-op Friend','mage','m',true);
  await host.page.locator('#coop-password').fill('test-password');
  await host.page.locator('#coop-connect').click();
  await host.page.locator('#coop-party:not([hidden])').waitFor();
  const code = await host.page.locator('#coop-code').textContent();
  assert.match(code,/^[A-Z2-9]{8}$/);
  assert.equal(await host.page.locator('#coop-start').isEnabled(),false);
  await guest.page.locator('#coop-join-tab').click();
  await guest.page.locator('#coop-join-code').fill(code);
  await guest.page.locator('#coop-password').fill('test-password');
  await guest.page.locator('#coop-connect').click();
  await host.page.locator('#coop-members li').nth(1).waitFor();
  await guest.page.locator('#coop-members li').nth(1).waitFor();
  assert.equal(await guest.page.locator('#coop-start').isVisible(),false);
  await guest.page.screenshot({path:fileURLToPath(new URL('mobile-party.png',output))});
  await host.page.screenshot({path:fileURLToPath(new URL('desktop-party.png',output))});
  checked('two-player password party on desktop and mobile');
  await host.page.locator('#coop-start').click();
  console.log('Party started; waiting for both battlefields.');
  for (const person of [host,guest]) {
    await person.page.waitForFunction(() => {const g=window.__coopTest.world();return g&&g.standaloneCoop&&g.coop?.started&&g.coop.mates.size===1&&!g.world3d.loading&&[...g.coop.mates.values()].every(m=>m.avatar.player);},null,{timeout:120000});
    await person.page.evaluate(() => {const g=window.__coopTest.world();g.stats.maxHp=10000;g.hp=10000;g.weapons=[];g.pickShieldUntil=g.time+3600;});
  }
  const roles = await Promise.all([host.page,guest.page].map(page => page.evaluate(() => {const g=window.__coopTest.world();return {host:g.coop.isHost,replica:g.coop.replica,players:g.coop.players(),stage:g.stageId,pace:g.difficulty.pace};})));
  assert.deepEqual(roles.map(role=>role.host),[true,false]);assert.deepEqual(roles.map(role=>role.replica),[false,true]);
  assert.ok(roles.every(role=>role.players===2&&role.stage==='prontera'&&role.pace===1));
  for (const person of [host,guest]) {
    assert.equal(await person.page.locator('#charselect').isVisible(),false);
    assert.equal(await person.page.locator('#battle-controls').isVisible(),false);
  }
  checked('native host and replica controllers start the same first map');
  const before = await host.page.evaluate(() => window.__coopTest.world().player.x);
  await host.page.keyboard.down('ArrowRight');await new Promise(resolve=>setTimeout(resolve,600));await host.page.keyboard.up('ArrowRight');
  const position = await host.page.evaluate(() => {const p=window.__coopTest.world().player;return{x:p.x,y:p.y};});
  assert.ok(Math.abs(position.x-before)>2,'desktop movement must move the real player');
  await guest.page.waitForFunction(({x,y}) => {const mate=[...window.__coopTest.world().coop.mates.values()][0];return Math.hypot(mate.avatar.x-x,mate.avatar.y-y)<35;},position,{timeout:15000});
  checked('real movement reaches the other player');
  const enemyId = await host.page.evaluate(() => {
    const g=window.__coopTest.world();
    const enemy=g.spawnEnemy('poring',1,false,{x:g.player.x+180,y:g.player.y});
    enemy.maxHp=enemy.hp=5000;enemy.speedMult=0;g.__coopTarget=enemy;g.coop.sendMobs();return enemy.nid;
  });
  assert.ok(enemyId);
  await guest.page.waitForFunction(id => window.__coopTest.world().enemies.some(enemy=>enemy.nid===id&&enemy.hp===5000),enemyId,{timeout:15000});
  const hostHp = await host.page.evaluate(() => {const g=window.__coopTest.world();g.damageEnemy(g.__coopTarget,70,{final:true,bossTaken:true,part:'co-op test'});g.coop.sendMobs();return g.__coopTarget.hp;});
  assert.ok(hostHp<5000);
  await guest.page.waitForFunction(({id,hp})=>window.__coopTest.world().enemies.some(enemy=>enemy.nid===id&&enemy.hp===hp),{id:enemyId,hp:hostHp},{timeout:15000});
  await guest.page.evaluate(id => {const g=window.__coopTest.world();const enemy=g.enemies.find(enemy=>enemy.nid===id);g.damageEnemy(enemy,35,{final:true,bossTaken:true,part:'co-op test'});g.coop.sendHits();},enemyId);
  await host.page.waitForFunction(hp=>window.__coopTest.world().__coopTarget.hp<hp,hostHp,{timeout:15000});
  checked('shared enemy IDs and damage from either player');
  await guest.page.evaluate(id => {const g=window.__coopTest.world();g.damageEnemy(g.enemies.find(enemy=>enemy.nid===id),10000,{final:true,bossTaken:true,part:'co-op test'});g.coop.sendHits();},enemyId);
  await host.page.waitForFunction(() => window.__coopTest.world().__coopTarget.dead,null,{timeout:15000});
  checked('a guest kill reaches the host simulation');
  await host.page.screenshot({path:fileURLToPath(new URL('desktop-battle.png',output))});
  await guest.page.screenshot({path:fileURLToPath(new URL('mobile-battle.png',output))});
  for(const person of [host,guest])await person.page.evaluate(()=>{window.__coopTest.world().pendingLevelUps=1;});
  await host.page.evaluate(() => window.__coopTest.world().events.onGameOver(false));
  await guest.page.waitForFunction(() => window.__coopTest.world()?.state==='over',null,{timeout:15000});
  for(const person of [host,guest])await person.page.waitForFunction(()=>{const g=window.__coopTest.world();return g.coop.over&&g.state==='over';},null,{timeout:15000});
  checked('a finished co-op battle stays ended while card choices are pending');
  for (const person of [host,guest]) {
    await person.page.locator('#btn-restart').click();
    await person.page.locator('#lobby-ui:not(.hidden)').waitFor({timeout:30000});
    await person.page.locator('#lobby-coop').click();
  }
  await host.page.locator('#coop-leave').click();
  await guest.page.locator('#coop-setup:not([hidden])').waitFor();
  await host.page.locator('#coop-password').fill('second-test-password');
  await host.page.locator('#coop-connect').click();
  await host.page.locator('#coop-party:not([hidden])').waitFor();
  const secondCode = await host.page.locator('#coop-code').textContent();
  await guest.page.locator('#coop-join-tab').click();
  await guest.page.locator('#coop-join-code').fill(secondCode);
  await guest.page.locator('#coop-password').fill('second-test-password');
  await guest.page.locator('#coop-connect').click();
  await host.page.locator('#coop-members li').nth(1).waitFor();
  const third=await participant('Third Friend','archer','f');
  const fourth=await participant('Fourth Friend','acolyte','m');
  for(const person of [third,fourth]) {
    await person.page.locator('#coop-join-tab').click();
    await person.page.locator('#coop-join-code').fill(secondCode);
    await person.page.locator('#coop-password').fill('second-test-password');
    await person.page.locator('#coop-connect').click();
  }
  await host.page.locator('#coop-members li').nth(3).waitFor();
  const players=[host,guest,third,fourth];
  await fourth.page.screenshot({path:fileURLToPath(new URL('four-player-party.png',output))});
  await host.page.locator('#coop-start').click();
  for (const person of players) {
    await person.page.waitForFunction(() => {const g=window.__coopTest.world();return g?.coop?.started&&g.coop.mates.size===3&&g.coop.players()===4;},null,{timeout:120000});
    assert.equal(await person.page.locator('#lobby-ui').isVisible(),false,'plaza controls must close before co-op starts');
    await person.page.evaluate(() => {const g=window.__coopTest.world();g.stats.maxHp=10000;g.hp=10000;g.weapons=[];g.pickShieldUntil=g.time+3600;});
  }
  checked('co-op can be started again from the fountain plaza');
  checked('four characters load and join the same native battle');
  const target=await host.page.evaluate(()=>{
    const g=window.__coopTest.world(),enemy=g.spawnEnemy('poring',1,false,{x:g.player.x+180,y:g.player.y});
    enemy.maxHp=enemy.hp=5000;enemy.speedMult=0;g.__coopTarget=enemy;g.coop.sendMobs();return enemy.nid;
  });
  for(const person of players.slice(1))await person.page.waitForFunction(id=>window.__coopTest.world().enemies.some(enemy=>enemy.nid===id&&enemy.hp===5000),target,{timeout:15000});
  // A hit collected just before the socket fails must be resent once.
  await guest.page.evaluate(id=>{
    const g=window.__coopTest.world();g.__originalCoop=g.coop;window.__coopNetwork.offline=true;
    g.damageEnemy(g.enemies.find(enemy=>enemy.nid===id),35,{final:true,bossTaken:true,part:'reconnect test'});
    g.coop.sendHits();window.__coopNetwork.socket.close(4000,'test_outage');
  },target);
  await guest.page.waitForFunction(()=>window.__coopTest.world()?.standaloneConnectionPaused,null,{timeout:15000});
  for(const person of [host,third,fourth])assert.equal(await person.page.evaluate(()=>!!window.__coopTest.world().standaloneConnectionPaused),false);
  assert.equal(await guest.page.locator('#coop-connection').isVisible(),true);
  const clocks=await Promise.all(players.map(person=>person.page.evaluate(()=>window.__coopTest.world().time)));
  await Promise.all([0,2,3].map(index=>players[index].page.waitForFunction(before=>{const g=window.__coopTest.world();return !g.standaloneConnectionPaused&&g.time>before+.1;},clocks[index],{timeout:15000})));
  const continued=await Promise.all(players.map(person=>person.page.evaluate(()=>window.__coopTest.world().time)));
  assert.equal(continued[1],clocks[1],'only the offline player clock pauses');
  for(const index of [0,2,3])assert.ok(continued[index]>clocks[index]+.1,'remaining players must keep playing');
  await guest.page.screenshot({path:fileURLToPath(new URL('reconnecting-mobile.png',output))});
  await guest.page.evaluate(()=>{window.__coopNetwork.offline=false;});
  for(const person of players)await person.page.waitForFunction(()=>{const g=window.__coopTest.world();return !g.standaloneConnectionPaused&&g.coop.players()===4;},null,{timeout:45000});
  const resumedTimes=await Promise.all(players.map(person=>person.page.evaluate(()=>window.__coopTest.world().time)));
  assert.ok(Math.max(...resumedTimes)-Math.min(...resumedTimes)<1,'resumed clocks must catch up with the host');
  const hp=await host.page.evaluate(()=>window.__coopTest.world().__coopTarget.hp);
  assert.equal(hp,4965,'an unacknowledged hit must be applied once after reconnect');
  for(const person of players.slice(1))await person.page.waitForFunction(({id,hp})=>window.__coopTest.world().enemies.some(enemy=>enemy.nid===id&&enemy.hp===hp),{id:target,hp},{timeout:15000});
  assert.equal(await guest.page.locator('#coop-connection').isVisible(),false);
  assert.equal(await guest.page.evaluate(()=>{const g=window.__coopTest.world();return g.coop===g.__originalCoop;}),true);
  checked('a guest outage leaves the other three battle clocks running and resends damage once');
  // Restore an unconfirmed local death from the host, retaining the character.
  await third.page.evaluate(id=>{
    const g=window.__coopTest.world();g.__beforeReconnectKills=g.kills;g.standaloneConnectionPaused=true;window.__coopNetwork.offline=true;
    g.damageEnemy(g.enemies.find(enemy=>enemy.nid===id),10000,{final:true,bossTaken:true,part:'unconfirmed kill'});
    window.__coopNetwork.socket.close(4000,'test_outage');
  },target);
  await third.page.waitForFunction(()=>window.__coopTest.world().standaloneConnectionPaused,null,{timeout:15000});
  assert.equal(await host.page.evaluate(()=>!!window.__coopTest.world().standaloneConnectionPaused),false);
  assert.equal(await host.page.evaluate(()=>window.__coopTest.world().__coopTarget.hp),4965);
  await third.page.evaluate(()=>{window.__coopNetwork.offline=false;});
  for(const person of players)await person.page.waitForFunction(()=>!window.__coopTest.world().standaloneConnectionPaused,null,{timeout:45000});
  await third.page.waitForFunction(id=>window.__coopTest.world().enemies.some(enemy=>enemy.nid===id&&!enemy.dead&&enemy.hp===4965),target,{timeout:15000});
  assert.equal(await third.page.evaluate(()=>{const g=window.__coopTest.world();return g.kills-g.__beforeReconnectKills;}),0,'an unconfirmed replica death must not award kill progress');
  checked('host refresh restores an unconfirmed replica death without granting kill progress');
  await host.page.evaluate(()=>{window.__coopNetwork.offline=true;window.__coopNetwork.socket.close(4000,'host_outage');});
  for(const person of players)await person.page.waitForFunction(()=>window.__coopTest.world().standaloneConnectionPaused,null,{timeout:15000});
  const states=await Promise.all(players.map(person=>person.page.evaluate(id=>{const g=window.__coopTest.world();return{id:window.__coopTest.get(id).id,hp:g.hp,level:g.level};},person.id)));
  await host.page.evaluate(()=>{window.__coopNetwork.offline=false;});
  for(const person of players)await person.page.waitForFunction(()=>{const g=window.__coopTest.world();return !g.standaloneConnectionPaused&&g.coop.players()===4;},null,{timeout:45000});
  const restored=await Promise.all(players.map(person=>person.page.evaluate(id=>{const g=window.__coopTest.world();return{id:window.__coopTest.get(id).id,hp:g.hp,level:g.level};},person.id)));
  assert.deepEqual(restored,states);
  checked('host reconnect retains all four local characters and their battle state');
  await host.page.screenshot({path:fileURLToPath(new URL('four-player-restored.png',output))});
  await third.page.evaluate(()=>window.__coopTest.world().coop.standaloneSession.abandon());
  await host.page.waitForFunction(()=>window.__coopTest.world().coop.players()===3,null,{timeout:15000});
  assert.equal(await host.page.evaluate(()=>window.__coopTest.world().state),'playing');
  checked('an intentional guest leave also lets the remaining players continue');
  await host.page.evaluate(()=>window.__coopTest.world().coop.standaloneSession.abandon());
  for(const person of players.slice(1))await person.page.waitForFunction(()=>window.__coopTest.world()?.state==='over',null,{timeout:15000});
  await host.context.close();await third.context.close();await fourth.context.close();
  checked('the host leaving ends the shared run');
  await guest.page.evaluate(() => window.__coopTest.close());
  await guest.page.evaluate(async id => {const t=window.__coopTest;t.hideLobby();t.hideGameover();await t.start(t.get(id),undefined,{...t.defaultDifficulty,pace:1},'prontera');},guest.id);
  await guest.page.waitForFunction(() => {const g=window.__coopTest.world();return g&&!g.world3d.loading;},null,{timeout:60000});
  assert.equal(await guest.page.evaluate(() => !!window.__coopTest.world().coop),false);
  checked('ordinary single-player battles still start');
  const checkpoint = await guest.page.evaluate(() => window.__coopTest.checkpoint());
  await guest.page.evaluate(async id => {const t=window.__coopTest;t.close();t.hideGameover();await t.returnToPlaza(id);},guest.id);
  const saved = await guest.page.evaluate(({id,checkpoint}) => {window.__coopTest.saveCheckpoint(id,checkpoint);return JSON.stringify(window.__coopTest.savedRun(id));},{id:guest.id,checkpoint});
  assert.notEqual(saved,undefined);
  await guest.page.locator('#lobby-coop').click();
  await guest.page.locator('#coop-create-tab').click();
  await guest.page.locator('#coop-password').fill('saved-run-check');
  await guest.page.locator('#coop-connect').click();
  await guest.page.getByText('Finish or discard this character’s saved solo run before joining co-op.',{exact:true}).waitFor();
  assert.equal(await guest.page.evaluate(id => JSON.stringify(window.__coopTest.savedRun(id)),guest.id),saved);
  checked('a saved solo run blocks co-op admission without changing its checkpoint');
  assert.deepEqual(report.errors,[],'co-op must not introduce browser errors');
  await writeFile(new URL('report.json',output),JSON.stringify(report,null,2));
  console.log(JSON.stringify(report,null,2));
} catch(error) {
  report.failure=error.message;
  report.worlds=[];
  for(const person of participants) {
    try {
      const state=await person.page.evaluate(()=>{
        const g=window.__coopTest?.world();if(!g)return{world:false};
        return{network:window.__coopNetwork.events,state:g.state,loading:g.world3d.loading,time:g.time,started:g.coop?.started,me:g.coop?.me,host:g.coop?.host,paused:g.standaloneConnectionPaused,online:g.coop?.link.online,mates:g.coop?[...g.coop.mates].map(([id,m])=>({id,loaded:!!m.avatar.player,hp:m.hp})):[]};
      });report.worlds.push({name:person.name,...state});
      await person.page.screenshot({path:fileURLToPath(new URL(`failure-${person.name.replaceAll(' ','-')}.png`,output))});
    }catch{}
  }
  await writeFile(new URL('report.json',output),JSON.stringify(report,null,2));
  console.error(JSON.stringify(report,null,2));throw error;
} finally {
  await browser?.close();server.kill('SIGTERM');await service.close();
}
