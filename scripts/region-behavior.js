/**
 * 🔥 Кузня эффектов — поведение региона «🔥 Эффект из Кузни».
 *
 * Мастер рисует регион, добавляет это поведение и выбирает рецепт. Эффект
 * накладывается при входе в регион или в начале/конце хода внутри него,
 * по желанию — после проваленного спасброска. Если в рецепте есть блок
 * «Пока в регионе», эффект снимается при выходе.
 *
 * События регионов Foundry рассылает всем клиентам; действует только
 * активный Мастер, поэтому эффект не накладывается дважды, а игроку
 * не нужны права на чужих персонажей.
 */

import { REGION_BEHAVIOR_TYPE, SOURCE } from "./constants.js";
import { Library } from "./library.js";
import { applyRecipe, removeRegionEffects } from "./applier.js";
import { rollSave } from "./delivery.js";
import { tokensMissingEnter, singleFlight } from "./region-tokens.js";

const { StringField, NumberField } = foundry.data.fields;
const loc = (key) => game.i18n.localize(key);
const fmt = (key, data) => game.i18n.format(key, data);

const TRIGGERS = {
  enter: "BEF.Behavior.Trigger.enter",
  turnStart: "BEF.Behavior.Trigger.turnStart",
  turnEnd: "BEF.Behavior.Trigger.turnEnd"
};

const AFFECTS = {
  all: "BEF.Behavior.Affects.all",
  players: "BEF.Behavior.Affects.players",
  npcs: "BEF.Behavior.Affects.npcs",
  friendly: "BEF.Behavior.Affects.friendly",
  hostile: "BEF.Behavior.Affects.hostile",
  neutral: "BEF.Behavior.Affects.neutral"
};

export class ForgeRegionBehavior extends foundry.data.regionBehaviors.RegionBehaviorType {
  static LOCALIZATION_PREFIXES = ["BEF.Behavior"];

  static defineSchema() {
    return {
      // Без choices: игроки библиотеку не грузят, и проверка выбора на их
      // клиенте отбраковала бы поле. Список рисует хук renderRegionBehaviorConfig.
      recipeId: new StringField({ required: true, blank: true, initial: "" }),
      trigger: new StringField({ required: true, blank: false, initial: "enter", choices: TRIGGERS }),
      affects: new StringField({ required: true, blank: false, initial: "all", choices: AFFECTS }),
      saveAbility: new StringField({
        required: true, blank: true, initial: "",
        choices: () => ({
          "": "BEF.Choice.NoSave",
          ...Object.fromEntries(Object.entries(CONFIG.DND5E?.abilities ?? {}).map(([k, v]) => [k, v.label ?? k]))
        })
      }),
      saveDc: new NumberField({ required: true, nullable: false, integer: true, min: 1, max: 40, initial: 13 })
    };
  }

  /* -------------------------------- События -------------------------------- */

  static async #onEnter(event) {
    if (this.trigger !== "enter") return;
    await this.#tryApply(event.data.token);
  }

  static async #onTurnStart(event) {
    if (this.trigger !== "turnStart") return;
    await this.#tryApply(event.data.token);
  }

  static async #onTurnEnd(event) {
    if (this.trigger !== "turnEnd") return;
    await this.#tryApply(event.data.token);
  }

  static async #onExit(event) {
    if (!game.user.isActiveGM) return;
    const actor = event.data.token?.actor;
    if (actor) await removeRegionEffects(actor, this.behavior.uuid);
  }

  /** Поведение выключили или удалили — снять то, что держалось регионом */
  static async #onDeactivated(_event) {
    if (!game.user.isActiveGM) return;
    for (const token of this.region?.tokens ?? []) {
      if (token.actor) await removeRegionEffects(token.actor, this.behavior.uuid);
    }
  }

  static events = {
    [CONST.REGION_EVENTS.TOKEN_ENTER]: this.#onEnter,
    [CONST.REGION_EVENTS.TOKEN_EXIT]: this.#onExit,
    [CONST.REGION_EVENTS.TOKEN_TURN_START]: this.#onTurnStart,
    [CONST.REGION_EVENTS.TOKEN_TURN_END]: this.#onTurnEnd,
    [CONST.REGION_EVENTS.BEHAVIOR_DEACTIVATED]: this.#onDeactivated
  };

  /* ------------------------------- Наложение ------------------------------- */

  /**
   * Накрыть токены, которые уже стоят в регионе, но входа не увидят.
   * Только для «при входе» — ходовые сработают в свой ход.
   *
   * Тем, кто уже числится в region.tokens, Foundry 14 сам шлёт вход при
   * создании поведения (RegionDocument#_onCreateDescendantDocuments): их
   * пропускаем, иначе эффект ложился дважды. Остаются токены нового
   * региона — его список Foundry заполняет с задержкой и без события входа.
   */
  async applyToTokensInside() {
    if (this.trigger !== "enter") return;
    const region = this.region;
    const scene = region?.parent;
    if (!scene) return;
    for (const token of tokensMissingEnter(scene.tokens, region)) await this.#tryApply(token);
  }

  #matches(token) {
    const D = CONST.TOKEN_DISPOSITIONS;
    switch (this.affects) {
      case "players": return !!token.actor?.hasPlayerOwner;
      case "npcs": return !token.actor?.hasPlayerOwner;
      case "friendly": return token.disposition === D.FRIENDLY;
      case "hostile": return token.disposition === D.HOSTILE;
      case "neutral": return token.disposition === D.NEUTRAL;
      default: return true;
    }
  }

  /**
   * Наложение на одного персонажа от этого поведения идёт по одному: два
   * сигнала подряд (вход от Foundry и обход «уже внутри», два токена одного
   * персонажа) не накладывают эффект дважды и не бросают спасбросок дважды.
   */
  async #tryApply(token) {
    if (!game.user.isActiveGM) return;
    return singleFlight(`${this.behavior?.uuid}|${token?.actor?.uuid}`, () => this.#applyOnce(token));
  }

  async #applyOnce(token) {
    const actor = token?.actor;
    if (!actor || !this.recipeId || !this.#matches(token)) return;
    if (!Library.loaded) await Library.load();
    const recipe = Library.get(this.recipeId);
    if (!recipe) {
      ui.notifications.warn(fmt("BEF.Notify.RegionNoRecipe", { region: this.region?.name ?? "?" }));
      return;
    }

    if (this.saveAbility) {
      const saved = await rollSave(actor, this.saveAbility, this.saveDc);
      if (saved) {
        this.#whisper(recipe, fmt("BEF.Chat.Saved", { actor: foundry.utils.escapeHTML(actor.name) }));
        return;
      }
      if (saved === null) return;
    }

    const res = await applyRecipe(actor, recipe.id, {
      source: SOURCE.REGION,
      regionBehavior: this.behavior.uuid,
      origin: this.behavior.uuid
    });
    if (res.status === "created") this.#whisper(recipe, fmt("BEF.Chat.Status.created", { actor: foundry.utils.escapeHTML(actor.name) }));
  }

  #whisper(recipe, line) {
    ChatMessage.create({
      content: `<p><strong>${foundry.utils.escapeHTML(recipe.name)}</strong> · ${foundry.utils.escapeHTML(this.region?.name ?? "")}</p><p>${line}</p>`,
      whisper: ChatMessage.getWhisperRecipients("GM").map((u) => u.id),
      speaker: { alias: loc("BEF.Title") }
    });
  }
}

/** Регистрация типа поведения (из init) */
export function registerRegionBehavior() {
  Object.assign(CONFIG.RegionBehavior.dataModels, { [REGION_BEHAVIOR_TYPE]: ForgeRegionBehavior });
  Object.assign(CONFIG.RegionBehavior.typeLabels, { [REGION_BEHAVIOR_TYPE]: "BEF.Behavior.Label" });
  Object.assign(CONFIG.RegionBehavior.typeIcons, { [REGION_BEHAVIOR_TYPE]: "fa-solid fa-hammer" });
}

/**
 * В окне настройки поведения заменить текстовое поле рецепта на список
 * из библиотеки. Список видит только Мастер — он и настраивает регионы.
 */
export async function onRenderBehaviorConfig(app, element) {
  const behavior = app.document;
  if (behavior?.type !== REGION_BEHAVIOR_TYPE || !game.user.isGM) return;
  const root = element instanceof HTMLElement ? element : element?.[0];
  const input = root?.querySelector('[name="system.recipeId"]');
  if (!input || input.tagName === "SELECT") return;
  if (!Library.loaded) await Library.load();

  const current = input.value;
  const select = document.createElement("select");
  select.name = input.name;
  const choices = Library.choices();
  if (current && !(current in choices)) choices[current] = fmt("BEF.Choice.MissingRecipe", { id: current });
  for (const [value, label] of Object.entries(choices)) {
    const opt = document.createElement("option");
    opt.value = value;
    opt.textContent = label;
    if (value === current) opt.selected = true;
    select.append(opt);
  }
  input.replaceWith(select);
}
