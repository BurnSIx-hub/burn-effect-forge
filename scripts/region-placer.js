/**
 * 🔥 Кузня эффектов — кнопка «Регион».
 *
 * Мастер жмёт «Регион» у эффекта, окно Кузни сворачивается, на панели
 * включается рисование региона. Следующий нарисованный регион получает
 * поведение «🔥 Эффект из Кузни» с этим эффектом, а те, кто уже стоит
 * внутри, получают эффект сразу (событие входа для них не случится).
 *
 * Если регион уже выделен — эффект добавляется в него без рисования:
 * Foundry всё равно дорисовал бы новую фигуру к выделенному региону.
 */

import { REGION_BEHAVIOR_TYPE } from "./constants.js";
import { Library } from "./library.js";

const loc = (key) => game.i18n.localize(key);
const fmt = (key, data) => game.i18n.format(key, data);

/** Ожидание: { recipeId, sceneId } или null */
let pending = null;
const listeners = new Set();

const notifyListeners = () => listeners.forEach((fn) => fn());

/** Подписка окна Кузни на смену состояния кнопки */
export function onPlacementChange(fn) {
  listeners.add(fn);
}

export function placementRecipe() {
  return pending?.recipeId ?? null;
}

export function cancelPlacement({ silent = false } = {}) {
  if (!pending) return;
  pending = null;
  if (!silent) ui.notifications.info(loc("BEF.Notify.RegionCancel"));
  notifyListeners();
}

/**
 * Нажатие «Регион»: добавить в выделенные регионы или ждать нового.
 * @returns {Promise<"attached"|"armed"|"cancelled"|null>}
 */
export async function placeRegion(recipeId) {
  if (pending?.recipeId === recipeId) {
    cancelPlacement();
    return "cancelled";
  }
  const recipe = Library.get(recipeId);
  if (!recipe) return null;
  if (!canvas?.ready || !canvas.scene) {
    ui.notifications.warn(loc("BEF.Notify.NoScene"));
    return null;
  }

  const selected = canvas.regions?.controlled ?? [];
  if (selected.length) {
    for (const region of selected) await attachRecipe(region.document, recipeId);
    return "attached";
  }

  pending = { recipeId, sceneId: canvas.scene.id };
  await ui.controls.activate({ control: "regions", tool: "rectangle" });
  canvas.regions?.releaseAll();
  ui.notifications.info(fmt("BEF.Notify.RegionDraw", { name: recipe.name }));
  notifyListeners();
  return "armed";
}

/**
 * Добавить в регион поведение с эффектом и накрыть тех, кто уже внутри.
 * Безымянный регион получает имя эффекта.
 */
export async function attachRecipe(region, recipeId) {
  const recipe = Library.get(recipeId);
  if (!recipe || !region) return null;
  const [behavior] = await region.createEmbeddedDocuments("RegionBehavior", [{
    type: REGION_BEHAVIOR_TYPE,
    name: `🔥 ${recipe.name}`,
    system: { recipeId, trigger: "enter", affects: "all", saveAbility: "", saveDc: 13 }
  }]);
  if (!behavior) return null;

  const defaultName = !region.name || region.name === loc("DOCUMENT.Region")
    || /^(Region|Регион)(\s*\d+)?$/i.test(region.name);
  if (defaultName) await region.update({ name: recipe.name });

  // Токены, стоявшие внутри до появления поведения, входа не увидят
  await behavior.system.applyToTokensInside?.();

  ui.notifications.info(fmt("BEF.Notify.RegionReady", { region: region.name, name: recipe.name }));
  return behavior;
}

/** Хук createRegion: нарисованный регион получает ожидающий эффект */
export async function onCreateRegion(region, _options, userId) {
  if (!pending || userId !== game.user.id) return;
  if (region.parent?.id !== pending.sceneId) return;
  // Область заклинания dnd5e — тоже регион; эффект ждёт нарисованный Мастером
  if (region.flags?.dnd5e?.activity) return;
  const { recipeId } = pending;
  pending = null;
  notifyListeners();
  await attachRecipe(region, recipeId);
}

/** Сцена сменилась — ожидание теряет смысл */
export function onCanvasReady() {
  if (pending && canvas.scene?.id !== pending.sceneId) cancelPlacement({ silent: true });
}
