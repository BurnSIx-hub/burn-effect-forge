/**
 * 🔥 Кузня эффектов — точка входа.
 *
 * Конструктор баффов, дебаффов, проклятий и благословений для dnd5e.
 * Мастер собирает эффект из блоков, раскладывает по папкам и выдаёт:
 * по цели, регионом, заклинанием или благословением. Пересобранный рецепт
 * обновляет все свои копии на персонажах.
 */

import { MODULE_ID, DRAG_RECIPE, SOURCE } from "./constants.js";
import { Library } from "./library.js";
import {
  applyRecipe, removeRecipe, syncAll, syncIfChanged, SYNC_SETTING, tickStages, setStage, dispelKeysOf,
  onPreCreateEffect, onPreCreateItem, isForgeEffect
} from "./applier.js";
import { applyToTokens, createSpellItem, grantBlessing } from "./delivery.js";
import { registerRegionBehavior, onRenderBehaviorConfig } from "./region-behavior.js";
import { onCreateRegion, onCanvasReady } from "./region-placer.js";
import { registerSocket, requestGM } from "./socket.js";
import { onRenderEffectConfig } from "./effect-config.js";
import { ForgeApp } from "./forge-app.js";

const loc = (key) => game.i18n.localize(key);

/* ---------------------------------- init ---------------------------------- */

Hooks.once("init", () => {
  game.settings.register(MODULE_ID, SYNC_SETTING, { scope: "world", config: false, type: String, default: "" });
  registerRegionBehavior();
  foundry.applications.handlebars.loadTemplates({
    "bef-recipe-row": `modules/${MODULE_ID}/templates/recipe-row.hbs`,
    "bef-block-line": `modules/${MODULE_ID}/templates/block-line.hbs`,
    "bef-picker": `modules/${MODULE_ID}/templates/picker.hbs`
  });
});

/* ---------------------------------- ready --------------------------------- */

Hooks.once("ready", async () => {
  registerSocket();

  game.modules.get(MODULE_ID).api = {
    open: (recipeId) => ForgeApp.open(recipeId),
    Library,
    applyRecipe,
    removeRecipe,
    applyToTokens,
    createSpellItem,
    grantBlessing,
    setStage,
    syncAll
  };

  Hooks.callAll("hubRegisterTile", {
    moduleId: MODULE_ID,
    title: loc("BEF.Title"),
    icon: "fa-solid fa-hammer",
    gmOnly: true,
    onClick: () => ForgeApp.open()
  });

  if (!game.user.isGM) return;
  await Library.load();
  // Рецепты могли поменяться в другом мире или с обновлением модуля
  if (game.user.isActiveGM) await syncIfChanged();
});

/* ------------------------- Кнопка без BurnHub ------------------------------ */

// С BurnHub Кузня живёт плиткой в группе «🔥 Burn». Без него — кнопка
// в группе токенов, чтобы окно было откуда открыть.
Hooks.on("getSceneControlButtons", (controls) => {
  if (Array.isArray(controls) || !game.user.isGM) return;
  if (game.modules.get("burnhub")?.active) return;
  const tokens = controls.tokens;
  if (!tokens?.tools) return;
  tokens.tools[MODULE_ID] = {
    name: MODULE_ID,
    title: "BEF.Title",
    icon: "fa-solid fa-hammer",
    button: true,
    visible: true,
    order: Object.keys(tokens.tools).length,
    onChange: () => ForgeApp.open()
  };
});

/* --------------------------- Жизнь эффектов --------------------------------- */

Hooks.on("preCreateActiveEffect", onPreCreateEffect);
Hooks.on("preCreateItem", onPreCreateItem);

/** Стадии растут с игровым временем */
const tickSoon = foundry.utils.debounce(() => tickStages(), 500);
Hooks.on("updateWorldTime", () => {
  if (game.user.isActiveGM) tickSoon();
});

/** Вкладка «Наложенное» следит за эффектами */
for (const hook of ["createActiveEffect", "updateActiveEffect", "deleteActiveEffect", "deleteItem", "createItem"]) {
  Hooks.on(hook, (doc) => {
    if (doc.documentName === "ActiveEffect" && !isForgeEffect(doc)) return;
    if (doc.documentName === "Item" && !doc.flags?.[MODULE_ID]) return;
    ForgeApp.refreshApplied();
  });
}

/* ---------------------------- Снятие заклинанием ---------------------------- */

Hooks.on("dnd5e.postUseActivity", (activity) => {
  const item = activity?.item;
  if (!item) return;
  const targets = [...game.user.targets].map((t) => t.actor?.uuid).filter(Boolean);
  if (!targets.length) return;
  // Пустые ключи — снимать нечего, Мастера не беспокоим; сами ключи он посчитает по предмету
  if (!dispelKeysOf(item).length) return;
  requestGM("dispel", { actorUuids: targets, itemUuid: item.uuid });
});

/* ------------------------------ Перетаскивание ------------------------------ */

/** Рецепт из окна Кузни брошен на токен — наложить */
Hooks.on("dropCanvasData", (canvas, data) => {
  if (data?.type !== DRAG_RECIPE) return;
  if (!game.user.isGM) return false;
  const token = canvas.tokens.placeables
    .filter((t) => t.visible && t.bounds.contains(data.x, data.y))
    .sort((a, b) => (b.document.elevation - a.document.elevation) || (b.zIndex - a.zIndex))[0];
  if (!token) {
    ui.notifications.warn(loc("BEF.Notify.DropOnToken"));
    return false;
  }
  applyToTokens(data.recipeId, [token]);
  return false;
});

/** Рецепт брошен на лист персонажа — наложить на этого персонажа */
Hooks.on("dropActorSheetData", (actor, _sheet, data) => {
  if (data?.type !== DRAG_RECIPE) return;
  if (!game.user.isGM) return false;
  applyRecipe(actor, data.recipeId, { source: SOURCE.TARGET }).then((res) => {
    if (res.status !== "missing") ui.notifications.info(game.i18n.format(`BEF.Chat.Status.${res.status}`, { actor: actor.name }));
  });
  return false;
});

/* --------------------------- Кнопка «Регион» -------------------------------- */

Hooks.on("createRegion", onCreateRegion);
Hooks.on("canvasReady", onCanvasReady);

/* --------------------------------- Окна ----------------------------------- */

Hooks.on("renderActiveEffectConfig", onRenderEffectConfig);
Hooks.on("renderRegionBehaviorConfig", onRenderBehaviorConfig);
