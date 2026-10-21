/**
 * 🔥 Кузня эффектов — общие константы.
 * Файл без обращений к Foundry на верхнем уровне: его импортирует и
 * самопроверка под node (tools/selftest.mjs).
 */

export const MODULE_ID = "burn-effect-forge";

/** Тип поведения региона: «🔥 Эффект из Кузни» */
export const REGION_BEHAVIOR_TYPE = `${MODULE_ID}.recipe`;

/** Тип данных при перетаскивании рецепта из окна Кузни (на токен, лист, в конструктор) */
export const DRAG_RECIPE = "BurnForgeRecipe";
/** Тип данных при перетаскивании блока из палитры в конструктор */
export const DRAG_BLOCK = "BurnForgeBlock";

/** Папка пользовательской библиотеки в Data/ — общая для всех миров */
export const USER_DIR = MODULE_ID;
export const USER_FILE = "library.json";
export const USER_BACKUP = "library.backup.json";

/** Заводские рецепты лежат в самом модуле и только читаются */
export const FACTORY_PATH = `modules/${MODULE_ID}/data/factory.json`;
export const FACTORY_PREFIX = "factory-";

/** Откуда эффект попал на персонажа */
export const SOURCE = Object.freeze({
  TARGET: "target",
  REGION: "region",
  SPELL: "spell",
  BLESSING: "blessing"
});

/** Повторное наложение того же рецепта */
export const STACKING = Object.freeze({
  REFRESH: "refresh",
  STACK: "stack",
  IGNORE: "ignore"
});

/** Значения ActiveEffect#showIcon (CONST.ACTIVE_EFFECT_SHOW_ICON в v13+) */
export const SHOW_ICON = Object.freeze({ NEVER: 0, CONDITIONAL: 1, ALWAYS: 2 });

/** Единицы порогов стадий; переводятся в секунды игрового времени */
export const STAGE_UNITS = ["manual", "rounds", "minutes", "hours", "days"];
