/**
 * 🔥 Кузня эффектов — наложение, живое обновление, стадии, снятие.
 *
 * Каждая копия эффекта на персонаже помнит во флагах, из какого она рецепта
 * (recipeId), на какой стадии (stage), когда наложена (appliedAt) и хэш
 * собранного. Этого хватает, чтобы:
 *  - пересобранный рецепт обновил все свои копии (syncAll);
 *  - проклятие крепчало со временем (tickStages);
 *  - «Снятие проклятия» снимало то, что им снимается (dispel).
 *
 * Всё, что меняет чужих персонажей, выполняет активный Мастер.
 */

import { MODULE_ID, SOURCE, STACKING } from "./constants.js";
import {
  buildEffectData, buildEffectUpdate, autoStage, stageCount, stageLabel, hashString, stageThresholdSeconds
} from "./compiler.js";
import { Library } from "./library.js";

const loc = (key) => game.i18n.localize(key);
const fmt = (key, data) => game.i18n.format(key, data);

/**
 * Опция создания/обновления: «это делает сама Кузня», хук стопки пропускает.
 * Каждый раз новый объект: Foundry дописывает в переданные опции parent
 * и прочее, и общий объект при двух одновременных наложениях отправлял
 * оба эффекта одному персонажу.
 */
export const bypass = () => ({ [MODULE_ID]: { bypass: true } });

export const flagsOf = (effect) => effect?.flags?.[MODULE_ID] ?? null;
export const isForgeEffect = (effect) => !!flagsOf(effect)?.recipeId;

/* ------------------------------- Обход мира ------------------------------- */

/** Все персонажи мира: из каталога и несвязанные токены на всех сценах */
export function* allActors() {
  yield* game.actors;
  for (const scene of game.scenes) {
    for (const token of scene.tokens) {
      if (token.actorLink) continue;
      const actor = token.actor;
      if (actor) yield actor;
    }
  }
}

/**
 * Все копии эффектов Кузни: на персонажах, на их предметах (благословения,
 * заклинания) и на предметах в каталоге мира.
 * @returns {Generator<{effect: ActiveEffect, actor: Actor|null, item: Item|null}>}
 */
export function* forgeEffects() {
  for (const actor of allActors()) {
    for (const effect of actor.effects) if (isForgeEffect(effect)) yield { effect, actor, item: null };
    for (const item of actor.items) {
      for (const effect of item.effects) if (isForgeEffect(effect)) yield { effect, actor, item };
    }
  }
  for (const item of game.items) {
    for (const effect of item.effects) if (isForgeEffect(effect)) yield { effect, actor: null, item };
  }
}

/** Копии рецепта прямо на персонаже (не на его предметах) */
function actorCopies(actor, recipeId) {
  return actor.effects.filter((e) => flagsOf(e)?.recipeId === recipeId);
}

const effectStart = () => foundry.utils.getDocumentClass("ActiveEffect").getEffectStart();

/* -------------------------------- Наложение ------------------------------- */

/**
 * Наложить рецепт на персонажа с учётом правила повторного наложения.
 * @param {Actor} actor
 * @param {string} recipeId
 * @param {object} [opts]
 * @param {string} [opts.source]          откуда эффект (SOURCE)
 * @param {string} [opts.regionBehavior]  uuid поведения региона
 * @param {string} [opts.origin]          uuid источника для ActiveEffect#origin
 * @returns {Promise<{status: "created"|"refreshed"|"ignored"|"missing", effect?: ActiveEffect}>}
 */
export async function applyRecipe(actor, recipeId, { source = SOURCE.TARGET, regionBehavior = null, origin = null } = {}) {
  const recipe = Library.get(recipeId);
  if (!recipe || !actor) return { status: "missing" };
  const { data } = buildEffectData(recipe, { stage: 0, resolve: Library.resolve });
  const stacking = data.flags[MODULE_ID].rules.stacking;

  const existing = actorCopies(actor, recipeId);
  if (existing.length && stacking === STACKING.IGNORE) return { status: "ignored", effect: existing[0] };
  if (existing.length && stacking !== STACKING.STACK) {
    // Обновить срок: таймер с нуля, стадия и время наложения прежние
    const effect = existing[0];
    const update = { start: effectStart(), "duration.expired": false, disabled: false };
    if (regionBehavior) update[`flags.${MODULE_ID}.regionBehavior`] = regionBehavior;
    await effect.update(update, bypass());
    return { status: "refreshed", effect };
  }

  Object.assign(data.flags[MODULE_ID], {
    appliedAt: game.time.worldTime,
    source,
    regionBehavior
  });
  if (origin) data.origin = origin;
  const [effect] = await actor.createEmbeddedDocuments("ActiveEffect", [data], bypass());
  return { status: "created", effect };
}

/** Снять с персонажа все копии рецепта (или только наложенные регионом) */
export async function removeRecipe(actor, recipeId, { regionBehavior = null } = {}) {
  const ids = actor.effects
    .filter((e) => {
      const f = flagsOf(e);
      if (f?.recipeId !== recipeId) return false;
      return !regionBehavior || f.regionBehavior === regionBehavior;
    })
    .map((e) => e.id);
  if (ids.length) await actor.deleteEmbeddedDocuments("ActiveEffect", ids);
  return ids.length;
}

/**
 * Эффекты, которые уже удаляются. При выключении или удалении поведения
 * Foundry шлёт выход каждому токену и сразу «поведение выключено» — без
 * этого оба обработчика удаляли бы одни и те же эффекты.
 */
const DELETING = new Set();

/** Снять эффекты, которые регион накладывал «пока стоишь внутри» */
export async function removeRegionEffects(actor, regionBehavior) {
  const effects = actor.effects.filter((e) => {
    const f = flagsOf(e);
    return f?.regionBehavior === regionBehavior && f?.rules?.whileInRegion && !DELETING.has(e.uuid);
  });
  if (!effects.length) return 0;
  const uuids = effects.map((e) => e.uuid);
  uuids.forEach((u) => DELETING.add(u));
  try {
    await actor.deleteEmbeddedDocuments("ActiveEffect", effects.map((e) => e.id));
  } finally {
    uuids.forEach((u) => DELETING.delete(u));
  }
  return effects.length;
}

/* ------------------------------ Живое обновление -------------------------- */

/**
 * Привести все копии к текущим рецептам. Копия обновляется, только если
 * её хэш разошёлся с собранным заново, — поэтому вызов дешёвый и его можно
 * делать после каждого сохранения и при каждом запуске мира.
 * @returns {Promise<number>} сколько копий обновлено
 */
export async function syncAll() {
  if (!Library.loaded) return 0;
  /** @type {Map<Document, object[]>} родитель → обновления его эффектов */
  const byParent = new Map();
  /** @type {Map<Item, object>} благословения: обновить и сам предмет */
  const items = new Map();

  for (const { effect, item } of forgeEffects()) {
    const f = flagsOf(effect);
    const recipe = Library.get(f.recipeId);
    if (!recipe) continue; // рецепт удалён — копия остаётся какой была
    const { hash, update } = buildEffectUpdate(recipe, { stage: f.stage ?? 0, resolve: Library.resolve });
    if (hash === f.hash) continue;
    const parent = effect.parent;
    if (!byParent.has(parent)) byParent.set(parent, []);
    byParent.get(parent).push({ _id: effect.id, ...update });
    if (item && item.flags?.[MODULE_ID]?.kind === SOURCE.BLESSING) {
      items.set(item, { name: update.name, img: update.img, "system.description.value": update.description });
    }
  }

  let count = 0;
  for (const [parent, updates] of byParent) {
    try {
      await parent.updateEmbeddedDocuments("ActiveEffect", updates, bypass());
      count += updates.length;
    } catch (err) {
      console.error(`${MODULE_ID} | не удалось обновить эффекты у «${parent.name}»`, err);
    }
  }
  for (const [item, update] of items) {
    try {
      await item.update(update);
    } catch (err) {
      console.error(`${MODULE_ID} | не удалось обновить благословение «${item.name}»`, err);
    }
  }
  if (count) console.log(`${MODULE_ID} | живое обновление: ${count} копий`);
  if (game.user.isActiveGM) await game.settings.set(MODULE_ID, SYNC_SETTING, librarySignature());
  return count;
}

/** Мировая настройка: отпечаток библиотеки на момент последнего обновления копий */
export const SYNC_SETTING = "syncSignature";

/**
 * Отпечаток библиотеки, версии модуля и языка (сводки в описаниях
 * переведены). Пока он не менялся, копии в мире свежие.
 */
export function librarySignature() {
  const version = game.modules.get(MODULE_ID)?.version ?? "";
  return hashString(`${version}|${game.i18n.lang}|${JSON.stringify(Library.all())}`);
}

/**
 * При запуске мира: обойти персонажей, только если библиотека
 * поменялась с прошлого раза — в другом мире, импортом или обновлением
 * модуля. Иначе большой мир зря перебирал бы все сцены на старте.
 */
export async function syncIfChanged() {
  if (game.settings.get(MODULE_ID, SYNC_SETTING) === librarySignature()) return 0;
  return syncAll();
}

/* --------------------------------- Стадии --------------------------------- */

/** Перевести копию на стадию (вручную или по времени) */
export async function setStage(effect, stage, { announce = false } = {}) {
  const f = flagsOf(effect);
  const recipe = Library.get(f?.recipeId);
  if (!recipe) return false;
  const s = Math.min(Math.max(0, stage), stageCount(recipe) - 1);
  if (s === (f.stage ?? 0)) return false;
  const { update } = buildEffectUpdate(recipe, { stage: s, resolve: Library.resolve });
  // Стадию понизили: время наложения сдвигается так, будто эта стадия
  // наступила только что, — иначе следующий тик времени вернул бы прежнюю
  if (s < (f.stage ?? 0) && typeof f.appliedAt === "number") {
    const roundTime = CONFIG.time?.roundTime ?? 6;
    const reached = s > 0 ? (stageThresholdSeconds(recipe.stages[s - 1], roundTime) ?? 0) : 0;
    update[`flags.${MODULE_ID}.appliedAt`] = game.time.worldTime - reached;
  }
  await effect.update(update, bypass());
  if (effect.parent?.flags?.[MODULE_ID]?.kind === SOURCE.BLESSING) {
    await effect.parent.update({ name: update.name, "system.description.value": update.description });
  }
  if (announce) {
    const owner = effect.parent instanceof Actor ? effect.parent : effect.parent?.parent;
    ChatMessage.create({
      content: fmt("BEF.Chat.StageUp", {
        name: foundry.utils.escapeHTML(recipe.name),
        actor: foundry.utils.escapeHTML(owner?.name ?? "?"),
        stage: foundry.utils.escapeHTML(stageLabel(recipe, s))
      }),
      whisper: ChatMessage.getWhisperRecipients("GM").map((u) => u.id),
      speaker: { alias: loc("BEF.Title") }
    });
  }
  return true;
}

/**
 * Проверить стадии после хода игрового времени. Зовётся из updateWorldTime
 * на клиенте активного Мастера.
 */
export async function tickStages() {
  if (!Library.loaded) return;
  const now = game.time.worldTime;
  const roundTime = CONFIG.time?.roundTime ?? 6;
  for (const { effect } of forgeEffects()) {
    const f = flagsOf(effect);
    const recipe = Library.get(f.recipeId);
    if (!recipe?.stages?.length) continue;
    if (typeof f.appliedAt !== "number") continue;
    // На предмете в каталоге эффект ещё ни на кого не действует
    if (!(effect.parent instanceof Actor) && !(effect.parent?.parent instanceof Actor)) continue;
    const target = autoStage(recipe, now - f.appliedAt, f.stage ?? 0, roundTime);
    if (target > (f.stage ?? 0)) await setStage(effect, target, { announce: true });
  }
}

/* --------------------------------- Снятие --------------------------------- */

/** Ключи, по которым предмет узнаётся как «снимающее заклинание» */
export function dispelKeysOf(item) {
  const keys = new Set();
  const id = item?.system?.identifier;
  if (id) keys.add(String(id).toLowerCase());
  const name = String(item?.name ?? "").trim().toLowerCase();
  if (name) {
    keys.add(name);
    keys.add(name.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, ""));
  }
  return [...keys];
}

/**
 * Снять с персонажа эффекты, которые снимаются этим заклинанием.
 * @returns {Promise<string[]>} имена снятых эффектов (настоящие, для Мастера)
 */
export async function dispel(actor, keys) {
  const set = new Set(keys.map((k) => String(k).toLowerCase()));
  const hits = actor.effects.filter((e) => (flagsOf(e)?.rules?.dispelBy ?? []).some((k) => set.has(k)));
  if (!hits.length) return [];
  await actor.deleteEmbeddedDocuments("ActiveEffect", hits.map((e) => e.id));
  return hits.map((e) => flagsOf(e)?.trueName ?? e.name);
}

/* --------------------------- Повтор чужими руками ------------------------- */

/**
 * Эффекты Кузни создают и другие: midi-qol накладывает эффект заклинания,
 * Мастер перетаскивает эффект на лист. Хук preCreateActiveEffect проверяет
 * для них правило повторного наложения и ставит время наложения для стадий.
 * Возвращает false, если создание надо отменить.
 */
export function onPreCreateEffect(effect, _data, options, _userId) {
  const f = flagsOf(effect);
  if (!f?.recipeId) return;
  if (options?.[MODULE_ID]?.bypass) return;
  const actor = effect.parent;
  if (!(actor instanceof Actor)) return; // эффект предмета: благословение, заклинание

  effect.updateSource({
    [`flags.${MODULE_ID}.appliedAt`]: game.time.worldTime,
    [`flags.${MODULE_ID}.source`]: f.source ?? SOURCE.SPELL
  });

  const existing = actorCopies(actor, f.recipeId);
  const stacking = f.rules?.stacking ?? STACKING.REFRESH;
  if (!existing.length || stacking === STACKING.STACK) return;
  if (stacking === STACKING.REFRESH) {
    existing[0].update({ start: effectStart(), "duration.expired": false, disabled: false }, bypass());
  }
  return false;
}

/**
 * Дар лёг в лист персонажа (из каталога, с другого листа): стадии считаются
 * с этой минуты, а не с той, когда дар создавали.
 */
export function onPreCreateItem(item, _data, _options, _userId) {
  if (item.flags?.[MODULE_ID]?.kind !== SOURCE.BLESSING) return;
  if (!(item.parent instanceof Actor)) return;
  const effects = item._source.effects ?? [];
  if (!effects.some((e) => e.flags?.[MODULE_ID]?.recipeId)) return;
  const now = game.time.worldTime;
  item.updateSource({
    effects: effects.map((e) => {
      if (!e.flags?.[MODULE_ID]?.recipeId) return e;
      const copy = foundry.utils.deepClone(e);
      copy.flags[MODULE_ID].appliedAt = now;
      return copy;
    })
  });
}
