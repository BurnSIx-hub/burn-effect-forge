/**
 * 🔥 Кузня эффектов — способы выдачи рецепта.
 *
 *  - по цели: выделенные цели (или выбранные токены) получают эффект,
 *    по желанию после проваленного спасброска;
 *  - заклинание или умение: предмет с активностью dnd5e, которая
 *    накладывает эффект. Его можно отдать НПС или игроку;
 *  - благословение: дар в листе персонажа (умение «Сверхъестественный
 *    дар → Благословение»), эффект действует, пока предмет в листе;
 *  - регион — в region-behavior.js.
 *
 * У предметов во флагах recipeId: живое обновление находит и их.
 */

import { MODULE_ID, SOURCE } from "./constants.js";
import { buildEffectData } from "./compiler.js";
import { Library } from "./library.js";
import { applyRecipe, removeRecipe, flagsOf } from "./applier.js";

const loc = (key) => game.i18n.localize(key);
const fmt = (key, data) => game.i18n.format(key, data);

const gmWhisper = () => ChatMessage.getWhisperRecipients("GM").map((u) => u.id);

/** Цели действия: наведённые цели, иначе выбранные токены */
export function pickTokens() {
  const targets = [...game.user.targets];
  if (targets.length) return targets;
  return canvas?.tokens?.controlled ?? [];
}

/* ---------------------------------- Цели ---------------------------------- */

/**
 * Спасбросок персонажа против СЛ. Бросок уходит в чат как обычно.
 * @returns {Promise<boolean|null>} true — спасся, null — бросок отменён
 */
export async function rollSave(actor, ability, dc) {
  const rolls = await actor.rollSavingThrow({ ability, target: dc }, { configure: false }, {});
  const roll = rolls?.[0];
  if (!roll) return null;
  return roll.isSuccess ?? (roll.total >= dc);
}

/**
 * Наложить рецепт на токены.
 * @param {string} recipeId
 * @param {Token[]} tokens
 * @param {{ability?: string, dc?: number}} [save]  без ability — без спасброска
 */
export async function applyToTokens(recipeId, tokens, save = {}) {
  const recipe = Library.get(recipeId);
  if (!recipe) return;
  const lines = [];
  const seen = new Set();
  for (const token of tokens) {
    const actor = token.actor;
    if (!actor || seen.has(actor.uuid)) continue;
    seen.add(actor.uuid);
    if (save.ability) {
      const saved = await rollSave(actor, save.ability, Number(save.dc) || 10);
      if (saved === null) continue;
      if (saved) {
        lines.push(fmt("BEF.Chat.Saved", { actor: foundry.utils.escapeHTML(actor.name) }));
        continue;
      }
    }
    const res = await applyRecipe(actor, recipeId, { source: SOURCE.TARGET });
    // Имя персонажа задаёт его владелец — в HTML сообщения только экранированным
    lines.push(fmt(`BEF.Chat.Status.${res.status}`, { actor: foundry.utils.escapeHTML(actor.name) }));
  }
  if (lines.length) {
    ChatMessage.create({
      content: `<p><strong>${foundry.utils.escapeHTML(recipe.name)}</strong></p><ul>${lines.map((l) => `<li>${l}</li>`).join("")}</ul>`,
      whisper: gmWhisper(),
      speaker: { alias: loc("BEF.Title") }
    });
  }
}

export async function removeFromTokens(recipeId, tokens) {
  let n = 0;
  const seen = new Set();
  for (const token of tokens) {
    const actor = token.actor;
    if (!actor || seen.has(actor.uuid)) continue;
    seen.add(actor.uuid);
    n += await removeRecipe(actor, recipeId);
  }
  return n;
}

/* ------------------------------- Предметы --------------------------------- */

const FOLDER_FLAG = "forgeFolder";

/** Папка «🔥 Кузня эффектов» в каталоге предметов */
async function itemsFolder() {
  const existing = game.folders.find((f) => f.type === "Item" && f.getFlag(MODULE_ID, FOLDER_FLAG));
  if (existing) return existing;
  return Folder.create({ name: loc("BEF.Title"), type: "Item", color: "#7a2e12", flags: { [MODULE_ID]: { [FOLDER_FLAG]: true } } });
}

/**
 * Создать заклинание или умение, которое накладывает рецепт.
 * @param {string} recipeId
 * @param {object} opts
 * @param {string} opts.name
 * @param {"spell"|"feat"} opts.kind
 * @param {number} opts.level          круг заклинания (0 — заговор)
 * @param {"save"|"utility"} opts.activity  спасбросок или без броска
 * @param {string} opts.ability        характеристика спасброска
 * @param {"spellcasting"|"flat"} opts.dcMode
 * @param {number} opts.dc
 * @param {string} opts.activation     action|bonus|reaction
 * @param {number} opts.range          футы
 * @param {number} opts.targets        сколько целей
 * @param {Actor[]} [opts.actors]      кому выдать; пусто — в каталог предметов
 */
export async function createSpellItem(recipeId, opts) {
  const recipe = Library.get(recipeId);
  if (!recipe) return [];
  const { data: effectData } = buildEffectData(recipe, { stage: 0, resolve: Library.resolve });
  const effectId = foundry.utils.randomID();
  const activityId = foundry.utils.randomID();
  effectData._id = effectId;
  effectData.transfer = false;
  effectData.flags[MODULE_ID].source = SOURCE.SPELL;

  const isSave = opts.activity === "save";
  const activation = { type: opts.activation || "action", value: 1 };
  const range = { units: "ft", value: String(Number(opts.range) || 60) };
  const target = { affects: { count: String(Number(opts.targets) || 1), type: "creature" }, prompt: true };
  // override: у умения нет своих полей активации, у заклинания они есть —
  // с override активность одинаково работает в обоих
  const activity = {
    _id: activityId,
    type: isSave ? "save" : "utility",
    activation: { ...activation, override: true },
    range: { ...range, override: true },
    target: { ...target, override: true },
    effects: [isSave ? { _id: effectId, onSave: false } : { _id: effectId }]
  };
  if (isSave) {
    activity.save = {
      ability: [opts.ability || "wis"],
      dc: opts.dcMode === "flat"
        ? { calculation: "", formula: String(Number(opts.dc) || 13) }
        : { calculation: "spellcasting", formula: "" }
    };
    activity.damage = { onSave: "none", parts: [] };
  }

  const kind = opts.kind === "feat" ? "feat" : "spell";
  const system = {
    description: { value: effectData.flags[MODULE_ID].trueDescription },
    activities: { [activityId]: activity }
  };
  if (kind === "spell") {
    system.level = Math.min(9, Math.max(0, Number(opts.level) || 0));
    system.school = "nec";
    system.properties = ["vocal", "somatic"];
    system.method = "spell";
    system.prepared = 2; // «всегда подготовлено»
    Object.assign(system, { activation, range, target });
  } else {
    system.type = { value: "monster", subtype: "" };
  }

  const itemData = {
    name: opts.name?.trim() || recipe.name,
    type: kind,
    img: recipe.img,
    system,
    effects: [effectData],
    flags: { [MODULE_ID]: { recipeId, kind: SOURCE.SPELL } }
  };

  const actors = opts.actors ?? [];
  if (!actors.length) {
    const folder = await itemsFolder();
    const item = await Item.create({ ...itemData, folder: folder.id }, { keepEmbeddedIds: true });
    return item ? [item] : [];
  }
  const created = [];
  for (const actor of actors) {
    const [item] = await actor.createEmbeddedDocuments("Item", [itemData], { keepEmbeddedIds: true });
    if (item) created.push(item);
  }
  return created;
}

/**
 * Даровать благословение: умение-дар с эффектом, действующим, пока
 * предмет в листе. Повторно тот же дар одному персонажу не выдаётся.
 * @param {string} recipeId
 * @param {Actor[]} actors   пусто — дар ложится в каталог предметов
 */
export async function grantBlessing(recipeId, actors = []) {
  const recipe = Library.get(recipeId);
  if (!recipe) return { created: [], skipped: [] };
  const { data: effectData } = buildEffectData(recipe, { stage: 0, resolve: Library.resolve });
  effectData.transfer = true;
  effectData.flags[MODULE_ID].source = SOURCE.BLESSING;
  effectData.flags[MODULE_ID].appliedAt = game.time.worldTime;

  const itemData = {
    name: effectData.name,
    type: "feat",
    img: recipe.img,
    system: {
      type: { value: "supernaturalGift", subtype: "blessing" },
      description: { value: effectData.description }
    },
    effects: [effectData],
    flags: { [MODULE_ID]: { recipeId, kind: SOURCE.BLESSING } }
  };

  const created = [];
  const skipped = [];
  if (!actors.length) {
    const folder = await itemsFolder();
    const item = await Item.create({ ...itemData, folder: folder.id });
    if (item) created.push(item);
    return { created, skipped };
  }
  for (const actor of actors) {
    const has = actor.items.some((i) => i.flags?.[MODULE_ID]?.recipeId === recipeId
      && i.flags?.[MODULE_ID]?.kind === SOURCE.BLESSING);
    if (has) {
      skipped.push(actor.name);
      continue;
    }
    const [item] = await actor.createEmbeddedDocuments("Item", [itemData]);
    if (item) created.push(item);
  }
  return { created, skipped };
}

/** Забрать благословение рецепта у персонажей */
export async function revokeBlessing(recipeId, actors) {
  let n = 0;
  for (const actor of actors) {
    const ids = actor.items
      .filter((i) => i.flags?.[MODULE_ID]?.recipeId === recipeId && i.flags?.[MODULE_ID]?.kind === SOURCE.BLESSING)
      .map((i) => i.id);
    if (ids.length) {
      await actor.deleteEmbeddedDocuments("Item", ids);
      n += ids.length;
    }
  }
  return n;
}

/* ----------------------------- Сводка по сцене ---------------------------- */

/**
 * Что сейчас наложено на персонажей: для вкладки «Наложенное» в окне Кузни.
 * @param {"scene"|"players"|"world"} scope  токены этой сцены, персонажи
 *   игроков или все персонажи мира вместе с токенами сцены
 */
export function appliedOverview(scope = "scene") {
  const actors = new Map();
  if (scope !== "players") {
    for (const token of canvas?.scene?.tokens ?? []) if (token.actor) actors.set(token.actor.uuid, token.actor);
  }
  for (const actor of game.actors) {
    if (scope === "world" || (scope === "players" && actor.hasPlayerOwner)) actors.set(actor.uuid, actor);
  }

  const rows = [];
  for (const actor of actors.values()) {
    const entries = [];
    const push = (effect, item) => {
      const f = flagsOf(effect);
      if (!f?.recipeId) return;
      const recipe = Library.get(f.recipeId);
      const stages = recipe ? 1 + recipe.stages.length : 1;
      entries.push({
        uuid: effect.uuid,
        name: f.trueName ?? effect.name,
        shownName: effect.name,
        img: effect.img,
        hidden: !!f.rules?.hidden,
        recipeId: f.recipeId,
        stageIndex: f.stage ?? 0,
        stage: (f.stage ?? 0) + 1,
        stages,
        hasStages: stages > 1,
        canDown: (f.stage ?? 0) > 0,
        canUp: (f.stage ?? 0) < stages - 1,
        source: item ? (item.flags?.[MODULE_ID]?.kind ?? SOURCE.SPELL) : (f.source ?? SOURCE.TARGET),
        sourceLabel: loc(`BEF.Source.${item ? (item.flags?.[MODULE_ID]?.kind ?? SOURCE.SPELL) : (f.source ?? SOURCE.TARGET)}`),
        orphan: !recipe,
        isItem: !!item,
        itemUuid: item?.uuid ?? null
      });
    };
    for (const effect of actor.effects) push(effect, null);
    for (const item of actor.items) {
      // Заклинание в листе ни на кого не действует — показываем только дары
      if (item.flags?.[MODULE_ID]?.kind !== SOURCE.BLESSING) continue;
      for (const effect of item.effects) push(effect, item);
    }
    if (entries.length) rows.push({ uuid: actor.uuid, name: actor.name, img: actor.img, effects: entries });
  }
  rows.sort((a, b) => a.name.localeCompare(b.name, game.i18n.lang));
  return rows;
}
