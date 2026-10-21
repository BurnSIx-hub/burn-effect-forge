/**
 * 🔥 Кузня эффектов — сборка рецепта в данные ActiveEffect.
 *
 * Рецепт = основа (blocks) + стадии (stages). Стадии накапливаются:
 * на стадии 3 действуют блоки основы, стадии 2 и стадии 3. Вложенный
 * рецепт («Слабость» внутри «Гера-даты») раскрывается в свои блоки
 * основы; его правила (срок, наложение, скрытность) не действуют —
 * правила задаёт тот рецепт, который накладывают.
 *
 * Результат несёт хэш собранного. По нему живое обновление понимает,
 * отстала ли копия эффекта на персонаже от рецепта, — в том числе когда
 * поменялся вложенный рецепт или заводской после обновления модуля.
 *
 * Без обращений к Foundry на верхнем уровне — проверяется под node.
 */

import { MODULE_ID, SHOW_ICON, STACKING } from "./constants.js";
import { NESTED_BLOCK, getBlock, isRuleBlock, withDefaults } from "./blocks.js";

const DEFAULT_IMG = "icons/svg/aura.svg";

const loc = (key) => globalThis.game?.i18n?.localize?.(key) ?? key;
const fmt = (key, data) => globalThis.game?.i18n?.format?.(key, data) ?? key;

/* ------------------------------ Нормализация ------------------------------ */

export function randomId() {
  const fn = globalThis.foundry?.utils?.randomID;
  if (fn) return fn();
  return Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 10);
}

function normalizeBlock(b) {
  return { uid: b?.uid || randomId(), type: String(b?.type ?? ""), params: { ...(b?.params ?? {}) } };
}

function normalizeStage(s) {
  return {
    uid: s?.uid || randomId(),
    name: String(s?.name ?? ""),
    after: {
      value: Math.max(0, Number(s?.after?.value) || 0),
      units: s?.after?.units || "manual"
    },
    blocks: (s?.blocks ?? []).map(normalizeBlock)
  };
}

/** Рецепт в полном виде: недостающие поля заполнены */
export function normalizeRecipe(r = {}) {
  return {
    id: r.id || randomId(),
    name: String(r.name ?? "").trim() || loc("BEF.Recipe.Unnamed"),
    img: r.img || DEFAULT_IMG,
    folder: r.folder ?? null,
    description: String(r.description ?? ""),
    blocks: (r.blocks ?? []).map(normalizeBlock),
    stages: (r.stages ?? []).map(normalizeStage),
    updated: Number(r.updated) || 0
  };
}

/* --------------------------------- Стадии --------------------------------- */

export function stageCount(recipe) {
  return 1 + (recipe?.stages?.length ?? 0);
}

export function clampStage(recipe, stage) {
  return Math.min(Math.max(0, Number(stage) || 0), stageCount(recipe) - 1);
}

/** Блоки, действующие на стадии stage (0 — основа), с накоплением */
export function blocksForStage(recipe, stage = 0) {
  const s = clampStage(recipe, stage);
  const out = [...(recipe.blocks ?? [])];
  for (let i = 0; i < s; i++) out.push(...(recipe.stages[i]?.blocks ?? []));
  return out;
}

/** Подпись стадии: своё название или номер */
export function stageLabel(recipe, stage) {
  if (!stage) return loc("BEF.Stage.Base");
  const st = recipe.stages?.[stage - 1];
  return st?.name?.trim() || fmt("BEF.Stage.Numbered", { n: stage + 1 });
}

const SECONDS = { rounds: null, minutes: 60, hours: 3600, days: 86400 };

/** Порог стадии в секундах игрового времени; null — стадию включает Мастер */
export function stageThresholdSeconds(stageDef, roundTime = 6) {
  const units = stageDef?.after?.units;
  const value = Number(stageDef?.after?.value) || 0;
  if (!units || units === "manual") return null;
  if (units === "rounds") return value * roundTime;
  return value * (SECONDS[units] ?? 0);
}

/**
 * До какой стадии эффект дорос сам за elapsed секунд.
 * Идёт по порядку и останавливается на первой стадии «вручную» или
 * на первой, чей порог не наступил. Назад не откатывает.
 */
export function autoStage(recipe, elapsed, current = 0, roundTime = 6) {
  let stage = clampStage(recipe, current);
  for (let i = stage; i < (recipe.stages?.length ?? 0); i++) {
    const t = stageThresholdSeconds(recipe.stages[i], roundTime);
    if (t === null || elapsed < t) break;
    stage = i + 1;
  }
  return stage;
}

/* --------------------------------- Сборка --------------------------------- */

/**
 * Собрать рецепт на заданной стадии.
 * @param {object} recipe          нормализованный рецепт
 * @param {object} opts
 * @param {number} opts.stage      стадия, 0 — основа
 * @param {(id:string)=>object} opts.resolve  поиск рецепта по id (для вложенных)
 * @returns {{changes, statuses, specialDuration, rules, summary, warnings}}
 */
export function compileRecipe(recipe, { stage = 0, resolve = () => null } = {}) {
  const out = {
    changes: [],
    statuses: new Set(),
    specialDuration: new Set(),
    rules: { stacking: STACKING.REFRESH, duration: null, hidden: null, whileInRegion: false, dispelBy: new Set() },
    summary: [],
    warnings: []
  };
  const ctx = { label: recipe.name };
  walk(recipe, clampStage(recipe, stage), out, resolve, new Set([recipe.id]), true, ctx);
  return {
    ...out,
    statuses: [...out.statuses],
    specialDuration: [...out.specialDuration],
    rules: { ...out.rules, dispelBy: [...out.rules.dispelBy] }
  };
}

function walk(recipe, stage, out, resolve, visited, isRoot, ctx) {
  for (const block of blocksForStage(recipe, stage)) {
    if (block.type === NESTED_BLOCK) {
      const id = block.params?.recipeId;
      const nested = id ? resolve(id) : null;
      if (!nested) {
        out.warnings.push(fmt("BEF.Warn.MissingRecipe", { id: id ?? "?" }));
        continue;
      }
      if (visited.has(nested.id)) {
        out.warnings.push(fmt("BEF.Warn.Cycle", { name: nested.name }));
        continue;
      }
      visited.add(nested.id);
      walk(nested, 0, out, resolve, visited, false, ctx);
      visited.delete(nested.id);
      continue;
    }

    const def = getBlock(block.type);
    if (!def) {
      out.warnings.push(fmt("BEF.Warn.UnknownBlock", { type: block.type }));
      continue;
    }
    // Правила вложенного рецепта не действуют: их задаёт внешний рецепт
    if (!isRoot && isRuleBlock(block.type)) continue;

    const params = withDefaults(def, block.params);
    let part;
    try {
      part = def.compile(params, ctx) ?? {};
    } catch (err) {
      out.warnings.push(fmt("BEF.Warn.BlockFailed", { type: block.type, error: err?.message ?? err }));
      continue;
    }
    mergePart(out, part);
    if (!def.quiet) {
      try {
        out.summary.push(def.summary?.(params, ctx) ?? "");
      } catch {
        /* сводка — украшение, без неё эффект работает */
      }
    }
  }
}

function mergePart(out, part) {
  for (const c of part.changes ?? []) out.changes.push({ ...c });
  for (const s of part.statuses ?? []) out.statuses.add(s);
  for (const s of part.specialDuration ?? []) out.specialDuration.add(s);
  const r = part.rules ?? {};
  if (r.duration) out.rules.duration = { ...r.duration };
  if (r.stacking) out.rules.stacking = r.stacking;
  if (r.hidden) out.rules.hidden = { ...r.hidden };
  if (r.whileInRegion) out.rules.whileInRegion = true;
  for (const k of r.dispelBy ?? []) out.rules.dispelBy.add(String(k).toLowerCase());
}

/* ------------------------------ Данные эффекта ---------------------------- */

function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Обычный текст из поля описания → абзацы HTML */
export function textToHtml(text) {
  const t = String(text ?? "").trim();
  if (!t) return "";
  return t.split(/\n{2,}/).map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br>")}</p>`).join("");
}

function summaryHtml(lines) {
  const items = lines.filter(Boolean).map((l) => `<li>${escapeHtml(l)}</li>`).join("");
  return items ? `<ul class="bef-summary">${items}</ul>` : "";
}

/** FNV-1a, 32 бита — короткий отпечаток собранного эффекта */
export function hashString(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/**
 * Данные ActiveEffect для рецепта на стадии stage.
 * Поля start/duration.expired не трогаются: таймер копии живёт своей жизнью.
 * @returns {{data: object, compiled: object, hash: string}}
 */
export function buildEffectData(recipe, { stage = 0, resolve } = {}) {
  const s = clampStage(recipe, stage);
  const compiled = compileRecipe(recipe, { stage: s, resolve });
  const hidden = compiled.rules.hidden;

  const trueName = s > 0 ? `${recipe.name}: ${stageLabel(recipe, s)}` : recipe.name;
  const trueDescription = textToHtml(recipe.description) + summaryHtml(compiled.summary);
  const name = hidden?.name || trueName;
  const description = hidden ? textToHtml(hidden.description) : trueDescription;
  const showIcon = hidden?.hideIcon ? SHOW_ICON.NEVER : SHOW_ICON.ALWAYS;
  const duration = compiled.rules.duration
    ? { value: compiled.rules.duration.value, units: compiled.rules.duration.units }
    : { value: null, units: "seconds" };

  const rules = {
    stacking: compiled.rules.stacking,
    whileInRegion: compiled.rules.whileInRegion,
    dispelBy: compiled.rules.dispelBy,
    hidden: !!hidden
  };

  const hash = hashString(JSON.stringify({
    name, img: recipe.img, description, changes: compiled.changes, statuses: compiled.statuses,
    duration, showIcon, specialDuration: compiled.specialDuration, rules, trueName, trueDescription
  }));

  const data = {
    name,
    img: recipe.img || DEFAULT_IMG,
    type: "base",
    description,
    disabled: false,
    showIcon,
    duration,
    statuses: compiled.statuses,
    system: { changes: compiled.changes },
    flags: {
      dae: { specialDuration: compiled.specialDuration },
      [MODULE_ID]: {
        recipeId: recipe.id,
        stage: s,
        hash,
        rules,
        trueName,
        trueDescription
      }
    }
  };
  return { data, compiled, hash };
}

/**
 * Поля для обновления уже наложенной копии (живое обновление).
 * Без start, origin и флагов о том, откуда и когда эффект пришёл.
 */
export function buildEffectUpdate(recipe, { stage = 0, resolve } = {}) {
  const { data, hash } = buildEffectData(recipe, { stage, resolve });
  const f = data.flags[MODULE_ID];
  return {
    hash,
    update: {
      name: data.name,
      img: data.img,
      description: data.description,
      showIcon: data.showIcon,
      "duration.value": data.duration.value,
      "duration.units": data.duration.units,
      statuses: data.statuses,
      "system.changes": data.system.changes,
      "flags.dae.specialDuration": data.flags.dae.specialDuration,
      [`flags.${MODULE_ID}.recipeId`]: f.recipeId,
      [`flags.${MODULE_ID}.stage`]: f.stage,
      [`flags.${MODULE_ID}.hash`]: f.hash,
      [`flags.${MODULE_ID}.rules`]: f.rules,
      [`flags.${MODULE_ID}.trueName`]: f.trueName,
      [`flags.${MODULE_ID}.trueDescription`]: f.trueDescription
    }
  };
}
