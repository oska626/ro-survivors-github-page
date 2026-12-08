import { coopEndpoint, COOP_MIN_PLAYERS } from './standalone-coop-protocol.js';
import { connectStandaloneCoop } from './standalone-coop-client.js';
export { standaloneCoopTownTransport } from './standalone-coop-town.js';
let liveParty=null,openParty=null,choosePartyStage=null,characterFacts=null;
export function bindStandaloneCoopTown(lobby,id){if(!liveParty||liveParty.closed||liveParty.characterId!==id)return false;lobby.standaloneParty=liveParty;liveParty.townLobby=lobby;lobby.pickLobby=async()=>{};return true;}
export function standaloneCoopTrip(character,stage){if(!liveParty||liveParty.closed||liveParty.characterId!==character.id)return false;choosePartyStage?.(stage);openParty?.();return true;}
export function refreshStandaloneCoopCharacter(character){if(liveParty&&!liveParty.closed&&liveParty.characterId===character.id)liveParty.character(characterFacts.look(character),characterFacts.facts(character));}
export { standaloneCoopTransport } from './standalone-coop-client.js';

export function installStandaloneCoop(adapters) {
  if (document.getElementById('coop-panel')) return;
  characterFacts=adapters;
  let mode = 'create', active = null, busy = false, previousFocus = null;
  const panel = document.createElement('section');
  panel.id = 'coop-panel'; panel.className = 'overlay hidden coop-overlay'; panel.lang = 'en'; panel.hidden = true;
  panel.innerHTML = `<div class="ro-window coop-window" role="dialog" aria-modal="true" aria-labelledby="coop-title">
    <div class="ro-title"><span id="coop-title">Play with friends</span><button class="ro-btn small" id="coop-close" type="button" aria-label="Close co-op">×</button></div>
    <div class="ro-body"><p class="coop-intro">2–4 players · All maps · 1× speed<br>The host must keep the game open.</p>
    <div id="coop-setup"><div class="coop-tabs"><button class="ro-btn primary" id="coop-create-tab" type="button">Create party</button><button class="ro-btn" id="coop-join-tab" type="button">Join party</button></div>
    <form id="coop-form"><label>Character<select id="coop-character" required></select></label>
    <label id="coop-code-field" hidden>Party code<input id="coop-join-code" maxlength="8" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="8-letter code"></label>
    <label>Password<input id="coop-password" type="password" minlength="4" maxlength="32" autocomplete="off" required placeholder="4–32 characters"></label>
    <button class="ro-btn primary" id="coop-connect" type="submit">Create party</button></form></div>
    <div id="coop-party" hidden><p class="coop-code-label">Party code</p><strong id="coop-code"></strong><button class="ro-btn small" id="coop-copy" type="button">Copy invite link</button>
    <ul id="coop-members"></ul><label class="coop-map-label">Map<select id="coop-stage"></select></label><p id="coop-map-status"></p><div class="coop-town-actions"><button class="ro-btn" id="coop-town" type="button">Prontera town</button><button class="ro-btn" id="coop-southgate" type="button">South Gate</button></div><button class="ro-btn primary" id="coop-start" type="button">Start battle</button><button class="ro-btn" id="coop-leave" type="button">Leave party</button></div>
    <p id="coop-status" role="status" aria-live="polite"></p><p class="coop-note">Your character and progress stay in this browser. Only a lost host connection pauses the party. A disconnected teammate has 60 seconds to return while everyone else keeps playing. Keep this tab open to reconnect; refreshing or closing it ends your run.</p></div></div>`;
  document.body.append(panel);
  const partyToggle=document.createElement('button');partyToggle.id='coop-party-open';partyToggle.className='ro-btn';partyToggle.type='button';partyToggle.hidden=true;partyToggle.textContent='Co-op party';document.body.append(partyToggle);
  const connection = document.createElement('aside');
  connection.id='coop-connection';connection.hidden=true;connection.setAttribute('role','status');connection.setAttribute('aria-live','polite');
  const connectionText=document.createElement('span'), leaveRun=document.createElement('button');
  leaveRun.type='button';leaveRun.className='ro-btn small';leaveRun.textContent='Leave battle';
  leaveRun.onclick=()=>active?.abandon();connection.append(connectionText,leaveRun);document.body.append(connection);
  let connectionTimer;
  function connectionStatus(value) {
    clearInterval(connectionTimer);
    connection.hidden=['online','closed'].includes(value.state);
    if(connection.hidden)return;
    const deadline=Date.now()+value.seconds*1000;
    const show=()=>{connectionText.textContent=value.message+(value.state==='reconnecting'?` (${Math.max(0,Math.ceil((deadline-Date.now())/1000))}s)`:'');};
    show();if(value.state==='reconnecting')connectionTimer=setInterval(show,1000);
  }
  const $ = selector => panel.querySelector(selector);
  const status = (text, error = false) => { $('#coop-status').textContent = text; $('#coop-status').classList.toggle('error', error); };
  const buttons = ['btn-coop','lobby-coop'].map(id => document.getElementById(id)).filter(Boolean);
  const refreshButtons = () => { const disabled = adapters.getCharacters().length === 0; for (const button of buttons) button.disabled = disabled; };
  const hide = () => { panel.hidden = true; panel.classList.add('hidden'); if (previousFocus?.isConnected) previousFocus.focus(); };
  const dismiss = () => { active?.close(); active = null; busy = false; hide(); };
  function setMode(next) {
    mode = next; $('#coop-code-field').hidden = mode !== 'join'; $('#coop-join-code').required = mode === 'join';
    $('#coop-connect').textContent = mode === 'create' ? 'Create party' : 'Join party';
    $('#coop-create-tab').classList.toggle('primary', mode === 'create'); $('#coop-join-tab').classList.toggle('primary', mode === 'join'); status('');
  }
  function render() {
    partyToggle.hidden=!active||active.closed||active.room?.phase==='playing'||!active.canTravel;
    if(active&&!active.closed)liveParty=active;else if(liveParty?.closed)liveParty=null;
    const room = active?.room;
    $('#coop-setup').hidden = !!room; $('#coop-party').hidden = !room;
    $('#coop-connect').disabled = busy; $('#coop-close').disabled = busy;
    if (!room) return;
    panel.dataset.partyCode = room.code; $('#coop-code').textContent = room.code;
    $('#coop-members').replaceChildren(...room.members.map(member => {
      const row = document.createElement('li'); const name = document.createElement('span'); name.textContent = member.name;
      const role = document.createElement('small'); role.textContent = !member.connected ? 'Reconnecting…' : member.mid === room.host ? 'Host' : 'Ready'; row.append(name, role); return row;
    }));
    $('#coop-start').hidden = active.me !== room.host;
    const catalog=adapters.stages?.()??[{id:'prontera',name:'Prontera Fields'}];
    const selected=room.stage;
    $('#coop-stage').replaceChildren(...catalog.map(stage=>{const option=document.createElement('option');option.value=stage.id;option.textContent=stage.name;return option;}));
    $('#coop-stage').value=selected;$('#coop-stage').disabled=active.me!==room.host||room.phase!=='waiting';
    const blocked=room.members.filter(member=>!member.stages.includes(selected));
    $('#coop-map-status').textContent=blocked.length?`Not unlocked for: ${blocked.map(member=>member.name).join(', ')}`:selected==='endless'?`Tower floors 1–${Math.min(...room.members.map(member=>member.towerMax))} are open for everyone.`:'Everyone can enter this map.';
    $('#coop-town').disabled=busy||room.phase==='playing'||!active.canTravel;$('#coop-southgate').disabled=busy||room.phase==='playing'||!active.canTravel;
    const ready=room.members.length>=COOP_MIN_PLAYERS&&room.members.every(member=>member.connected)&&!blocked.length;
    $('#coop-start').disabled = busy || !active.online || room.phase !== 'waiting' || !ready;
    status(room.phase !== 'waiting' ? room.phase==='finished'?'Return to town. The party stays together for your next map.':'Loading the battlefield…' : ready ? active.me === room.host ? `${room.members.length}/4 players ready. Start now or invite more friends.` : 'Ready. Waiting for the host to start.' : 'Share the invite link and password with your friends.');
  }
  function open() {
    const characters = adapters.getCharacters(); if (!characters.length) return;
    previousFocus = document.activeElement;
    const preferred = adapters.currentCharacter()?.id;
    $('#coop-character').replaceChildren(...characters.map(character => { const option = document.createElement('option'); option.value = character.id; option.textContent = `${character.name} · Lv ${character.level ?? 1}`; return option; }));
    if (characters.some(character => character.id === preferred)) $('#coop-character').value = preferred;
    if (active?.closed) active = null;
    if(active){$('#coop-character').value=active.characterId;const current=adapters.getCharacter(active.characterId);if(current)refreshStandaloneCoopCharacter(current);}
    if (!active) {
      const invitation = new URLSearchParams(location.search).get('coop');
      if (invitation && /^[A-Z2-9]{8}$/.test(invitation)) { setMode('join'); $('#coop-join-code').value = invitation; }
    }
    render(); panel.hidden = false; panel.classList.remove('hidden'); $('#coop-character').focus();
  }
  openParty=open;choosePartyStage=stage=>{if(active?.me===active?.host)active.selectStage(stage);};
  partyToggle.onclick=open;
  for (const button of buttons) button.addEventListener('click', open);
  $('#coop-create-tab').onclick = () => setMode('create'); $('#coop-join-tab').onclick = () => setMode('join');
  $('#coop-close').onclick = dismiss;
  $('#coop-leave').onclick = () => { active?.close(); active = null; busy = false; render(); status('Party closed.'); };
  $('#coop-copy').onclick = async () => {
    if (!active?.room) return;
    const invite = new URL(location.href); invite.searchParams.set('coop', active.room.code);
    try { await navigator.clipboard.writeText(invite.href); status('Invite link copied. Share the password separately.'); }
    catch { status(`Party code: ${active.room.code}. Share this code and your password.`); }
  };
  $('#coop-stage').onchange=()=>active?.selectStage($('#coop-stage').value);
  $('#coop-town').onclick=()=>active?.travelTown('prontera',active.me===active.host);
  $('#coop-southgate').onclick=()=>active?.travelTown('southgate',active.me===active.host);
  $('#coop-start').onclick=()=>{if(active&&!busy){busy=true;active.start($('#coop-stage').value);render();}};
  $('#coop-form').onsubmit = async event => {
    event.preventDefault(); if (busy) return;
    const character = adapters.getCharacter($('#coop-character').value); if (!character) return status('Choose a character.', true);
    if (adapters.canJoin && !adapters.canJoin(character)) return status('Finish or discard this character’s saved solo run before joining co-op.', true);
    busy = true; render(); status('Connecting…');
    let session;
    try {
      const response = await fetch(new URL('./standalone-town-config.json', import.meta.url), { cache:'no-store' });
      if (!response.ok) throw new Error('Could not load the co-op server configuration.');
      const config = await response.json();
      session = connectStandaloneCoop({ url:coopEndpoint(config.roomsUrl, location.href), mode, code:$('#coop-join-code').value.trim().toUpperCase(), password:$('#coop-password').value, name:character.name, look:adapters.look(character),
        onStatus:value=>{connectionStatus(value);if(value.state==='closed')partyToggle.hidden=true;},
        facts:adapters.facts?.(character)??{stages:['prontera'],towerMax:0},
        onNotice:message=>{adapters.notice?.(message);},
        onTown:async place=>{busy=true;hide();try{await adapters.town(character.id,place);if(place==='southgate')session.sendTown({t:'townEnter',place,x:0,y:0,f:0});}catch(error){status(error.message,true);}finally{busy=false;render();}},
        onRoom:() => { if (active === session) render(); },
        onError:message => { busy = false; render(); status(message, true); },
        onClosed:message => { if (active !== session) return; active = null; busy = false; if (!panel.hidden) { render(); status(message, true); } },
        onStart:async () => {
          busy = true; hide();
          try { const current = adapters.getCharacter(character.id); if (!current) throw new Error('This character is no longer available.'); if (adapters.canJoin && !adapters.canJoin(current)) throw new Error('Finish or discard this character’s saved solo run before joining co-op.'); if(!adapters.facts(current).stages.includes(session.room.stage))throw new Error('This character can no longer enter the selected map.'); const world = await adapters.start(current, session); if (!world) throw new Error('The battle could not start.'); await session.bindWorld(world); }
          catch (error) { session.close(); active = null; busy = false; adapters.restore(character.id); open(); status(error.message, true); }
          finally { busy = false; }
        },
      });
      session.characterId=character.id;session.showParty=open;active=session;liveParty=session;await session.ready; $('#coop-password').value = ''; busy = false; render();
    } catch (error) { session?.close(); if (active === session) active = null; busy = false; render(); status(error.message, true); }
  };
  panel.addEventListener('keydown', event => { if (event.key === 'Escape' && !busy) { event.preventDefault(); event.stopPropagation(); dismiss(); } });
  const slots = document.getElementById('slots');
  if (slots) new MutationObserver(refreshButtons).observe(slots, { childList:true });
  window.addEventListener('ro-local-save-imported', refreshButtons); refreshButtons();
}
