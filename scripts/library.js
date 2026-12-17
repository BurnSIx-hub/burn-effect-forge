/**
 * 🔥 Кузня эффектов — библиотека рецептов.
 *
 * Два источника:
 *  - заводские — data/factory.json внутри модуля. Только читаются и
 *    обновляются вместе с модулем. Править — через «Копировать в свои».
 *  - свои — Data/burn-effect-forge/library.json. Вне папки модуля, потому
 *    что Foundry при обновлении удаляет папку модуля целиком. Один файл на
 *    все миры: рецепт, собранный в одном мире, виден и в остальных.
 *
 * Перед каждой записью прежняя версия файла сохраняется рядом как
 * library.backup.json — одна неудачная правка не стирает библиотеку.
 *
 * Библиотеку грузит только Мастер: игрокам она не нужна, эффекты на их
 * персонажах уже собраны.
 */

import {
  MODULE_ID, USER_DIR, USER_FILE, USER_BACKUP, FACTORY_PATH, FACTORY_PREFIX
} from "./constants.js";
import { normalizeRecipe, randomId } from "./compiler.js";

const loc = (key) => game.i18n.localize(key);
const FP = () => foundry.applications.apps.FilePicker.implementation;

const EMPTY = () => ({ version: 1, folders: [], recipes: [] });

/** Событие для окна Кузни и живого обновления */
export const LIBRARY_HOOK = `${MODULE_ID}.libraryChanged`;

/**
 * Ответ fetch → JSON. null — только «файла нет» (404); остальное бросает.
 * Без обращений к Foundry — проверяется в самопроверке.
 */
export async function readJsonResponse(res, path = "") {
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}`);
  return res.json();
}

/** Поставить задачу в очередь после предыдущей, чем бы та ни кончилась */
export function afterSettled(prev, task) {
  return Promise.resolve(prev).catch(() => {}).then(task);
}

export class Library {
  /** @type {{folders: object[], recipes: object[]}} */
  static #factory = EMPTY();
  static #user = EMPTY();
  static #loaded = false;
  static #saving = Promise.resolve();
  /**
   * Свою библиотеку не удалось прочитать (сбой сети или сервера, битый файл).
   * Пока так, запись запрещена: иначе пустая библиотека в памяти затёрла бы
   * настоящий файл на диске, а вслед за ним и резервную копию.
   */
  static #userBroken = false;

  static get loaded() {
    return this.#loaded;
  }

  /** Своя библиотека не прочиталась — правка закрыта до удачной загрузки */
  static get userBroken() {
    return this.#userBroken;
  }

  /* -------------------------------- Загрузка ------------------------------- */

  static async load() {
    this.#factory = await this.#loadFactory();
    this.#user = await this.#loadUser();
    this.#loaded = true;
    Hooks.callAll(LIBRARY_HOOK, { type: "load" });
  }

  /**
   * Прочитать JSON из Data. null — только если файла нет (404); любой другой
   * ответ, обрыв сети или битый JSON — ошибка: «нет файла» и «не прочиталось»
   * ведут к разным действиям.
   */
  static async #fetchJson(path) {
    const url = `${foundry.utils.getRoute(path)}?v=${Date.now()}`;
    const res = await fetch(url, { cache: "no-store" });
    return readJsonResponse(res, path);
  }

  static async #loadFactory() {
    try {
      const raw = (await this.#fetchJson(FACTORY_PATH)) ?? EMPTY();
      const lang = game.i18n.lang;
      // Заводские написаны по-русски; для других языков — поле с кодом языка, иначе en
      const tr = (obj) => lang === "ru" ? null : (obj?.[lang] ?? obj?.en ?? null);
      const folders = (raw.folders ?? []).map((f) => ({ ...f, name: tr(f)?.name ?? f.name, factory: true }));
      const recipes = (raw.recipes ?? []).map((r) => {
        const t = tr(r);
        const rec = normalizeRecipe({ ...r, name: t?.name ?? r.name, description: t?.description ?? r.description });
        if (t?.stages) rec.stages.forEach((s, i) => { if (t.stages[i]) s.name = t.stages[i]; });
        if (t?.hidden) {
          const h = rec.blocks.find((b) => b.type === "hidden");
          if (h) Object.assign(h.params, t.hidden);
        }
        rec.factory = true;
        return rec;
      });
      return { folders, recipes };
    } catch (err) {
      console.error(`${MODULE_ID} | не удалось прочитать заводские рецепты`, err);
      return EMPTY();
    }
  }

  static async #loadUser() {
    let raw;
    try {
      raw = await this.#fetchJson(`${USER_DIR}/${USER_FILE}`);
    } catch (err) {
      // Файл есть, но не прочитался: его не трогаем, правку закрываем
      console.error(`${MODULE_ID} | не удалось прочитать свою библиотеку`, err);
      ui.notifications.error(loc("BEF.Notify.LoadFailed"), { permanent: true });
      this.#userBroken = true;
      return EMPTY();
    }
    this.#userBroken = false;
    if (raw === null) {
      // Файла нет — первый запуск: заводим папку и пустую библиотеку
      try {
        await this.#ensureDir();
        await this.#write(USER_FILE, EMPTY());
      } catch (err) {
        console.error(`${MODULE_ID} | не удалось завести свою библиотеку`, err);
      }
      return EMPTY();
    }
    return {
      version: 1,
      folders: (raw.folders ?? []).map((f) => ({ id: f.id || randomId(), name: String(f.name ?? "") })),
      recipes: (raw.recipes ?? []).map(normalizeRecipe)
    };
  }

  /** Запись закрыта, пока своя библиотека не прочиталась */
  static #assertWritable() {
    if (!this.#userBroken) return;
    ui.notifications.error(loc("BEF.Notify.LoadFailed"));
    throw new Error("user library failed to load; writing is disabled");
  }

  static async #ensureDir() {
    try {
      await FP().createDirectory("data", USER_DIR, {});
    } catch (err) {
      // Папка уже есть — это не ошибка
      if (!/EEXIST|already exists/i.test(String(err?.message ?? err))) throw err;
    }
  }

  static async #write(fileName, data) {
    const file = new File([JSON.stringify(data, null, 2)], fileName, { type: "application/json" });
    // upload() не бросает: при ошибке отдаёт false, undefined или {} без path
    const res = await FP().upload("data", USER_DIR, file, {}, { notify: false });
    if (!res?.path) throw new Error(`upload failed: ${fileName}`);
  }

  /** Записать свою библиотеку; прежняя версия уходит в library.backup.json */
  static async #save() {
    this.#assertWritable();
    const snapshot = foundry.utils.deepClone(this.#user);
    // Записи идут цепочкой: две быстрые правки не перехлёстываются.
    // Ошибка одной записи не рвёт цепочку — следующая всё равно выполнится.
    this.#saving = afterSettled(this.#saving, async () => {
      try {
        const prev = await this.#fetchJson(`${USER_DIR}/${USER_FILE}`);
        if (prev) await this.#write(USER_BACKUP, prev);
        await this.#write(USER_FILE, snapshot);
      } catch (err) {
        console.error(`${MODULE_ID} | не удалось сохранить библиотеку`, err);
        ui.notifications.error(loc("BEF.Notify.SaveFailed"));
        throw err;
      }
    });
    return this.#saving;
  }

  /* --------------------------------- Чтение -------------------------------- */

  static isFactory(id) {
    return typeof id === "string" && id.startsWith(FACTORY_PREFIX);
  }

  /** Рецепт по id (заводской или свой) */
  static get(id) {
    if (!id) return null;
    return this.#factory.recipes.find((r) => r.id === id)
      ?? this.#user.recipes.find((r) => r.id === id)
      ?? null;
  }

  static get resolve() {
    return (id) => this.get(id);
  }

  static all() {
    return [...this.#factory.recipes, ...this.#user.recipes];
  }

  static factoryFolders() {
    return this.#factory.folders;
  }

  static userFolders() {
    return this.#user.folders;
  }

  static folderName(id) {
    return [...this.#factory.folders, ...this.#user.folders].find((f) => f.id === id)?.name ?? "";
  }

  /** Дерево для окна: папки с рецептами, отдельно заводские и свои */
  static tree() {
    const sortByName = (a, b) => a.name.localeCompare(b.name, game.i18n.lang);
    const build = (folders, recipes, factory) => {
      const out = folders.map((f) => ({
        ...f, factory,
        recipes: recipes.filter((r) => r.folder === f.id).sort(sortByName)
      })).sort(sortByName);
      const loose = recipes.filter((r) => !folders.some((f) => f.id === r.folder)).sort(sortByName);
      return { folders: out, loose };
    };
    return {
      factory: build(this.#factory.folders, this.#factory.recipes, true),
      user: build(this.#user.folders, this.#user.recipes, false)
    };
  }

  /** Варианты для списка выбора: «Папка › Рецепт» */
  static choices() {
    const out = { "": loc("BEF.Choice.PickRecipe") };
    const add = (r) => {
      const folder = this.folderName(r.folder);
      out[r.id] = folder ? `${folder} › ${r.name}` : r.name;
    };
    [...this.#user.recipes, ...this.#factory.recipes].forEach(add);
    return out;
  }

  /* --------------------------------- Правка -------------------------------- */

  static #changed(type, id) {
    Hooks.callAll(LIBRARY_HOOK, { type, id });
  }

  /** Сохранить свой рецепт (новый или изменённый) */
  static async saveRecipe(recipe) {
    this.#assertWritable();
    if (this.isFactory(recipe.id)) throw new Error("factory recipes are read-only");
    const rec = normalizeRecipe({ ...recipe, updated: Date.now() });
    const i = this.#user.recipes.findIndex((r) => r.id === rec.id);
    if (i >= 0) this.#user.recipes[i] = rec;
    else this.#user.recipes.push(rec);
    await this.#save();
    this.#changed("recipe", rec.id);
    return rec;
  }

  static async deleteRecipe(id) {
    this.#assertWritable();
    if (this.isFactory(id)) return;
    this.#user.recipes = this.#user.recipes.filter((r) => r.id !== id);
    await this.#save();
    this.#changed("delete", id);
  }

  /** Копия рецепта в свою библиотеку (так правят заводские) */
  static async duplicate(id, folder = undefined) {
    const src = this.get(id);
    if (!src) return null;
    const copy = foundry.utils.deepClone(src);
    delete copy.factory;
    copy.id = randomId();
    copy.name = `${src.name} (${loc("BEF.Recipe.CopySuffix")})`;
    copy.folder = folder !== undefined ? folder
      : (this.#user.folders.some((f) => f.id === src.folder) ? src.folder : null);
    return this.saveRecipe(copy);
  }

  static async moveRecipe(id, folder) {
    this.#assertWritable();
    const r = this.#user.recipes.find((x) => x.id === id);
    if (!r || r.folder === folder) return;
    r.folder = folder;
    await this.#save();
    this.#changed("move", id);
  }

  static async createFolder(name) {
    this.#assertWritable();
    const folder = { id: randomId(), name: name?.trim() || loc("BEF.Folder.New") };
    this.#user.folders.push(folder);
    await this.#save();
    this.#changed("folder", folder.id);
    return folder;
  }

  static async renameFolder(id, name) {
    this.#assertWritable();
    const f = this.#user.folders.find((x) => x.id === id);
    if (!f || !name?.trim()) return;
    f.name = name.trim();
    await this.#save();
    this.#changed("folder", id);
  }

  /** Удалить папку; её рецепты не пропадают, а уходят в корень */
  static async deleteFolder(id) {
    this.#assertWritable();
    this.#user.folders = this.#user.folders.filter((f) => f.id !== id);
    for (const r of this.#user.recipes) if (r.folder === id) r.folder = null;
    await this.#save();
    this.#changed("folder", id);
  }

  /* ----------------------------- Обмен файлами ----------------------------- */

  /** Выгрузить свои рецепты (или одну папку) в JSON для другого Мастера */
  static exportData(folderId = null) {
    const recipes = folderId ? this.#user.recipes.filter((r) => r.folder === folderId) : this.#user.recipes;
    const folders = folderId ? this.#user.folders.filter((f) => f.id === folderId) : this.#user.folders;
    return { module: MODULE_ID, version: 1, folders, recipes };
  }

  /** Принять выгрузку: рецепты с теми же id заменяются, новые добавляются */
  static async importData(data) {
    this.#assertWritable();
    if (!data || !Array.isArray(data.recipes)) throw new Error(loc("BEF.Notify.ImportBad"));
    for (const f of data.folders ?? []) {
      if (!f?.id || this.#user.folders.some((x) => x.id === f.id)) continue;
      this.#user.folders.push({ id: f.id, name: String(f.name ?? "") });
    }
    let count = 0;
    for (const raw of data.recipes) {
      if (this.isFactory(raw?.id)) continue;
      const rec = normalizeRecipe(raw);
      const i = this.#user.recipes.findIndex((r) => r.id === rec.id);
      if (i >= 0) this.#user.recipes[i] = rec;
      else this.#user.recipes.push(rec);
      count++;
    }
    await this.#save();
    this.#changed("import");
    return count;
  }
}
