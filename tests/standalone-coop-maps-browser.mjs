import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import {createTownRoomService} from '../services/town-rooms/server.mjs';
import {COOP_STAGES} from '../ro-survivors-frontend-2026-12-02/standalone-coop-protocol.js';
const root=fileURLToPath(new URL('../',import.meta.url)),output=new URL('../test-results/coop-maps/',import.meta.url);
await mkdir(output,{recursive:true});
const service=await createTownRoomService({coopPasswordIterations:1000}),address=await service.listen(0,'127.0.0.1');
const roomsUrl=`ws://127.0.0.1:${address.port}/town-rooms/v1`;
const server=spawn('python3',['serve_local.py','--no-browser','--port','0','--rooms-url',roomsUrl],{cwd:root});
let browser;const people=[],report={errors:[],maps:[],checks:[]};
const hook=`
window.__mapsTest={world:()=>W,lobby:()=>ce,character:st,stages:()=>Object.keys(pt),save:io,choose(){rf();for(let i=0;W?.endless?.offer&&i<100;i++){W.endless.choose(0);rf();}},
 make(name,gender){
  const c={...OI('swordsman'),id:crypto.randomUUID(),name,slot:0,job:'swordsman',look:{gender,hair:1,hairColor:0,cloth:0},record:II(),createdAt:Date.now(),level:60,jobLevel:50,mvpsDefeated:[...new Set([...We.map(s=>s.mvp.id),...Ps.map(s=>s.mvp.id)])],stagesCleared:['sunken_story']};
  const card=Object.keys(Zt).map(Number).sort((a,b)=>Wl(b,c.job)-Wl(a,c.job))[0];
  for(const slot of ua){
    const candidates=Object.entries(Ae).filter(([id,item])=>item.slot===slot.gear&&(!Array.isArray(item.jobs)||item.jobs.some(job=>ao(c.job).includes(job)))).map(([id,item])=>{const gear={...Lh(Number(id),item.cardSlots),owner:c.id,quality:3,refine:10,tier:3,ilvl:60,affixes:Sh(3,3,Number(id),c.job)};gear.cards=gear.cards.map(()=>card);return gear;}).sort((a,b)=>Xo(b,c.job)-Xo(a,c.job));
    if(candidates[0]){c.inventory.push(candidates[0]);c.equipped[slot.id]=candidates[0].uid;}
  }
  const stash=Pt();Yo({...stash,inventory:[...stash.inventory,...c.inventory]});io(c);window.dispatchEvent(new Event('ro-local-save-imported'));return{id:c.id,gs:hl(st(c.id))};
 },
 promote(id){const c=st(id);c.job='knight';c.promotion='knight';io(c);refreshStandaloneCoopCharacter(c);},
 ready(){Es.ticker.maxFPS=8;},protect(){const g=W;g.stats.maxHp=g.hp=10000;g.pickShieldUntil=g.time+10000;if(!g.endless)g.weapons=[];},
 async warmEnemy(){const id=W.endless?.wave.pool[0]??W.script.waves[0]?.pool[0]??W.script.bosses[0]?.id??'poring';await re.loadSheets([id]);return id;},
 finish(){W.events.onGameOver(false);},clearFloor(){W.endless.clearWave();}
};`;
try{
  const url=await new Promise((resolve,reject)=>{let output='';const timer=setTimeout(()=>reject(Error('Map preview did not start')),10000);server.stdout.on('data',data=>{output+=data;const match=output.match(/http:\/\/127\.0\.0\.1:\d+\//);if(match){clearTimeout(timer);resolve(match[0]);}});server.once('error',reject);});
  const main=await readFile(new URL('../ro-survivors-frontend-2026-12-02/build/main-B5fPZH1M.js',import.meta.url),'utf8');
  const config=JSON.parse(await readFile(new URL('../ro-survivors-frontend-2026-12-02/standalone-town-config.json',import.meta.url),'utf8'));config.roomsUrl=roomsUrl;config.room=`coop-maps-${Date.now()}`;
  browser=await chromium.launch({headless:true,args:['--enable-unsafe-swiftshader']});
  async function participant(name,gender){
    const context=await browser.newContext({viewport:{width:1100,height:800},serviceWorkers:'block'}),page=await context.newPage();
    page.on('pageerror',error=>report.errors.push(`${name}: ${error.message}`));
    page.on('console',message=>{if(message.type()!=='error'||message.text().includes('fonts.googleapis.com')||message.text().includes('Failed to load resource'))return;const text=`${name}: ${message.text()}`;if(message.text().startsWith('THREE.BufferGeometry.computeBoundingSphere(): Computed radius is NaN.'))(report.rendererDiagnostics??=[]).push(text);else report.errors.push(text);});
    await page.route('**/build/main-B5fPZH1M.js',route=>route.fulfill({contentType:'text/javascript',body:main+hook}));
    await page.route('**/standalone-town-config.json',route=>route.fulfill({json:config}));
    await page.goto(url,{waitUntil:'domcontentloaded'});await page.waitForFunction(()=>window.__mapsTest&&!document.querySelector('#sp-play').disabled,null,{timeout:120000});
    await page.evaluate(()=>window.__mapsTest.ready());await page.locator('#sp-play').click();
    const character=await page.evaluate(({name,gender})=>window.__mapsTest.make(name,gender),{name,gender});
    assert.ok(character.gs>=370,`Real equipment must satisfy late-map gearscore: ${character.gs}`);
    const person={context,page,id:character.id,name};people.push(person);await page.locator('#btn-coop').click();await page.locator('#coop-character').selectOption(person.id);return person;
  }
  const host=await participant('Map Host','f'),guest=await participant('Map Guest','m');
  assert.deepEqual((await host.page.evaluate(()=>window.__mapsTest.stages())).sort(),[...COOP_STAGES].sort(),'Every native stage must be represented in the co-op catalog');
  await host.page.locator('#coop-password').fill('map-entry-test');await host.page.locator('#coop-connect').click();await host.page.locator('#coop-party:not([hidden])').waitFor();
  const code=await host.page.locator('#coop-code').textContent();
  await guest.page.locator('#coop-join-tab').click();await guest.page.locator('#coop-join-code').fill(code);await guest.page.locator('#coop-password').fill('map-entry-test');await guest.page.locator('#coop-connect').click();
  await host.page.locator('#coop-members li').nth(1).waitFor();
  await host.page.locator('#coop-town').click();
  for(const person of people)await person.page.waitForFunction(()=>{const l=window.__mapsTest.lobby();return l&&!l.world3d.loading&&l.others.size===1;},null,{timeout:120000});
  const before=await host.page.evaluate(()=>window.__mapsTest.lobby().player.x);
  await host.page.keyboard.down('ArrowRight');await new Promise(r=>setTimeout(r,700));await host.page.keyboard.up('ArrowRight');
  const after=await host.page.evaluate(()=>{const l=window.__mapsTest.lobby();return{x:l.player.x,y:l.player.y,id:l.myId};});assert.ok(Math.abs(after.x-before)>2);
  await guest.page.waitForFunction(p=>{const other=window.__mapsTest.lobby().others.get(p.id);return other&&Math.hypot(other.x-p.x,other.y-p.y)<35;},after,{timeout:15000});
  for(const person of people)await person.page.waitForFunction(()=>window.__mapsTest.lobby()?.chat?.inParty&&!document.querySelector('#chat-input').disabled,null,{timeout:15000});
  await host.page.locator('#chat-input').fill('Ready to explore together');await host.page.locator('#chat-input').press('Enter');
  for(const person of people)await person.page.waitForFunction(()=>document.querySelector('#chat-log').textContent.includes('Ready to explore together'),null,{timeout:15000});
  report.checks.push('private party chat reaches both town players');
  report.checks.push('password party gathers and moves together in Prontera town');console.log(report.checks.at(-1));
  await host.page.screenshot({path:fileURLToPath(new URL('prontera-party.png',output))});
  await host.page.locator('#coop-party-open').click();await host.page.locator('#coop-southgate').click();
  for(const person of people)await person.page.waitForFunction(()=>document.body.classList.contains('in-south-gate-town')&&!window.__mapsTest.lobby()?.world3d.loading,null,{timeout:120000});
  report.checks.push('the same party enters the South Gate town');console.log(report.checks.at(-1));
  await host.page.locator('#coop-party-open').click();await host.page.locator('#coop-town').click();
  for(const person of people)await person.page.waitForFunction(()=>!document.body.classList.contains('in-south-gate-town')&&window.__mapsTest.lobby()?.others.size===1,null,{timeout:120000});
  for(const stage of COOP_STAGES){
    console.log(`Entering ${stage}`);
    if(stage==='endless')for(const person of people)await person.page.evaluate(id=>window.__mapsTest.promote(id),person.id);
    await host.page.locator('#coop-party-open').click();await host.page.locator('#coop-stage').selectOption(stage);
    await guest.page.waitForFunction(stage=>document.querySelector('#coop-stage').value===stage,stage,{timeout:15000});
    assert.equal(await host.page.locator('#coop-start').isEnabled(),true,`${stage}: ${await host.page.locator('#coop-map-status').textContent()}`);
    await host.page.locator('#coop-start').click();
    for(const person of people){
      await person.page.waitForFunction(stage=>{const g=window.__mapsTest.world();return g?.stageId===stage&&g.coop&&!g.world3d.loading;},stage,{timeout:180000});
      await person.page.evaluate(()=>window.__mapsTest.protect());
    }
    for(const person of people)await person.page.waitForFunction(()=>window.__mapsTest.world()?.coop?.started,null,{timeout:120000});
    if(stage==='endless'){
      assert.equal(await host.page.evaluate(()=>window.__mapsTest.world().seed),await guest.page.evaluate(()=>window.__mapsTest.world().seed));
      for(let floor=1;floor<60;floor++){
        for(const person of people)await person.page.evaluate(()=>window.__mapsTest.choose());
        await host.page.evaluate(()=>window.__mapsTest.clearFloor());
        await guest.page.waitForFunction(floor=>window.__mapsTest.world().endless.wave.n===floor+1,floor,{timeout:15000});
      }
      for(const person of people)assert.equal(await person.page.evaluate(()=>window.__mapsTest.world().endless.wave.n),60);
      for(const person of people)assert.deepEqual(await person.page.evaluate(()=>{const g=window.__mapsTest.world();return{level:g.level,pending:g.pendingLevelUps};}),{level:60,pending:0},'tower level follows local floor cards without ordinary XP picks');
      const progress=await Promise.all(people.map(p=>p.page.evaluate(id=>window.__mapsTest.character(id).endless,p.id)));
      assert.equal(progress[0].best,59);assert.equal(progress[1].best,59);assert.equal(progress[0].earned,progress[1].earned);
      report.checks.push('all 60 tower floors share progression and award matching local floor points');console.log(report.checks.at(-1));
    }
    for(const person of people)await person.page.evaluate(()=>window.__mapsTest.warmEnemy());
    for(const person of people)await person.page.evaluate(()=>{window.__mapsTest.world().weapons=[];});
    const enemy=await host.page.evaluate(()=>{const g=window.__mapsTest.world(),id=g.endless?.wave.pool[0]??g.script.waves[0]?.pool[0]??g.script.bosses[0]?.id??'poring',e=g.spawnEnemy(id,1,false,{x:g.player.x+180,y:g.player.y});e.hp=e.maxHp=5000;e.speedMult=0;g.coop.sendMobs();return{id:e.nid,def:e.def.id,damage:e.damage};});
    await guest.page.waitForFunction(e=>window.__mapsTest.world().enemies.some(enemy=>enemy.nid===e.id&&enemy.def.id===e.def&&enemy.hp===5000&&enemy.damage===e.damage),enemy,{timeout:15000});
    report.maps.push({stage,entered:true,sharedEnemy:true});
    if(['prt_castle','pyramid','endless'].includes(stage))await host.page.screenshot({path:fileURLToPath(new URL(`${stage}.png`,output))});
    await host.page.evaluate(()=>window.__mapsTest.finish());
    await guest.page.waitForFunction(()=>window.__mapsTest.world()?.state==='over',null,{timeout:15000});
    for(const person of people){await person.page.locator('#btn-restart').click();await person.page.waitForFunction(()=>window.__mapsTest.lobby()&&!window.__mapsTest.lobby().world3d.loading,null,{timeout:120000});}
    await host.page.waitForFunction(()=>document.querySelector('#coop-start')&&!document.querySelector('#coop-start').disabled,null,{timeout:15000});
    assert.equal(await host.page.locator('#coop-code').textContent(),code,'returning to town must preserve the party');
  }
  assert.equal(report.maps.length,COOP_STAGES.length);assert.deepEqual(report.errors,[]);
  await writeFile(new URL('report.json',output),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
}catch(error){
  report.failure=error.message;report.worlds=[];
  for(const p of people)try{report.worlds.push(await p.page.evaluate(()=>{const g=window.__mapsTest.world(),l=window.__mapsTest.lobby();return{stage:g?.stageId,state:g?.state,time:g?.time,frames:g?.ticks,started:g?.coop?.started,me:g?.coop?.me,countdown:g?.coop?.startIn,players:g?.coop?.players(),storyClock:g?.story?.clock,tower:g?.endless?.wave.n,lobby:!!l,others:l?.others.size,status:document.querySelector('#coop-status')?.textContent,chat:document.querySelector('#chat-log')?.textContent,inParty:l?.chat?.inParty,inputDisabled:document.querySelector('#chat-input')?.disabled};}));await p.page.screenshot({path:fileURLToPath(new URL(`failure-${p.name}.png`,output))});}catch{}
  await writeFile(new URL('report.json',output),JSON.stringify(report,null,2));console.error(JSON.stringify(report,null,2));throw error;
}finally{await browser?.close();server.kill('SIGTERM');await service.close();}
