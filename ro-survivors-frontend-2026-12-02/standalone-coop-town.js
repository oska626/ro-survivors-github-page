export function standaloneCoopTownTransport(session) {
  return class {
    constructor(hello,handlers) {
      this.session=session;this.lobby=1;const peers=new Set();
      const label=()=>{const el=globalThis.document?.getElementById('lobby-online');if(el){el.textContent=`Co-op party · ${peers.size+1} players`;el.onclick=()=>session.showParty?.();}};
      const next={...handlers,welcome:(id,members,gm)=>{peers.clear();for(const m of members)peers.add(m.id);handlers.welcome(id,members,gm);label();},status:(state)=>{handlers.status(state);if(state==='online')label();},join:member=>{peers.add(member.id);handlers.join(member);label();},leave:id=>{peers.delete(id);handlers.leave(id);label();}};
      session.attachTown(hello,next);queueMicrotask(()=>{const chat=session.townLobby?.chat;chat?.setParty(true);this.input=chat?.input;this.key=event=>{if(event.key==='Enter'&&!event.shiftKey&&!event.isComposing){event.preventDefault();event.stopPropagation();chat.form.requestSubmit();}};this.input?.addEventListener('keydown',this.key);const friends=globalThis.document?.getElementById('lobby-friends');if(friends)friends.hidden=true;label();});
    }
    get online(){return this.session.online;}
    send(value){
      if(value.t==='move')return this.session.sendTown({t:'townMove',x:value.x,y:value.y,f:value.f});
      if(value.t==='chat')return this.session.say(value.text);
      if(value.t==='partyLeave'){this.session.close();return true;}
      if(value.t==='profile'||value.t==='channels'||value.t==='look')return true;
      return false;
    }
    switchLobby(){this.session.showParty?.();}
    solo(){this.session.close();}
    close(){this.input?.removeEventListener('keydown',this.key);this.session.detachTown();}
  };
}
