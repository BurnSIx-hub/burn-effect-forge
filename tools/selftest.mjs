/**
 * 🔥 Кузня эффектов — самопроверка без Foundry.
 *
 * Запуск из папки модуля:  node tools/selftest.mjs
 *
 * Грузит настоящие blocks.js и compiler.js с заглушками game/CONFIG и
 * проверяет сборку рецептов, стадии, вложенность, скрытые эффекты, хэш
 * живого обновления, заводские рецепты, переводы и связку шаблона с
 * действиями окна. Код выхода 0 — всё прошло.
 */

import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(root, p), "utf8");
const json = (p) => JSON.parse(read(p));

/* ------------------------------- Заглушки -------------------------------- */

const ru = json("lang/ru.json");
const en = json("lang/en.json");

globalThis.game = {
  i18n: {
    lang: "ru",
    localize: (k) => ru[k] ?? k,
    format: (k, data = {}) => (ru[k] ?? k).replace(/\{(\w+)\}/g, (_, n) => String(data[n] ?? `{${n}}`))
  },
  modules: new Map([["midi-qol", { active: true }], ["dae", { active: false }]])
};

const label = (l) => ({ label: l });
globalThis.CONFIG = {
  DND5E: {
    abilities: { str: label("Сила"), dex: label("Ловкость"), con: label("Телосложение"), int: label("Интеллект"), wis: label("Мудрость"), cha: label("Харизма") },
    skills: { acr: label("Акробатика"), prc: label("Внимательность"), ste: label("Скрытность") },
    damageTypes: { fire: label("Огонь"), poison: label("Яд"), necrotic: label("Некротический"), radiant: label("Излучение"), bludgeoning: label("Дробящий"), piercing: label("Колющий"), slashing: label("Рубящий") },
    healingTypes: { healing: label("Лечение") },
    conditionTypes: { frightened: label("Испуганный"), poisoned: label("Отравленный") }
  },
  statusEffects: [{ id: "poisoned", name: "Отравленный" }, { id: "blinded", name: "Ослеплённый" }]
};

const { BLOCKS, CATEGORIES, CHOICES, withDefaults, isRuleBlock, missingModules } = await import("../scripts/blocks.js");
const C = await import("../scripts/compiler.js");
const { MODULE_ID, SHOW_ICON } = await import("../scripts/constants.js");

/* -------------------------------- Проверки -------------------------------- */

let passed = 0;
const failures = [];
function check(name, cond, detail = "") {
  if (cond) passed++;
  else failures.push(`${name}${detail ? ` — ${detail}` : ""}`);
}
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const recipe = (blocks, extra = {}) => C.normalizeRecipe({ id: extra.id ?? "r1", name: extra.name ?? "Тест", blocks, ...extra });
const blk = (type, params = {}) => ({ type, params });

/* --- 1. Каждый блок собирается со значениями по умолчанию --- */
const VALID_TYPES = new Set(["add", "subtract", "multiply", "override", "upgrade", "downgrade", "custom"]);
for (const def of Object.values(BLOCKS)) {
  let part;
  try {
    part = def.compile(withDefaults(def, {}), { label: "Тест" }) ?? {};
  } catch (err) {
    check(`блок ${def.id} собирается`, false, err.message);
    continue;
  }
  check(`блок ${def.id} собирается`, true);
  for (const c of part.changes ?? []) {
    check(`блок ${def.id}: ключ изменения`, typeof c.key === "string" && c.key.length > 3, JSON.stringify(c));
    check(`блок ${def.id}: тип изменения`, VALID_TYPES.has(c.type), c.type);
  }
  check(`блок ${def.id}: категория`, CATEGORIES.some((x) => x.id === def.category), def.category);
  const s = def.summary?.(withDefaults(def, {}), {});
  check(`блок ${def.id}: сводка без незаполненных мест`, typeof s === "string" && !/\{\w+\}/.test(s) && !s.startsWith("BEF."), s);
}

/* --- 2. Конкретные ключи dnd5e и midi --- */
{
  const c = C.compileRecipe(recipe([blk("ac", { value: -2 })]));
  check("КД −2", eq(c.changes, [{ key: "system.attributes.ac.bonus", type: "add", value: "-2" }]), JSON.stringify(c.changes));
}
{
  const c = C.compileRecipe(recipe([blk("saveMode", { ability: "all", mode: "dis" })]));
  check("помеха на все спасброски — 6 изменений", c.changes.length === 6 && c.changes.every((x) => x.value === -1 && /^system\.abilities\.\w+\.save\.roll\.mode$/.test(x.key)), JSON.stringify(c.changes));
}
{
  const c = C.compileRecipe(recipe([blk("saveBonus", { ability: "wis", value: "2" })]));
  check("бонус к спасброскам Мудрости", eq(c.changes, [{ key: "system.abilities.wis.bonuses.save", type: "add", value: "+2" }]), JSON.stringify(c.changes));
}
{
  const c = C.compileRecipe(recipe([blk("attackBonus", { attack: "all", value: "1d4" })]));
  check("бонус к атаке на все 4 вида", c.changes.length === 4 && c.changes.every((x) => x.value === "+1d4"), JSON.stringify(c.changes));
}
{
  const c = C.compileRecipe(recipe([blk("attackMode", { mode: "dis" })]));
  check("помеха на атаки — флаг midi", eq(c.changes, [{ key: "flags.midi-qol.disadvantage.attack.all", type: "custom", value: "1" }]));
}
{
  const r = recipe([blk("dot", { formula: "2d6", damage: "fire", turn: "end" })], { name: "Жар, пламя=огонь#1" });
  const c = C.compileRecipe(r);
  const v = c.changes[0]?.value ?? "";
  check("OverTime: ключ", c.changes[0]?.key === "flags.midi-qol.OverTime");
  check("OverTime: части", v.includes("turn=end") && v.includes("damageRoll=2d6") && v.includes("damageType=fire"), v);
  check("OverTime: метка без запятых, = и #", /label=Жар пламя огонь 1(,|$)/.test(v), v);
}
{
  const c = C.compileRecipe(recipe([blk("saveEnds", { ability: "con", dc: 15, turn: "end" })]));
  check("спасбросок снимает", c.changes[0]?.value.includes("saveAbility=con") && c.changes[0]?.value.includes("saveDC=15"), c.changes[0]?.value);
}
{
  const c = C.compileRecipe(recipe([blk("status", { status: "poisoned" }), blk("status", { status: "poisoned" })]));
  check("состояние без дублей", eq(c.statuses, ["poisoned"]));
}
{
  const c = C.compileRecipe(recipe([blk("restEnds", { rest: "long" }), blk("eventEnds", { event: "isDamaged" })]));
  check("особые сроки DAE", eq(c.specialDuration, ["longRest", "isDamaged"]), JSON.stringify(c.specialDuration));
}
{
  const c = C.compileRecipe(recipe([blk("dispelBy", { spell: "custom", custom: "Снятие проклятия, Remove-Curse" })]));
  check("снятие своим заклинанием — нижний регистр", eq(c.rules.dispelBy, ["снятие проклятия", "remove-curse"]), JSON.stringify(c.rules.dispelBy));
}
check("блок без модуля гаснет", missingModules(BLOCKS.restEnds).includes("dae") && !missingModules(BLOCKS.dot).length);
check("правило — не действие", isRuleBlock("duration") && !isRuleBlock("ac"));

/* --- 3. Данные эффекта --- */
{
  const r = recipe([blk("ac", { value: 1 }), blk("duration", { value: 3, units: "minutes" })], { description: "Строка 1\nстрока 2" });
  const { data, hash } = C.buildEffectData(r);
  check("эффект: имя", data.name === "Тест");
  check("эффект: изменения в system.changes (v14)", eq(data.system.changes, [{ key: "system.attributes.ac.bonus", type: "add", value: "+1" }]));
  check("эффект: срок", eq(data.duration, { value: 3, units: "minutes" }));
  check("эффект: значок на токене", data.showIcon === SHOW_ICON.ALWAYS);
  check("эффект: флаги Кузни", data.flags[MODULE_ID].recipeId === "r1" && data.flags[MODULE_ID].hash === hash);
  check("эффект: описание с переносом и сводкой", data.description.includes("Строка 1<br>строка 2") && data.description.includes("bef-summary"), data.description);
  const { data: d2 } = C.buildEffectData(recipe([blk("ac", { value: 1 })]));
  check("эффект без срока — бессрочный", d2.duration.value === null);
}
{
  const r = recipe([blk("ac", { value: -2 }), blk("hidden", { name: "Тревога", description: "Не по себе", hideIcon: true })], { name: "Гера-дата" });
  const { data } = C.buildEffectData(r);
  check("скрытый: игрок видит своё имя", data.name === "Тревога");
  check("скрытый: игрок видит своё описание", data.description === "<p>Не по себе</p>", data.description);
  check("скрытый: значок спрятан", data.showIcon === SHOW_ICON.NEVER);
  check("скрытый: настоящее имя у Мастера", data.flags[MODULE_ID].trueName === "Гера-дата" && data.flags[MODULE_ID].rules.hidden === true);
  check("скрытый: действие сохраняется", data.system.changes.length === 1);
}
{
  const a = C.buildEffectData(recipe([blk("ac", { value: 1 })])).hash;
  const b = C.buildEffectData(recipe([blk("ac", { value: 1 })])).hash;
  const c = C.buildEffectData(recipe([blk("ac", { value: 2 })])).hash;
  check("хэш стабилен", a === b);
  check("хэш меняется с правкой", a !== c);
}
{
  const { update, hash } = C.buildEffectUpdate(recipe([blk("ac", { value: 1 })]));
  check("обновление: не трогает start и origin", !("start" in update) && !("origin" in update));
  check("обновление: несёт изменения и хэш", "system.changes" in update && update[`flags.${MODULE_ID}.hash`] === hash);
}

/* --- 4. Стадии --- */
const staged = C.normalizeRecipe({
  id: "st", name: "Ползучее",
  blocks: [blk("checkMode", { ability: "wis", mode: "dis" })],
  stages: [
    { name: "День 2", after: { value: 2, units: "days" }, blocks: [blk("ac", { value: -2 })] },
    { name: "", after: { value: 7, units: "days" }, blocks: [blk("speed", { value: -10 })] },
    { name: "Вручную", after: { value: 0, units: "manual" }, blocks: [blk("status", { status: "blinded" })] },
    { name: "Потом", after: { value: 8, units: "days" }, blocks: [] }
  ]
});
{
  const s0 = C.compileRecipe(staged, { stage: 0 });
  const s2 = C.compileRecipe(staged, { stage: 2 });
  check("стадия 0 — только основа", s0.changes.length === 1);
  check("стадия 2 копит основу и стадии", s2.changes.length === 3 && s2.changes.some((c) => c.key === "system.attributes.movement.bonus"));
  check("стадия за пределами — обрезается", C.clampStage(staged, 99) === 4);
  const day = 86400;
  check("автостадия: 1 день — основа", C.autoStage(staged, 1 * day, 0) === 0);
  check("автостадия: 2 дня — стадия 1", C.autoStage(staged, 2 * day, 0) === 1);
  check("автостадия: 7 дней — стадия 2", C.autoStage(staged, 7 * day, 0) === 2);
  check("автостадия: ручная стадия держит", C.autoStage(staged, 30 * day, 0) === 2);
  check("автостадия: назад не откатывает", C.autoStage(staged, 0, 3) === 3);
  check("автостадия: раунды", C.stageThresholdSeconds({ after: { value: 3, units: "rounds" } }, 6) === 18);
  const { data } = C.buildEffectData(staged, { stage: 1 });
  check("имя стадии в эффекте", data.name === "Ползучее: День 2", data.name);
  check("безымянная стадия — номером", C.stageLabel(staged, 2) === "Стадия 3", C.stageLabel(staged, 2));
  check("стадия во флагах", data.flags[MODULE_ID].stage === 1);
}

/* --- 5. Вложенность --- */
{
  const lib = new Map();
  const weak = recipe([blk("checkMode", { ability: "str", mode: "dis" }), blk("duration", { value: 1, units: "rounds" }), blk("hidden", { name: "x" })], { id: "weak", name: "Слабость" });
  const outer = recipe([blk("recipe", { recipeId: "weak" }), blk("ac", { value: -1 })], { id: "outer", name: "Гера-дата" });
  lib.set("weak", weak).set("outer", outer);
  const resolve = (id) => lib.get(id) ?? null;
  const c = C.compileRecipe(outer, { resolve });
  check("вложенный: действие внутри", c.changes.length === 2);
  check("вложенный: его правила не действуют", c.rules.duration === null && c.rules.hidden === null);
  const h1 = C.buildEffectData(outer, { resolve }).hash;
  weak.blocks[0].params.ability = "dex";
  const h2 = C.buildEffectData(outer, { resolve }).hash;
  check("вложенный: правка внутреннего меняет хэш внешнего", h1 !== h2);

  const a = recipe([blk("recipe", { recipeId: "b" }), blk("ac", { value: 1 })], { id: "a", name: "А" });
  const b = recipe([blk("recipe", { recipeId: "a" }), blk("ac", { value: 2 })], { id: "b", name: "Б" });
  lib.set("a", a).set("b", b);
  const cyc = C.compileRecipe(a, { resolve });
  check("цикл не зацикливается", cyc.changes.length === 2 && cyc.warnings.length === 1, JSON.stringify(cyc.warnings));
  const miss = C.compileRecipe(recipe([blk("recipe", { recipeId: "нет" })]), { resolve });
  check("пропавший вложенный — предупреждение", miss.warnings.length === 1);
  const unk = C.compileRecipe(recipe([blk("нет-такого")]));
  check("неизвестный блок — предупреждение", unk.warnings.length === 1);
}

/* --- 6. Нормализация --- */
{
  const r = C.normalizeRecipe({});
  check("нормализация: id, имя, значок", !!r.id && r.name === ru["BEF.Recipe.Unnamed"] && r.img === "icons/svg/aura.svg");
  check("нормализация: блоки получают uid", C.normalizeRecipe({ blocks: [{ type: "ac" }] }).blocks[0].uid.length > 4);
  check("нормализация: стадия по умолчанию вручную", C.normalizeRecipe({ stages: [{}] }).stages[0].after.units === "manual");
}

/* --- 7. Заводские рецепты --- */
{
  const factory = json("data/factory.json");
  const lib = new Map(factory.recipes.map((r) => [r.id, C.normalizeRecipe(r)]));
  const resolve = (id) => lib.get(id) ?? null;
  const folderIds = new Set(factory.folders.map((f) => f.id));
  for (const r of lib.values()) {
    check(`заводской ${r.id}: id с префиксом`, r.id.startsWith("factory-"));
    check(`заводской ${r.id}: папка есть`, folderIds.has(r.folder), r.folder);
    check(`заводской ${r.id}: значок из ядра`, /^icons\/svg\/[\w-]+\.svg$/.test(r.img), r.img);
    for (let s = 0; s < C.stageCount(r); s++) {
      const c = C.compileRecipe(r, { stage: s, resolve });
      check(`заводской ${r.id} (стадия ${s}): без предупреждений`, !c.warnings.length, c.warnings.join("; "));
      check(`заводской ${r.id} (стадия ${s}): что-то делает`, c.changes.length + c.statuses.length > 0);
    }
    const raw = factory.recipes.find((x) => x.id === r.id);
    check(`заводской ${r.id}: есть английское имя`, !!raw.en?.name);
    for (const b of [...r.blocks, ...r.stages.flatMap((s) => s.blocks)]) {
      if (b.type === "recipe") continue;
      const def = BLOCKS[b.type];
      for (const p of def?.params ?? []) {
        if (p.type !== "select" || !(p.key in b.params)) continue;
        const choices = typeof p.choices === "function" ? p.choices() : p.choices;
        check(`заводской ${r.id}: ${b.type}.${p.key} из списка`, b.params[p.key] in choices, b.params[p.key]);
      }
    }
  }
  const uids = [...lib.values()].flatMap((r) => [...r.blocks, ...r.stages.flatMap((s) => s.blocks)]).map((b) => `${b.uid}`);
  check("заводские: uid блоков не повторяются внутри рецепта", [...lib.values()].every((r) => {
    const u = [...r.blocks, ...r.stages.flatMap((s) => s.blocks)].map((b) => b.uid);
    return new Set(u).size === u.length;
  }), uids.length);
}

/* --- 8. Переводы --- */
{
  const ruKeys = Object.keys(ru);
  const enKeys = new Set(Object.keys(en));
  check("ru и en: одинаковые ключи", ruKeys.length === enKeys.size && ruKeys.every((k) => enKeys.has(k)),
    ruKeys.filter((k) => !enKeys.has(k)).concat([...enKeys].filter((k) => !(k in ru))).join(", "));
  // Foundry разворачивает «a.b.c» во вложенные объекты: ключ не может быть префиксом другого
  const sorted = [...ruKeys].sort();
  const clash = sorted.filter((k, i) => sorted[i + 1]?.startsWith(`${k}.`));
  check("переводы: ни один ключ не префикс другого", !clash.length, clash.join(", "));

  const need = new Set();
  for (const def of Object.values(BLOCKS)) {
    need.add(`BEF.Block.${def.id}.Label`).add(`BEF.Block.${def.id}.Hint`);
    for (const p of def.params ?? []) need.add(`BEF.Param.${p.key}`);
  }
  for (const c of CATEGORIES) need.add(`BEF.Category.${c.id}`);
  need.add("BEF.Category.recipes").add("BEF.Block.recipe.Hint");
  for (const s of ["created", "refreshed", "ignored", "missing"]) need.add(`BEF.Chat.Status.${s}`);
  for (const s of ["target", "region", "spell", "blessing"]) need.add(`BEF.Source.${s}`);
  for (const u of ["manual", "rounds", "minutes", "hours", "days"]) need.add(`BEF.Stage.Units.${u}`);
  for (const u of Object.keys(CHOICES.durationUnits())) need.add(`BEF.Choice.Units.${u}`);
  for (const s of Object.keys(CHOICES.stacking())) need.add(`BEF.Choice.Stacking.${s}`);

  // Статические ключи из кода и шаблонов
  const files = [
    ...readdirSync(join(root, "scripts")).map((f) => `scripts/${f}`),
    ...readdirSync(join(root, "templates")).map((f) => `templates/${f}`)
  ];
  for (const f of files) {
    for (const m of read(f).matchAll(/["'](BEF\.[A-Za-z0-9.-]+[A-Za-z0-9])["']/g)) need.add(m[1]);
  }
  // LOCALIZATION_PREFIXES — не ключ, а начало ключей полей
  for (const k of need) if (ruKeys.some((x) => x.startsWith(`${k}.`))) need.delete(k);
  const missingRu = [...need].filter((k) => !(k in ru));
  const missingEn = [...need].filter((k) => !enKeys.has(k));
  check("переводы: все нужные ключи есть в ru", !missingRu.length, missingRu.join(", "));
  check("переводы: все нужные ключи есть в en", !missingEn.length, missingEn.join(", "));
}

/* --- 9. Шаблон и действия окна --- */
{
  const appSrc = read("scripts/forge-app.js");
  const declared = new Set([...appSrc.matchAll(/^\s+(\w+): ForgeApp\.#on\w+/gm)].map((m) => m[1]));
  const used = new Set();
  for (const f of readdirSync(join(root, "templates"))) {
    for (const m of read(`templates/${f}`).matchAll(/data-action="(\w+)"/g)) used.add(m[1]);
  }
  const undeclared = [...used].filter((a) => !declared.has(a));
  check("шаблон: каждое data-action объявлено в окне", !undeclared.length, undeclared.join(", "));
  const handlers = new Set([...appSrc.matchAll(/static (?:async )?#(on\w+)\(/g)].map((m) => m[1]));
  const dangling = [...appSrc.matchAll(/ForgeApp\.#(on\w+)/g)].map((m) => m[1]).filter((h) => !handlers.has(h));
  check("окно: у каждого действия есть обработчик", !dangling.length, dangling.join(", "));
  check("шаблон: частичный шаблон строки зарегистрирован", read("scripts/main.js").includes('"bef-recipe-row"'));
}

/* --- 9б. Опции документов --- */
{
  // Foundry дописывает в переданные опции parent: общий объект на два
  // одновременных наложения отправлял оба эффекта одному персонажу
  const { bypass } = await import("../scripts/applier.js");
  check("опции наложения — новый объект на каждый вызов", typeof bypass === "function" && bypass() !== bypass());
  const src = readdirSync(join(root, "scripts")).map((f) => read(`scripts/${f}`)).join("\n");
  check("нигде не передаётся общий объект опций", !/Documents?\([^)]*,\s*[A-Z_]{3,}\)/.test(src) && !/\.update\([^)]*,\s*[A-Z_]{3,}\)/.test(src));
}

/* --- 10. Манифест --- */
{
  const m = json("module.json");
  check("манифест: id", m.id === MODULE_ID);
  check("манифест: точка входа существует", m.esmodules.every((p) => { try { read(p); return true; } catch { return false; } }));
  check("манифест: стили и переводы существуют", [...m.styles, ...m.languages.map((l) => l.path)].every((p) => { try { read(p); return true; } catch { return false; } }));
  check("манифест: сокет включён", m.socket === true);
  // v14 отбраковывает тип поведения модуля, не объявленный в documentTypes
  const { REGION_BEHAVIOR_TYPE } = await import("../scripts/constants.js");
  const [modId, sub] = REGION_BEHAVIOR_TYPE.split(".");
  check("манифест: тип поведения региона объявлен", modId === m.id && !!m.documentTypes?.RegionBehavior?.[sub]);
}

/* --- 11. Библиотека: чтение и запись --- */
{
  const { readJsonResponse, afterSettled } = await import("../scripts/library.js");
  const res = (status, body = {}) => ({ status, ok: status >= 200 && status < 300, json: async () => body });
  check("чтение: 404 — файла нет (null)", (await readJsonResponse(res(404))) === null);
  check("чтение: 200 — содержимое", (await readJsonResponse(res(200, { recipes: [1] }))).recipes[0] === 1);
  let threw = false;
  try { await readJsonResponse(res(500)); } catch { threw = true; }
  check("чтение: сбой сервера — ошибка, а не «файла нет»", threw);
  threw = false;
  try { await readJsonResponse({ status: 200, ok: true, json: async () => { throw new SyntaxError("bad"); } }); } catch { threw = true; }
  check("чтение: битый JSON — ошибка", threw);

  // Неудачная запись не рвёт очередь: следующая всё равно выполняется
  let ran = 0;
  let chain = afterSettled(Promise.resolve(), async () => { ran++; throw new Error("disk"); });
  const first = await chain.then(() => "ok", () => "err");
  chain = afterSettled(chain, async () => { ran++; });
  const second = await chain.then(() => "ok", () => "err");
  check("сохранение: ошибка видна вызвавшему", first === "err");
  check("сохранение: после ошибки следующая запись идёт", second === "ok" && ran === 2);

  const lib = read("scripts/library.js");
  check("правка закрыта, если своя библиотека не прочиталась",
    (lib.match(/this\.#assertWritable\(\)/g) ?? []).length >= 8 && /#userBroken = true/.test(lib));
}

/* --- 12. Регион: вход не дублируется --- */
{
  const { tokensMissingEnter, singleFlight } = await import("../scripts/region-tokens.js");
  const a = { id: "a", testInsideRegion: () => true };
  const b = { id: "b", testInsideRegion: () => true };
  const c = { id: "c", testInsideRegion: () => false };
  const d = { id: "d", testInsideRegion: () => { throw new Error("x"); } };
  const region = { tokens: new Set([a]) };
  const missing = tokensMissingEnter([a, b, c, d], region);
  check("регион: вход от Foundry не повторяется (уже в region.tokens)", !missing.includes(a));
  check("регион: стоящий внутри, но не учтённый — накрывается", missing.length === 1 && missing[0] === b);

  let runs = 0;
  let release;
  const gate = new Promise((r) => { release = r; });
  const task = async () => { runs++; await gate; return runs; };
  const p1 = singleFlight("beh|actor", task);
  const p2 = singleFlight("beh|actor", task);
  const p3 = singleFlight("beh|other", task);
  release();
  await Promise.all([p1, p2, p3]);
  check("регион: два сигнала разом — одно наложение", p1 === p2 && runs === 2);
  await singleFlight("beh|actor", task);
  check("регион: после завершения повторный вход снова работает", runs === 3);
}

/* ------------------------------- Итог ------------------------------------- */

if (failures.length) {
  console.log(`ПРОВАЛ: ${failures.length} из ${passed + failures.length}`);
  for (const f of failures) console.log(`  ✗ ${f}`);
  process.exit(1);
}
console.log(`OK: ${passed} проверок`);
