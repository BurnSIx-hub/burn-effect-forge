/**
 * 🔥 Кузня эффектов — каталог блоков-«кирпичиков».
 *
 * Блок — одно действие эффекта с настройками: «+X к КД», «помеха на навык»,
 * «урон каждый ход». Рецепт собирается из блоков перетаскиванием, а
 * compile() каждого блока превращает его настройки в куски ActiveEffect:
 * изменения (system.changes), состояния (statuses), особые сроки DAE и
 * правила самой Кузни (срок, наложение, скрытность, снятие).
 *
 * Здесь нет обращений к Foundry на верхнем уровне: CONFIG и game читаются
 * только внутри функций, поэтому файл грузится и в самопроверке под node.
 *
 * Ключи dnd5e сверены с системой 5.3.3, флаги midi-qol — с 14.0.12.
 */

/* ------------------------------ Помощники -------------------------------- */

const i18n = () => globalThis.game?.i18n;
const loc = (key) => i18n()?.localize?.(key) ?? key;
const fmt = (key, data) => i18n()?.format?.(key, data) ?? key;
const dnd = () => globalThis.CONFIG?.DND5E ?? {};

/** Подпись из записи CONFIG: строка, {label} или {name} */
function labelOf(entry) {
  if (typeof entry === "string") return loc(entry);
  return loc(entry?.label ?? entry?.name ?? "");
}

function mapLabels(record = {}) {
  return Object.fromEntries(Object.entries(record).map(([k, v]) => [k, labelOf(v)]));
}

/** Число со знаком: 2 → "+2", -1 → "-1" */
export function signed(n) {
  const v = Number(n) || 0;
  return v >= 0 ? `+${v}` : `${v}`;
}

/** Формула со знаком: "1d4" → "+1d4", "-2" → "-2" */
export function signedFormula(f) {
  const s = String(f ?? "").trim();
  if (!s) return "+0";
  return /^[+-]/.test(s) ? s : `+${s}`;
}

/** Метка для OverTime midi-qol: запятые, # и = ломают разбор строки */
function overTimeLabel(text) {
  return String(text ?? "").replace(/[,#=]/g, " ").replace(/\s+/g, " ").trim() || "Forge";
}

const ALL = "all";
const withAll = (choices) => ({ [ALL]: loc("BEF.Choice.All"), ...choices });

/* ---------------------------- Наборы вариантов ---------------------------- */

/** Варианты для выпадающих списков; вычисляются при показе, после init */
export const CHOICES = {
  abilities: () => mapLabels(dnd().abilities),
  abilitiesAll: () => withAll(mapLabels(dnd().abilities)),
  abilitiesNone: () => ({ "": loc("BEF.Choice.None"), ...mapLabels(dnd().abilities) }),
  skillsAll: () => withAll(mapLabels(dnd().skills)),
  damageTypes: () => mapLabels(dnd().damageTypes),
  healingTypes: () => mapLabels(dnd().healingTypes),
  conditionTypes: () => mapLabels(dnd().conditionTypes),
  statuses: () => {
    const list = globalThis.CONFIG?.statusEffects ?? [];
    const out = {};
    for (const s of list) {
      if (!s?.id) continue;
      out[s.id] = loc(s.name ?? s.label ?? s.id);
    }
    return out;
  },
  attackTypes: () => ({
    [ALL]: loc("BEF.Choice.AllAttacks"),
    mwak: loc("BEF.Choice.Attack.mwak"),
    rwak: loc("BEF.Choice.Attack.rwak"),
    msak: loc("BEF.Choice.Attack.msak"),
    rsak: loc("BEF.Choice.Attack.rsak")
  }),
  rollMode: () => ({ adv: loc("BEF.Choice.Advantage"), dis: loc("BEF.Choice.Disadvantage") }),
  turn: () => ({ start: loc("BEF.Choice.TurnStart"), end: loc("BEF.Choice.TurnEnd") }),
  durationUnits: () => ({
    rounds: loc("BEF.Choice.Units.rounds"),
    turns: loc("BEF.Choice.Units.turns"),
    minutes: loc("BEF.Choice.Units.minutes"),
    hours: loc("BEF.Choice.Units.hours"),
    days: loc("BEF.Choice.Units.days")
  }),
  rest: () => ({ long: loc("BEF.Choice.Rest.long"), short: loc("BEF.Choice.Rest.short") }),
  endEvents: () => ({
    isDamaged: loc("BEF.Choice.Event.isDamaged"),
    isAttacked: loc("BEF.Choice.Event.isAttacked"),
    "1Attack": loc("BEF.Choice.Event.1Attack"),
    "1Action": loc("BEF.Choice.Event.1Action"),
    isSave: loc("BEF.Choice.Event.isSave"),
    newDay: loc("BEF.Choice.Event.newDay")
  }),
  dispelSpells: () => ({
    "remove-curse": loc("BEF.Choice.Spell.remove-curse"),
    "greater-restoration": loc("BEF.Choice.Spell.greater-restoration"),
    "lesser-restoration": loc("BEF.Choice.Spell.lesser-restoration"),
    "dispel-magic": loc("BEF.Choice.Spell.dispel-magic"),
    heal: loc("BEF.Choice.Spell.heal"),
    wish: loc("BEF.Choice.Spell.wish"),
    custom: loc("BEF.Choice.Spell.custom")
  }),
  stacking: () => ({
    refresh: loc("BEF.Choice.Stacking.refresh"),
    stack: loc("BEF.Choice.Stacking.stack"),
    ignore: loc("BEF.Choice.Stacking.ignore")
  })
};

/** Подпись выбранного варианта для сводки */
function choiceLabel(choices, value) {
  const set = typeof choices === "function" ? choices() : choices;
  return set?.[value] ?? value ?? "";
}

/** Ключи всех характеристик/навыков, когда выбрано «все» */
const abilityKeys = (ability) => (ability === ALL ? Object.keys(dnd().abilities ?? {}) : [ability]);
const attackKeys = (t) => (t === ALL ? ["mwak", "rwak", "msak", "rsak"] : [t]);

const change = (key, type, value) => ({ key, type, value });
const modeValue = (mode) => (mode === "dis" ? -1 : 1);

/* ------------------------------- Категории -------------------------------- */

/**
 * Категории палитры. rule: блоки этой категории задают правила рецепта
 * целиком, а не его действие, — поэтому живут только в основе рецепта
 * и не действуют, когда рецепт вложен в другой.
 */
export const CATEGORIES = [
  { id: "defense", icon: "fa-solid fa-shield-halved" },
  { id: "offense", icon: "fa-solid fa-hand-fist" },
  { id: "rolls", icon: "fa-solid fa-dice-d20" },
  { id: "body", icon: "fa-solid fa-person-running" },
  { id: "conditions", icon: "fa-solid fa-face-dizzy" },
  { id: "overTime", icon: "fa-solid fa-hourglass-half" },
  { id: "removal", icon: "fa-solid fa-door-open", rule: true },
  { id: "stacking", icon: "fa-solid fa-layer-group", rule: true },
  { id: "visibility", icon: "fa-solid fa-eye-slash", rule: true }
];

/* --------------------------------- Блоки ---------------------------------- */

/**
 * Описание блока:
 *  id        — постоянный ключ, хранится в рецептах; менять нельзя
 *  category  — id из CATEGORIES
 *  icon      — класс Font Awesome
 *  params    — настройки: {key, type: number|formula|select|text|textarea|bool, default, choices}
 *  requires  — модули, без которых блок ничего не сделает (в палитре гаснет)
 *  single    — не больше одного такого блока в рецепте
 *  compile   — (params, ctx) → {changes, statuses, specialDuration, rules}
 *  summary   — (params) → строка для описания эффекта
 * Подписи и подсказки — в lang: BEF.Block.<id>.Label / .Hint.
 */
export const BLOCKS = {};

function define(def) {
  BLOCKS[def.id] = def;
}

/* ---- Защита ---- */

define({
  id: "ac", category: "defense", icon: "fa-solid fa-shield",
  params: [{ key: "value", type: "number", default: 1 }],
  compile: (p) => ({ changes: [change("system.attributes.ac.bonus", "add", signed(p.value))] }),
  summary: (p) => fmt("BEF.Sum.ac", { value: signed(p.value) })
});

define({
  id: "resist", category: "defense", icon: "fa-solid fa-shield-heart",
  params: [{ key: "damage", type: "select", choices: CHOICES.damageTypes, default: "fire" }],
  compile: (p) => ({ changes: [change("system.traits.dr.value", "add", p.damage)] }),
  summary: (p) => fmt("BEF.Sum.resist", { type: choiceLabel(CHOICES.damageTypes, p.damage) })
});

define({
  id: "immune", category: "defense", icon: "fa-solid fa-shield-virus",
  params: [{ key: "damage", type: "select", choices: CHOICES.damageTypes, default: "poison" }],
  compile: (p) => ({ changes: [change("system.traits.di.value", "add", p.damage)] }),
  summary: (p) => fmt("BEF.Sum.immune", { type: choiceLabel(CHOICES.damageTypes, p.damage) })
});

define({
  id: "vulnerable", category: "defense", icon: "fa-solid fa-heart-crack",
  params: [{ key: "damage", type: "select", choices: CHOICES.damageTypes, default: "radiant" }],
  compile: (p) => ({ changes: [change("system.traits.dv.value", "add", p.damage)] }),
  summary: (p) => fmt("BEF.Sum.vulnerable", { type: choiceLabel(CHOICES.damageTypes, p.damage) })
});

define({
  id: "conditionImmune", category: "defense", icon: "fa-solid fa-user-shield",
  params: [{ key: "condition", type: "select", choices: CHOICES.conditionTypes, default: "frightened" }],
  compile: (p) => ({ changes: [change("system.traits.ci.value", "add", p.condition)] }),
  summary: (p) => fmt("BEF.Sum.conditionImmune", { condition: choiceLabel(CHOICES.conditionTypes, p.condition) })
});

define({
  id: "maxHp", category: "defense", icon: "fa-solid fa-heart-pulse",
  params: [{ key: "value", type: "number", default: 5 }],
  // Не hp.bonuses.overall: его dnd5e учитывает, только когда максимум считается
  // от классов, а у НПС и при ручном максимуме молча пропускает
  compile: (p) => ({ changes: [change("system.attributes.hp.tempmax", "add", Number(p.value) || 0)] }),
  summary: (p) => fmt("BEF.Sum.maxHp", { value: signed(p.value) })
});

/* ---- Атака и урон ---- */

define({
  id: "attackBonus", category: "offense", icon: "fa-solid fa-crosshairs",
  params: [
    { key: "attack", type: "select", choices: CHOICES.attackTypes, default: ALL },
    { key: "value", type: "formula", default: "+1" }
  ],
  compile: (p) => ({
    changes: attackKeys(p.attack).map((t) => change(`system.bonuses.${t}.attack`, "add", signedFormula(p.value)))
  }),
  summary: (p) => fmt("BEF.Sum.attackBonus", {
    value: signedFormula(p.value), attack: choiceLabel(CHOICES.attackTypes, p.attack)
  })
});

define({
  id: "damageBonus", category: "offense", icon: "fa-solid fa-burst",
  params: [
    { key: "attack", type: "select", choices: CHOICES.attackTypes, default: ALL },
    { key: "value", type: "formula", default: "+2" }
  ],
  compile: (p) => ({
    changes: attackKeys(p.attack).map((t) => change(`system.bonuses.${t}.damage`, "add", signedFormula(p.value)))
  }),
  summary: (p) => fmt("BEF.Sum.damageBonus", {
    value: signedFormula(p.value), attack: choiceLabel(CHOICES.attackTypes, p.attack)
  })
});

define({
  id: "attackMode", category: "offense", icon: "fa-solid fa-scale-unbalanced",
  requires: ["midi-qol"],
  params: [{ key: "mode", type: "select", choices: CHOICES.rollMode, default: "dis" }],
  compile: (p) => ({
    changes: [change(`flags.midi-qol.${p.mode === "adv" ? "advantage" : "disadvantage"}.attack.all`, "custom", "1")]
  }),
  summary: (p) => fmt("BEF.Sum.attackMode", { mode: choiceLabel(CHOICES.rollMode, p.mode) })
});

define({
  id: "attackedMode", category: "offense", icon: "fa-solid fa-bullseye",
  requires: ["midi-qol"],
  params: [{ key: "mode", type: "select", choices: CHOICES.rollMode, default: "adv" }],
  compile: (p) => ({
    changes: [change(`flags.midi-qol.grants.${p.mode === "adv" ? "advantage" : "disadvantage"}.attack.all`, "custom", "1")]
  }),
  summary: (p) => fmt("BEF.Sum.attackedMode", { mode: choiceLabel(CHOICES.rollMode, p.mode) })
});

define({
  id: "spellDc", category: "offense", icon: "fa-solid fa-wand-sparkles",
  params: [{ key: "value", type: "number", default: 1 }],
  compile: (p) => ({ changes: [change("system.bonuses.spell.dc", "add", signed(p.value))] }),
  summary: (p) => fmt("BEF.Sum.spellDc", { value: signed(p.value) })
});

/* ---- Броски ---- */

define({
  id: "saveBonus", category: "rolls", icon: "fa-solid fa-shield-halved",
  params: [
    { key: "ability", type: "select", choices: CHOICES.abilitiesAll, default: ALL },
    { key: "value", type: "formula", default: "+1" }
  ],
  compile: (p) => ({
    changes: [p.ability === ALL
      ? change("system.bonuses.abilities.save", "add", signedFormula(p.value))
      : change(`system.abilities.${p.ability}.bonuses.save`, "add", signedFormula(p.value))]
  }),
  summary: (p) => fmt("BEF.Sum.saveBonus", {
    value: signedFormula(p.value), ability: choiceLabel(CHOICES.abilitiesAll, p.ability)
  })
});

define({
  id: "checkBonus", category: "rolls", icon: "fa-solid fa-dumbbell",
  params: [
    { key: "ability", type: "select", choices: CHOICES.abilitiesAll, default: ALL },
    { key: "value", type: "formula", default: "+1" }
  ],
  compile: (p) => ({
    changes: [p.ability === ALL
      ? change("system.bonuses.abilities.check", "add", signedFormula(p.value))
      : change(`system.abilities.${p.ability}.bonuses.check`, "add", signedFormula(p.value))]
  }),
  summary: (p) => fmt("BEF.Sum.checkBonus", {
    value: signedFormula(p.value), ability: choiceLabel(CHOICES.abilitiesAll, p.ability)
  })
});

define({
  id: "skillBonus", category: "rolls", icon: "fa-solid fa-user-ninja",
  params: [
    { key: "skill", type: "select", choices: CHOICES.skillsAll, default: ALL },
    { key: "value", type: "formula", default: "+1" }
  ],
  compile: (p) => ({
    changes: [p.skill === ALL
      ? change("system.bonuses.abilities.skill", "add", signedFormula(p.value))
      : change(`system.skills.${p.skill}.bonuses.check`, "add", signedFormula(p.value))]
  }),
  summary: (p) => fmt("BEF.Sum.skillBonus", {
    value: signedFormula(p.value), skill: choiceLabel(CHOICES.skillsAll, p.skill)
  })
});

define({
  id: "saveMode", category: "rolls", icon: "fa-solid fa-scale-balanced",
  params: [
    { key: "ability", type: "select", choices: CHOICES.abilitiesAll, default: ALL },
    { key: "mode", type: "select", choices: CHOICES.rollMode, default: "dis" }
  ],
  compile: (p) => ({
    changes: abilityKeys(p.ability).map((a) => change(`system.abilities.${a}.save.roll.mode`, "add", modeValue(p.mode)))
  }),
  summary: (p) => fmt("BEF.Sum.saveMode", {
    mode: choiceLabel(CHOICES.rollMode, p.mode), ability: choiceLabel(CHOICES.abilitiesAll, p.ability)
  })
});

define({
  id: "checkMode", category: "rolls", icon: "fa-solid fa-scale-balanced",
  params: [
    { key: "ability", type: "select", choices: CHOICES.abilitiesAll, default: ALL },
    { key: "mode", type: "select", choices: CHOICES.rollMode, default: "dis" }
  ],
  compile: (p) => ({
    changes: abilityKeys(p.ability).map((a) => change(`system.abilities.${a}.check.roll.mode`, "add", modeValue(p.mode)))
  }),
  summary: (p) => fmt("BEF.Sum.checkMode", {
    mode: choiceLabel(CHOICES.rollMode, p.mode), ability: choiceLabel(CHOICES.abilitiesAll, p.ability)
  })
});

define({
  id: "skillMode", category: "rolls", icon: "fa-solid fa-scale-balanced",
  params: [
    { key: "skill", type: "select", choices: CHOICES.skillsAll, default: "prc" },
    { key: "mode", type: "select", choices: CHOICES.rollMode, default: "dis" }
  ],
  compile: (p) => {
    const skills = p.skill === ALL ? Object.keys(dnd().skills ?? {}) : [p.skill];
    return { changes: skills.map((s) => change(`system.skills.${s}.roll.mode`, "add", modeValue(p.mode))) };
  },
  summary: (p) => fmt("BEF.Sum.skillMode", {
    mode: choiceLabel(CHOICES.rollMode, p.mode), skill: choiceLabel(CHOICES.skillsAll, p.skill)
  })
});

define({
  id: "initiative", category: "rolls", icon: "fa-solid fa-bolt",
  params: [{ key: "value", type: "number", default: 2 }],
  compile: (p) => ({ changes: [change("system.attributes.init.bonus", "add", signed(p.value))] }),
  summary: (p) => fmt("BEF.Sum.initiative", { value: signed(p.value) })
});

define({
  id: "initMode", category: "rolls", icon: "fa-solid fa-bolt-lightning",
  params: [{ key: "mode", type: "select", choices: CHOICES.rollMode, default: "adv" }],
  compile: (p) => ({ changes: [change("system.attributes.init.roll.mode", "add", modeValue(p.mode))] }),
  summary: (p) => fmt("BEF.Sum.initMode", { mode: choiceLabel(CHOICES.rollMode, p.mode) })
});

define({
  id: "concentration", category: "rolls", icon: "fa-solid fa-brain",
  params: [{ key: "value", type: "formula", default: "+2" }],
  compile: (p) => ({ changes: [change("system.attributes.concentration.bonuses.save", "add", signedFormula(p.value))] }),
  summary: (p) => fmt("BEF.Sum.concentration", { value: signedFormula(p.value) })
});

/* ---- Тело ---- */

define({
  id: "ability", category: "body", icon: "fa-solid fa-dna",
  params: [
    { key: "ability", type: "select", choices: CHOICES.abilities, default: "str" },
    { key: "value", type: "number", default: 2 }
  ],
  compile: (p) => ({ changes: [change(`system.abilities.${p.ability}.value`, "add", Number(p.value) || 0)] }),
  summary: (p) => fmt("BEF.Sum.ability", { value: signed(p.value), ability: choiceLabel(CHOICES.abilities, p.ability) })
});

define({
  id: "speed", category: "body", icon: "fa-solid fa-person-running",
  params: [{ key: "value", type: "number", default: -10 }],
  compile: (p) => ({ changes: [change("system.attributes.movement.bonus", "add", signed(p.value))] }),
  summary: (p) => fmt("BEF.Sum.speed", { value: signed(p.value) })
});

define({
  id: "darkvision", category: "body", icon: "fa-solid fa-eye",
  params: [{ key: "value", type: "number", default: 60 }],
  compile: (p) => ({ changes: [change("system.attributes.senses.ranges.darkvision", "upgrade", Number(p.value) || 0)] }),
  summary: (p) => fmt("BEF.Sum.darkvision", { value: Number(p.value) || 0 })
});

// Истощения среди блоков нет: dnd5e 5.3 выводит его уровень из своего
// особого эффекта-состояния и затирает прибавки других эффектов
// (CharacterData.prepareExhaustionLevel).

/* ---- Состояния ---- */

define({
  id: "status", category: "conditions", icon: "fa-solid fa-face-dizzy",
  params: [{ key: "status", type: "select", choices: CHOICES.statuses, default: "poisoned" }],
  compile: (p) => ({ statuses: [p.status] }),
  summary: (p) => fmt("BEF.Sum.status", { status: choiceLabel(CHOICES.statuses, p.status) })
});

/* ---- Каждый ход (midi-qol OverTime) ---- */

define({
  id: "dot", category: "overTime", icon: "fa-solid fa-fire-flame-curved",
  requires: ["midi-qol"],
  params: [
    { key: "formula", type: "formula", default: "1d6" },
    { key: "damage", type: "select", choices: CHOICES.damageTypes, default: "necrotic" },
    { key: "turn", type: "select", choices: CHOICES.turn, default: "start" }
  ],
  compile: (p, ctx) => ({
    changes: [change("flags.midi-qol.OverTime", "custom",
      `turn=${p.turn},label=${overTimeLabel(ctx.label)},damageRoll=${p.formula},damageType=${p.damage}`)]
  }),
  summary: (p) => fmt("BEF.Sum.dot", {
    formula: p.formula, type: choiceLabel(CHOICES.damageTypes, p.damage), turn: choiceLabel(CHOICES.turn, p.turn)
  })
});

define({
  id: "hot", category: "overTime", icon: "fa-solid fa-hand-holding-heart",
  requires: ["midi-qol"],
  params: [
    { key: "formula", type: "formula", default: "1d4" },
    { key: "turn", type: "select", choices: CHOICES.turn, default: "start" }
  ],
  compile: (p, ctx) => ({
    changes: [change("flags.midi-qol.OverTime", "custom",
      `turn=${p.turn},label=${overTimeLabel(ctx.label)},damageRoll=${p.formula},damageType=healing`)]
  }),
  summary: (p) => fmt("BEF.Sum.hot", { formula: p.formula, turn: choiceLabel(CHOICES.turn, p.turn) })
});

/* ---- Снятие (правила) ---- */

define({
  id: "duration", category: "removal", icon: "fa-solid fa-stopwatch", single: true,
  params: [
    { key: "value", type: "number", default: 10 },
    { key: "units", type: "select", choices: CHOICES.durationUnits, default: "rounds" }
  ],
  compile: (p) => ({ rules: { duration: { value: Math.max(1, Number(p.value) || 1), units: p.units } } }),
  summary: (p) => fmt("BEF.Sum.duration", {
    value: Math.max(1, Number(p.value) || 1), units: choiceLabel(CHOICES.durationUnits, p.units)
  })
});

define({
  id: "saveEnds", category: "removal", icon: "fa-solid fa-person-praying",
  requires: ["midi-qol"],
  params: [
    { key: "ability", type: "select", choices: CHOICES.abilities, default: "wis" },
    { key: "dc", type: "number", default: 13 },
    { key: "turn", type: "select", choices: CHOICES.turn, default: "end" }
  ],
  compile: (p, ctx) => ({
    changes: [change("flags.midi-qol.OverTime", "custom",
      `turn=${p.turn},label=${overTimeLabel(ctx.label)},saveAbility=${p.ability},saveDC=${Number(p.dc) || 10}`)]
  }),
  summary: (p) => fmt("BEF.Sum.saveEnds", {
    ability: choiceLabel(CHOICES.abilities, p.ability), dc: Number(p.dc) || 10, turn: choiceLabel(CHOICES.turn, p.turn)
  })
});

define({
  id: "restEnds", category: "removal", icon: "fa-solid fa-campground",
  requires: ["dae"],
  params: [{ key: "rest", type: "select", choices: CHOICES.rest, default: "long" }],
  compile: (p) => ({ specialDuration: [p.rest === "short" ? "shortRest" : "longRest"] }),
  summary: (p) => fmt("BEF.Sum.restEnds", { rest: choiceLabel(CHOICES.rest, p.rest) })
});

define({
  id: "eventEnds", category: "removal", icon: "fa-solid fa-bell",
  requires: ["dae"],
  params: [{ key: "event", type: "select", choices: CHOICES.endEvents, default: "isDamaged" }],
  compile: (p) => ({ specialDuration: [p.event] }),
  summary: (p) => fmt("BEF.Sum.eventEnds", { event: choiceLabel(CHOICES.endEvents, p.event) })
});

define({
  id: "whileInRegion", category: "removal", icon: "fa-solid fa-draw-polygon", single: true,
  params: [],
  compile: () => ({ rules: { whileInRegion: true } }),
  summary: () => loc("BEF.Sum.whileInRegion")
});

define({
  id: "dispelBy", category: "removal", icon: "fa-solid fa-hand-sparkles",
  params: [
    { key: "spell", type: "select", choices: CHOICES.dispelSpells, default: "remove-curse" },
    { key: "custom", type: "text", default: "", showIf: { spell: "custom" } }
  ],
  compile: (p) => {
    const keys = p.spell === "custom"
      ? String(p.custom ?? "").split(",").map((s) => s.trim()).filter(Boolean)
      : [p.spell];
    return { rules: { dispelBy: keys } };
  },
  summary: (p) => fmt("BEF.Sum.dispelBy", {
    spell: p.spell === "custom" ? (p.custom || "—") : choiceLabel(CHOICES.dispelSpells, p.spell)
  })
});

/* ---- Наложение (правило) ---- */

define({
  id: "stacking", category: "stacking", icon: "fa-solid fa-layer-group", single: true,
  params: [{ key: "mode", type: "select", choices: CHOICES.stacking, default: "refresh" }],
  compile: (p) => ({ rules: { stacking: p.mode } }),
  summary: (p) => fmt("BEF.Sum.stacking", { mode: choiceLabel(CHOICES.stacking, p.mode) }),
  quiet: true
});

/* ---- Скрытность (правило) ---- */

define({
  id: "hidden", category: "visibility", icon: "fa-solid fa-eye-slash", single: true,
  params: [
    { key: "name", type: "text", default: "" },
    { key: "description", type: "textarea", default: "" },
    { key: "hideIcon", type: "bool", default: true }
  ],
  compile: (p) => ({
    rules: { hidden: { name: String(p.name ?? "").trim(), description: String(p.description ?? "").trim(), hideIcon: !!p.hideIcon } }
  }),
  summary: () => loc("BEF.Sum.hidden"),
  quiet: true
});

/* ------------------------------ Доступ к каталогу ------------------------- */

/** Особый блок: целый рецепт из библиотеки внутри другого рецепта */
export const NESTED_BLOCK = "recipe";

export function getBlock(type) {
  return BLOCKS[type] ?? null;
}

export function getCategory(id) {
  return CATEGORIES.find((c) => c.id === id) ?? null;
}

/** Блок задаёт правила рецепта (срок, наложение, скрытность, снятие) */
export function isRuleBlock(type) {
  const def = BLOCKS[type];
  return !!def && !!getCategory(def.category)?.rule;
}

/** Настройки блока с подставленными значениями по умолчанию */
export function withDefaults(def, params = {}) {
  const out = {};
  for (const p of def.params ?? []) out[p.key] = params?.[p.key] ?? p.default;
  return out;
}

/** Каких модулей не хватает блоку (пусто — всё на месте) */
export function missingModules(def) {
  const mods = globalThis.game?.modules;
  if (!mods) return [];
  return (def.requires ?? []).filter((id) => !mods.get(id)?.active);
}
