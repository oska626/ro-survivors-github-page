const SPEEDS = [1, 2, 3];
const COMPACT_KEY = "ro-survivors:battle-compact-drops";
const icon = paths => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
const ICONS = {
  compact: icon('<path d="m12 3 6 7-6 7-6-7Z"/><path d="M5 21h14M3 14l2 3m16-3-2 3"/>'),
  autoPick: icon('<rect x="8" y="3" width="12" height="17" rx="2"/><path d="M4 7v13a2 2 0 0 0 2 2m5-10 2 2 4-4"/>'),
  autoChest: icon('<path d="M3 11h18v9H3Zm0 0V8a5 5 0 0 1 5-5h8a5 5 0 0 1 5 5v3M8 3v8m8-8v8"/><rect x="10" y="10" width="4" height="5" rx="1"/>'),
  speed: icon('<path d="m3 5 9 7-9 7Zm9 0 9 7-9 7"/>'),
};

export function nextBattleSpeed(speed) {
  return SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length];
}

// Reuse the current offer, including rerolls, and leave incompatible chest
// replacements and special choices in the player's hands.
export function resolveBattleAutoChoice(game, kind, adapters) {
  if (game.state !== "levelup") return false;
  if (kind === "autoPick" && game.autoPick && game.pendingLevelUps > 0 && game.hand?.level?.length) {
    const choice = adapters.pickLevel(game, game.hand.level);
    adapters.closePicker();
    game.choose(choice);
    return true;
  }
  if (kind === "autoChest" && game.autoChest && game.hand?.chest?.length) {
    const choices = game.hand.chest.filter(choice => {
      const current = game.runItems.slots.get(choice.slot);
      return !current || current.item === choice.item;
    });
    if (!choices.length) return false;
    const choice = adapters.pickChest(game, choices);
    adapters.closePicker();
    game.chooseChest(choice);
    return true;
  }
  return false;
}

export function canSimplifyBattleDrop(drop) {
  return ["gear", "card", "egg"].includes(drop.kind) && !drop.roll && !drop.result;
}

export function mountBattleControls({ game, enabled, text, getSpeed, setSpeed,
  pickLevel, pickChest, closePicker, checkpoint, dropName, toast,
  root = document.getElementById("battle-controls"), storage }) {
  if (!root || !enabled || game.endless || game.isStory || game.coop || game.standaloneCoop) return null;
  let compact = false, settingsStorage;
  try {
    settingsStorage = storage ?? globalThis.localStorage;
    compact = settingsStorage?.getItem(COMPACT_KEY) === "1";
  } catch { /* Session-only setting. */ }
  const labels = {
    compact: () => text("Omitir presentación del botín", "Skip drop display", "略過掉落展示", "Pular exibição dos drops", "ドロップ表示を省略"),
    autoPick: () => text("Auto habilidades", "Auto skills", "自動選取卡片", "Habilidades auto", "スキル自動"),
    autoChest: () => text("Auto cofres", "Auto chests", "自動選取寶箱", "Baús auto", "宝箱自動"),
    speed: () => text("Velocidad", "Battle speed", "戰鬥加速", "Velocidade", "戦闘速度"),
  };
  const shortLabels = {
    compact: () => text("Omitir", "Skip", "略過展示", "Pular", "表示省略"),
    autoPick: () => text("Cartas", "Cards", "選取卡片", "Cartas", "スキル"),
    autoChest: () => text("Cofre", "Chest", "選取寶箱", "Baú", "宝箱"),
    speed: () => text(`${getSpeed()}×`, `${getSpeed()}×`, `速度 ${getSpeed()}×`, `${getSpeed()}×`, `速度 ${getSpeed()}×`),
  };
  const hints = {
    compact: text("Omite la presentación del botín; conserva los premios.", "Show drops as brief notices; keep every reward.", "略過掉落展示，改用簡短提示；獎勵照常取得。", "Mostra drops em avisos curtos; mantém os prêmios.", "報酬をそのまま獲得し、表示を短い通知にします。"),
    autoPick: text("Prioriza las habilidades enfocadas; las demás se eligen al azar.", "Prefer focused skills; otherwise choose at random.", "優先選擇已標記的技能，其餘依原規則隨機選擇。", "Prioriza habilidades marcadas; senão escolhe ao acaso.", "指定したスキルを優先し、それ以外はランダムに選びます。"),
    autoChest: text("Elige premios compatibles; los reemplazos se eligen a mano.", "Choose compatible rewards; select replacements by hand.", "自動選擇相容獎勵；需要替換現有物品時仍手動選擇。", "Escolhe prêmios compatíveis; trocas são manuais.", "適合する報酬を自動選択し、装備交換は手動で選びます。"),
    speed: text("Cambiar 1× → 2× → 3× → 1×", "Cycle 1× → 2× → 3× → 1×", "點擊切換 1× → 2× → 3× → 1×", "Alternar 1× → 2× → 3× → 1×", "1× → 2× → 3× → 1× の順に切り替え"),
  };
  const buttons = new Map();
  const hud = root.closest("#hud");
  hud?.classList.add("has-battle-controls");
  root.replaceChildren();
  root.setAttribute("role", "group");
  root.setAttribute("aria-label", text("Opciones de combate", "Battle controls", "戰鬥快捷設定", "Opções de combate", "戦闘設定"));
  const autoGroup = document.createElement("div");
  autoGroup.className = "battle-auto-controls";
  autoGroup.setAttribute("role", "group");
  autoGroup.setAttribute("aria-labelledby", "battle-auto-title");
  const autoTitle = document.createElement("div");
  autoTitle.id = "battle-auto-title";
  autoTitle.className = "battle-controls-title";
  autoGroup.append(autoTitle);
  for (const key of ["speed", "compact", "autoPick", "autoChest"]) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "battle-control";
    button.dataset.battleControl = key;
    button.title = hints[key];
    button.innerHTML = `<span class="battle-control-icon">${ICONS[key]}</span><span class="battle-control-label"></span><span class="battle-control-check" aria-hidden="true">${icon('<path d="m5 12 4 4L19 6"/>')}</span>`;
    button.addEventListener("click", event => {
      event.stopPropagation();
      if (game.state === "over" || game.player.dead) return;
      if (key === "speed") setSpeed(nextBattleSpeed(getSpeed()));
      else if (key === "compact") {
        compact = !compact;
        try { settingsStorage?.setItem(COMPACT_KEY, compact ? "1" : "0"); } catch { /* Session-only setting. */ }
      } else {
        game[key] = !game[key];
        resolveBattleAutoChoice(game, key, { pickLevel, pickChest, closePicker });
      }
      checkpoint();
      update();
    });
    // Battle movement also listens on the page: keep control gestures local.
    for (const event of ["pointerdown", "pointerup", "dblclick"]) {
      button.addEventListener(event, e => e.stopPropagation());
    }
    button.addEventListener("keydown", event => {
      if ([" ", "Enter"].includes(event.key)) event.stopPropagation();
    });
    (key === "speed" ? root : autoGroup).append(button);
    buttons.set(key, button);
  }
  root.append(autoGroup);
  let signature = "";
  function update() {
    root.hidden = game.state === "over";
    const state = [compact, game.autoPick, game.autoChest, getSpeed(), game.player.dead, labels.speed()];
    const next = JSON.stringify(state);
    if (signature === next) return;
    signature = next;
    autoTitle.textContent = text("Auto", "Auto", "自動", "Auto", "自動");
    const on = text("Sí", "On", "開", "Ligado", "オン");
    const off = text("No", "Off", "關", "Desligado", "オフ");
    for (const [key, button] of buttons) {
      const active = key === "compact" ? compact : key === "speed" ? getSpeed() > 1 : !!game[key];
      const suffix = key === "speed" ? ` ${getSpeed()}×` : `${text(": ", ": ", "：", ": ", "：")}${active ? on : off}`;
      const fullLabel = labels[key]() + suffix;
      button.querySelector(".battle-control-label").textContent = shortLabels[key]();
      button.setAttribute("aria-label", shortLabels[key]() + (key === "speed" ? "" : suffix));
      button.title = `${fullLabel}\n${hints[key]}`;
      button.classList.toggle("active", active);
      button.disabled = game.player.dead;
      if (key !== "speed") button.setAttribute("aria-pressed", String(active));
    }
  }
  update();
  return {
    update,
    reveal(drop, done) {
      if (!compact || !canSimplifyBattleDrop(drop)) return false;
      toast(dropName(drop), drop.quality);
      drop.closed?.();
      done();
      return true;
    },
    destroy() { root.hidden = true; root.replaceChildren(); hud?.classList.remove("has-battle-controls"); },
  };
}
