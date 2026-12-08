import { validateLook } from './standalone-town-protocol.js';

export const COOP_VERSION = 3;
export const COOP_STAGE = 'prontera';
export const COOP_STAGES = Object.freeze(['prontera','sewer','sunken_story','sunken','byalan','payon','payon_cave','prt_castle','geffen','goblin_camp','goblin_throne','pyramid','louyang','mvp_arena','endless']);
export const COOP_PLAYERS = 4;
export const COOP_MIN_PLAYERS = 2;
export const COOP_RECONNECT_SECONDS = 60;
export const COOP_PATH = '/coop/v1';
export const COOP_MAX_PACKET = 131072;
const jobs = new Set(['swordsman','mage','archer','acolyte','merchant','thief','knight','crusader','wizard','sage','hunter','bard','dancer','priest','monk','blacksmith','alchemist','assassin','rogue','taekwon','ninja','gunslinger','star_gladiator','soul_linker']);
const hostOnly = new Set(['mobs','t3','cast','got','chest','bank','win','go','roll','rolled','over','bye','tower']);
const playerMessages = new Set(['me','skills','hits','take','help','rollPick','acts','inc']);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const finite = value => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1e12;

export function coopEndpoint(roomsUrl, pageUrl) {
  const url = new URL(roomsUrl);
  const page = new URL(pageUrl);
  const local = host => ['localhost','127.0.0.1','[::1]'].includes(host);
  if (url.username || url.password || !(url.protocol === 'wss:' || url.protocol === 'ws:' && local(url.hostname) && local(page.hostname))) throw new Error('A secure co-op server URL is required.');
  url.pathname = COOP_PATH;
  url.search = ''; url.hash = '';
  return url.href;
}

export function coopLook(value) {
  if (!object(value)) return null;
  const pets = new Set(typeof value.pet === 'string' && /^[a-z0-9_]{1,40}$/.test(value.pet) ? [value.pet] : []);
  const equipment = { has:() => true };
  return validateLook(value, jobs, { items:equipment, headgear:equipment, pets, cartCount:5 });
}

export function validCoopData(value, isHost) {
  if (!object(value) || typeof value.k !== 'string' || !(playerMessages.has(value.k) || isHost && hostOnly.has(value.k))) return false;
  let budget = 20000;
  const safe = (item, depth = 0) => {
    if (--budget < 0 || depth > 6) return false;
    if (item === null || typeof item === 'boolean') return true;
    if (typeof item === 'number') return finite(item);
    if (typeof item === 'string') return item.length <= 256;
    if (Array.isArray(item)) return item.length <= 2048 && item.every(entry => safe(entry, depth + 1));
    if (!object(item) || Object.keys(item).length > 24) return false;
    return Object.entries(item).every(([key, entry]) => !['__proto__','constructor','prototype'].includes(key) && key.length <= 40 && safe(entry, depth + 1));
  };
  if (!safe(value)) return false;
  if (value.k === 'me') return ['x','y','f','hp','mhp'].every(key => finite(value[key])) && value.mhp > 0 && value.hp >= 0 && value.f >= 0 && value.f <= 255;
  if (value.k === 'mobs') return ['n','u','d','g'].every(key => Array.isArray(value[key])) && value.n.every(entry => Array.isArray(entry) && entry.length >= 7) && value.u.every(entry => Array.isArray(entry) && entry.length >= 5);
  if (value.k === 'hits') return Array.isArray(value.h) && value.h.every(entry => Array.isArray(entry) && entry.length === 2 && entry.every(finite));
  if (value.k === 'skills') return Array.isArray(value.s);
  if (value.k === 'acts') return Array.isArray(value.a) && value.a.length <= 24;
  if (value.k === 'go' || value.k === 'win') return finite(value.secs) && value.secs >= 0 && value.secs <= 600;
  if (value.k === 'over') return typeof value.win === 'boolean';
  if (value.k === 'tower') return ['state','start','clear'].includes(value.event) && Number.isInteger(value.floor) && value.floor >= 1 && value.floor <= 60 && (value.event !== 'state' || ['pick','intro','rest','fight','done'].includes(value.state));
  if (value.k === 'take') return Number.isSafeInteger(value.nid) && value.nid > 0;
  if (value.k === 'rollPick') return Number.isSafeInteger(value.id) && ['need','greed','pass'].includes(value.c);
  return true;
}

export function parseCoopRoom(value) {
  if (!object(value) || !/^[A-Z2-9]{8}$/.test(value.code) || !COOP_STAGES.includes(value.stage) || !['waiting','playing','finished'].includes(value.phase) || !Array.isArray(value.members) || value.members.length < 1 || value.members.length > COOP_PLAYERS) return null;
  const members = value.members.map(member => {
    const look = coopLook(member?.look);
    return member && Number.isInteger(member.mid) && member.mid >= 1 && member.mid <= COOP_PLAYERS && typeof member.name === 'string' && member.name.length <= 24 && look ? { mid:member.mid, name:member.name, look, connected:member.connected !== false, active:member.active !== false, town:member.town === true, place:member.place === 'southgate' ? 'southgate' : 'prontera', stages:Array.isArray(member.stages) ? member.stages.filter(stage=>COOP_STAGES.includes(stage)) : [COOP_STAGE], towerMax:Number.isInteger(member.towerMax)?Math.max(0,Math.min(60,member.towerMax)):0 } : null;
  });
  if (members.some(member => !member) || new Set(members.map(member => member.mid)).size !== members.length || !members.some(member => member.mid === value.host)) return null;
  return { code:value.code, stage:value.stage, phase:value.phase, host:value.host, members, paused:value.paused === true, run:Number.isSafeInteger(value.run)?value.run:0, seed:Number.isSafeInteger(value.seed)?value.seed:0, towerMax:Number.isInteger(value.towerMax)?Math.max(0,Math.min(60,value.towerMax)):0 };
}

export function coopCharacterFacts(value) {
  if (!object(value) || !Array.isArray(value.stages) || value.stages.length > COOP_STAGES.length || value.stages.some(stage=>!COOP_STAGES.includes(stage)) || !Number.isInteger(value.towerMax) || value.towerMax<0 || value.towerMax>60) return null;
  return {stages:[...new Set(value.stages)],towerMax:value.towerMax};
}
