/**
 * 🔥 Кузня эффектов — окно настройки эффекта (ActiveEffectConfig).
 *
 * Мастеру сверху подписано, из какого рецепта эффект и что он делает на
 * самом деле, с кнопкой «Открыть в Кузне». Игроку у скрытого проклятия
 * не показываются вкладки изменений, срока и DAE: видно только то имя и
 * описание, которые Мастер для него написал.
 */

import { MODULE_ID } from "./constants.js";
import { flagsOf } from "./applier.js";

const loc = (key) => game.i18n.localize(key);
const fmt = (key, data) => game.i18n.format(key, data);

export function onRenderEffectConfig(app, element) {
  const effect = app.document;
  const f = flagsOf(effect);
  if (!f?.recipeId) return;
  const root = element instanceof HTMLElement ? element : element?.[0];
  if (!root) return;

  if (!game.user.isGM) {
    if (!f.rules?.hidden) return;
    // dae — вкладка DAE: там видны особые сроки снятия
    for (const tab of ["changes", "duration", "dae"]) {
      root.querySelectorAll(`[data-tab="${tab}"]`).forEach((el) => el.remove());
    }
    return;
  }

  if (root.querySelector(".bef-gm-note")) return;
  const note = document.createElement("div");
  note.className = "bef-gm-note";
  const parts = [fmt("BEF.Config.FromRecipe", { name: foundry.utils.escapeHTML(f.trueName ?? effect.name) })];
  if (f.rules?.hidden) parts.push(loc("BEF.Config.HiddenNote"));
  note.innerHTML = `<i class="fa-solid fa-hammer"></i> ${parts.join(" ")}`;
  const btn = document.createElement("button");
  btn.type = "button";
  btn.innerHTML = `<i class="fa-solid fa-arrow-up-right-from-square"></i> ${loc("BEF.Config.Open")}`;
  btn.addEventListener("click", () => game.modules.get(MODULE_ID)?.api?.open(f.recipeId));
  note.append(btn);
  if (f.trueDescription && f.rules?.hidden) {
    const real = document.createElement("div");
    // Флаг лежит на эффекте персонажа, и его владелец может его переписать
    real.innerHTML = foundry.utils.cleanHTML(String(f.trueDescription));
    note.append(real);
  }
  const body = root.querySelector(".window-content") ?? root;
  body.prepend(note);
}
