/**
 * 🔥 Кузня эффектов — окно Кузни (ApplicationV2 + Handlebars).
 *
 * Слева библиотека: свои папки и рецепты, ниже заводские (только чтение).
 * В середине конструктор выбранного рецепта: имя, значок, описание,
 * вкладки стадий и поле, куда перетаскиваются блоки. Справа палитра
 * блоков по категориям; туда же попадают готовые рецепты библиотеки —
 * их можно вложить в новый целиком.
 *
 * Правка идёт в черновике: в библиотеку и на персонажей она попадает
 * по кнопке «Сохранить». Сохранение запускает живое обновление копий.
 *
 * Вторая вкладка — «Наложенное»: что висит на персонажах сцены и
 * игроков, с настоящими именами скрытых проклятий и кнопками стадий.
 */

import { MODULE_ID, DRAG_BLOCK, DRAG_RECIPE, STAGE_UNITS } from "./constants.js";
import {
  BLOCKS, CATEGORIES, NESTED_BLOCK, getBlock, isRuleBlock, withDefaults, missingModules
} from "./blocks.js";
import { normalizeRecipe, randomId, compileRecipe, stageLabel } from "./compiler.js";
import { Library, LIBRARY_HOOK } from "./library.js";
import { syncAll, setStage, flagsOf } from "./applier.js";
import { placeRegion, placementRecipe, onPlacementChange } from "./region-placer.js";
import {
  pickTokens, applyToTokens, removeFromTokens, createSpellItem, grantBlessing, revokeBlessing, appliedOverview
} from "./delivery.js";

const { ApplicationV2, HandlebarsApplicationMixin, DialogV2 } = foundry.applications.api;
const loc = (key) => game.i18n.localize(key);
const fmt = (key, data) => game.i18n.format(key, data);
const esc = (s) => foundry.utils.escapeHTML(String(s ?? ""));

/** Перетаскивание блока внутри поля рецепта (смена порядка) */
const DRAG_CHIP = "BurnForgeChip";

export class ForgeApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static #instance = null;

  static DEFAULT_OPTIONS = {
    id: "burn-effect-forge",
    classes: ["bef-app"],
    window: { title: "BEF.Title", icon: "fa-solid fa-hammer", resizable: true },
    position: { width: 1180, height: 780 },
    actions: {
      switchTab: ForgeApp.#onSwitchTab,
      selectRecipe: ForgeApp.#onSelectRecipe,
      toggleFolder: ForgeApp.#onToggleFolder,
      newRecipe: ForgeApp.#onNewRecipe,
      newFolder: ForgeApp.#onNewFolder,
      renameFolder: ForgeApp.#onRenameFolder,
      deleteFolder: ForgeApp.#onDeleteFolder,
      saveRecipe: ForgeApp.#onSaveRecipe,
      revertRecipe: ForgeApp.#onRevertRecipe,
      duplicateRecipe: ForgeApp.#onDuplicateRecipe,
      deleteRecipe: ForgeApp.#onDeleteRecipe,
      pickImage: ForgeApp.#onPickImage,
      selectStage: ForgeApp.#onSelectStage,
      addStage: ForgeApp.#onAddStage,
      removeStage: ForgeApp.#onRemoveStage,
      addBlock: ForgeApp.#onAddBlock,
      removeBlock: ForgeApp.#onRemoveBlock,
      togglePalette: ForgeApp.#onTogglePalette,
      toggleCategory: ForgeApp.#onToggleCategory,
      applyTargets: ForgeApp.#onApplyTargets,
      applyTargetsSave: ForgeApp.#onApplyTargetsSave,
      removeTargets: ForgeApp.#onRemoveTargets,
      makeSpell: ForgeApp.#onMakeSpell,
      grantBlessing: ForgeApp.#onGrantBlessing,
      revokeBlessing: ForgeApp.#onRevokeBlessing,
      exportLibrary: ForgeApp.#onExport,
      importLibrary: ForgeApp.#onImport,
      appliedStage: ForgeApp.#onAppliedStage,
      appliedRemove: ForgeApp.#onAppliedRemove,
      appliedOpen: ForgeApp.#onAppliedOpen,
      appliedRecipe: ForgeApp.#onAppliedRecipe,
      placeRegion: ForgeApp.#onPlaceRegion
    }
  };

  static PARTS = {
    main: {
      template: "modules/burn-effect-forge/templates/forge.hbs",
      scrollable: [".bef-library-list", ".bef-editor-body", ".bef-palette-list", ".bef-applied-list"]
    }
  };

  /* ------------------------------- Состояние ------------------------------- */

  #tab = "forge";
  /** Черновик выбранного рецепта */
  #draft = null;
  #dirty = false;
  /** Рецепт ещё ни разу не сохранён */
  #isNew = false;
  #stage = 0;
  #paletteOpen = true;
  #collapsedFolders = new Set();
  #collapsedCats = new Set();
  #search = "";

  /* -------------------------------- Открытие ------------------------------- */

  /** Открыть окно; с recipeId — сразу на этом рецепте */
  static async open(recipeId = null) {
    if (!game.user.isGM) return null;
    // Своя библиотека не прочиталась в прошлый раз — попробовать снова
    if (!Library.loaded || Library.userBroken) await Library.load();
    this.#instance ??= new ForgeApp();
    const app = this.#instance;
    if (recipeId && Library.get(recipeId)) app.#select(recipeId);
    await app.render({ force: true });
    return app;
  }

  static get instance() {
    return this.#instance;
  }

  /** Перерисовать вкладку «Наложенное», если она открыта (с задержкой) */
  static refreshApplied = foundry.utils.debounce(() => {
    const app = ForgeApp.#instance;
    if (app?.rendered && app.#tab === "applied") app.render();
  }, 150);

  /** Библиотека поменялась (другое окно, импорт) */
  static onLibraryChanged() {
    const app = ForgeApp.#instance;
    if (!app?.rendered) return;
    // Выбранный рецепт удалили — черновик закрываем, если он не правится
    if (app.#draft && !app.#dirty && !app.#isNew && !Library.get(app.#draft.id)) app.#draft = null;
    app.render();
  }

  /** Регион нарисован или ожидание снято — вернуть окно и кнопку */
  static async onPlacementChanged() {
    const app = ForgeApp.#instance;
    if (!app?.rendered) return;
    if (!placementRecipe() && app.minimized) await app.maximize();
    app.render();
  }

  async close(options = {}) {
    if (this.#dirty && !options.force) {
      const ok = await DialogV2.confirm({
        window: { title: loc("BEF.Title") },
        content: `<p>${loc("BEF.Confirm.DiscardClose")}</p>`
      });
      if (!ok) return this;
      this.#dirty = false;
    }
    return super.close(options);
  }

  /* --------------------------------- Данные -------------------------------- */

  get #readonly() {
    return !!this.#draft && Library.isFactory(this.#draft.id);
  }

  /** Сохранён и не изменён — можно выдавать */
  get #deliverable() {
    return !!this.#draft && !this.#dirty && !!Library.get(this.#draft.id);
  }

  #resolveForDraft = (id) => (this.#draft && id === this.#draft.id ? this.#draft : Library.get(id));

  #select(recipeId) {
    const r = Library.get(recipeId);
    if (!r) return;
    this.#draft = foundry.utils.deepClone(r);
    this.#dirty = false;
    this.#isNew = false;
    this.#stage = 0;
  }

  /** Массив блоков текущей вкладки (основа или стадия) */
  #stageBlocks() {
    if (!this.#draft) return [];
    if (this.#stage === 0) return this.#draft.blocks;
    return this.#draft.stages[this.#stage - 1]?.blocks ?? this.#draft.blocks;
  }

  async _prepareContext(_options) {
    const ctx = {
      tab: this.#tab,
      isForge: this.#tab === "forge",
      paletteOpen: this.#paletteOpen
    };
    if (this.#tab === "applied") {
      ctx.applied = appliedOverview();
      return ctx;
    }
    ctx.library = this.#libraryContext();
    ctx.palette = this.#paletteContext();
    ctx.search = this.#search;
    if (this.#draft) ctx.editor = this.#editorContext();
    return ctx;
  }

  #libraryContext() {
    const tree = Library.tree();
    const selected = this.#draft?.id;
    const decorateRecipe = (r) => ({
      id: r.id, name: r.name, img: r.img, factory: !!r.factory,
      selected: r.id === selected,
      stages: r.stages.length ? r.stages.length + 1 : 0
    });
    const decorate = (group) => ({
      folders: group.folders.map((f) => ({
        id: f.id, name: f.name, factory: !!f.factory,
        collapsed: this.#collapsedFolders.has(f.id),
        recipes: f.recipes.map(decorateRecipe)
      })),
      loose: group.loose.map(decorateRecipe)
    });
    const user = decorate(tree.user);
    // Новый ещё не сохранённый рецепт виден в списке — в той папке, куда ляжет
    if (this.#isNew) {
      const row = { id: this.#draft.id, name: this.#draft.name, img: this.#draft.img, selected: true, unsaved: true };
      const folder = user.folders.find((f) => f.id === this.#draft.folder);
      if (folder) {
        folder.recipes.push(row);
        folder.collapsed = false;
      } else user.loose.push(row);
    }
    return {
      user,
      factory: decorate(tree.factory),
      userEmpty: !user.folders.length && !user.loose.length
    };
  }

  #paletteContext() {
    const inBase = this.#stage === 0;
    const base = this.#draft?.blocks ?? [];
    const cats = CATEGORIES.map((c) => {
      const blocks = Object.values(BLOCKS).filter((b) => b.category === c.id).map((def) => {
        const label = loc(`BEF.Block.${def.id}.Label`);
        const missing = missingModules(def);
        let disabled = "";
        if (!inBase && c.rule) disabled = loc("BEF.Palette.RuleOnlyBase");
        else if (def.single && base.some((b) => b.type === def.id)) disabled = loc("BEF.Palette.AlreadyUsed");
        return {
          type: def.id, label, icon: def.icon,
          hint: loc(`BEF.Block.${def.id}.Hint`),
          needs: missing.length ? fmt("BEF.Palette.Needs", { modules: missing.join(", ") }) : "",
          disabled,
          search: label.toLowerCase()
        };
      });
      return { id: c.id, icon: c.icon, label: loc(`BEF.Category.${c.id}`), rule: !!c.rule,
        collapsed: this.#collapsedCats.has(c.id), blocks };
    });

    // Готовые рецепты — вложить целиком
    const recipes = Library.all()
      .filter((r) => r.id !== this.#draft?.id)
      .sort((a, b) => a.name.localeCompare(b.name, game.i18n.lang))
      .map((r) => ({
        type: NESTED_BLOCK, recipeId: r.id, label: r.name, img: r.img,
        hint: loc("BEF.Palette.NestHint"), search: r.name.toLowerCase(), disabled: ""
      }));
    cats.push({
      id: "recipes", icon: "fa-solid fa-cubes", label: loc("BEF.Category.recipes"),
      collapsed: this.#collapsedCats.has("recipes"), blocks: recipes, isRecipes: true
    });
    return cats;
  }

  #paramView(def, block) {
    const params = withDefaults(def, block.params);
    return (def.params ?? []).map((p) => {
      const value = params[p.key];
      const view = { key: p.key, type: p.type, value, label: loc(`BEF.Param.${p.key}`) };
      if (p.showIf && Object.entries(p.showIf).some(([k, v]) => params[k] !== v)) view.hidden = true;
      if (p.type === "select") {
        const choices = (typeof p.choices === "function" ? p.choices() : p.choices) ?? {};
        view.isSelect = true;
        view.options = Object.entries(choices).map(([v, l]) => ({ value: v, label: l, selected: String(v) === String(value) }));
        if (value !== undefined && !(value in choices)) view.options.unshift({ value, label: String(value), selected: true });
      } else if (p.type === "bool") view.isBool = true;
      else if (p.type === "textarea") view.isTextarea = true;
      else view.inputType = p.type === "number" ? "number" : "text";
      return view;
    });
  }

  #blockView(block) {
    if (block.type === NESTED_BLOCK) {
      const nested = Library.get(block.params?.recipeId);
      return {
        uid: block.uid, nested: true, icon: "fa-solid fa-cubes",
        label: nested?.name ?? fmt("BEF.Choice.MissingRecipe", { id: block.params?.recipeId ?? "?" }),
        img: nested?.img, broken: !nested,
        hint: loc("BEF.Block.recipe.Hint")
      };
    }
    const def = getBlock(block.type);
    if (!def) {
      return { uid: block.uid, label: fmt("BEF.Warn.UnknownBlock", { type: block.type }), broken: true, icon: "fa-solid fa-question" };
    }
    const missing = missingModules(def);
    return {
      uid: block.uid, type: def.id, icon: def.icon,
      label: loc(`BEF.Block.${def.id}.Label`),
      hint: loc(`BEF.Block.${def.id}.Hint`),
      rule: isRuleBlock(def.id),
      needs: missing.length ? fmt("BEF.Palette.Needs", { modules: missing.join(", ") }) : "",
      params: this.#paramView(def, block)
    };
  }

  #editorContext() {
    const d = this.#draft;
    const stages = [{ index: 0, label: loc("BEF.Stage.Base"), active: this.#stage === 0 }];
    d.stages.forEach((s, i) => stages.push({ index: i + 1, label: stageLabel(d, i + 1), active: this.#stage === i + 1 }));

    let stageSettings = null;
    if (this.#stage > 0) {
      const s = d.stages[this.#stage - 1];
      stageSettings = {
        name: s.name,
        value: s.after.value,
        units: STAGE_UNITS.map((u) => ({ value: u, label: loc(`BEF.Stage.Units.${u}`), selected: u === s.after.units })),
        manual: s.after.units === "manual"
      };
    }

    const folders = [{ value: "", label: loc("BEF.Folder.None"), selected: !d.folder }];
    for (const f of Library.userFolders()) folders.push({ value: f.id, label: f.name, selected: f.id === d.folder });

    return {
      draft: d,
      readonly: this.#readonly,
      dirty: this.#dirty,
      isNew: this.#isNew,
      deliverable: this.#deliverable,
      regionArmed: placementRecipe() === d.id,
      folders,
      folderName: Library.folderName(d.folder),
      stages,
      stage: this.#stage,
      stageSettings,
      blocks: this.#stageBlocks().map((b) => this.#blockView(b)),
      preview: this.#previewHtml()
    };
  }

  /** Итог сборки на текущей стадии: что получит персонаж */
  #previewHtml() {
    const d = this.#draft;
    if (!d) return "";
    const compiled = compileRecipe(d, { stage: this.#stage, resolve: this.#resolveForDraft });
    const lines = compiled.summary.filter(Boolean).map((l) => `<li>${esc(l)}</li>`).join("");
    const hidden = compiled.rules.hidden;
    const rules = [];
    rules.push(compiled.rules.duration
      ? fmt("BEF.Preview.Duration", { value: compiled.rules.duration.value, units: loc(`BEF.Choice.Units.${compiled.rules.duration.units}`) })
      : loc("BEF.Preview.Permanent"));
    rules.push(fmt("BEF.Preview.Stacking", { mode: loc(`BEF.Choice.Stacking.${compiled.rules.stacking}`) }));
    if (hidden) rules.push(fmt("BEF.Preview.Hidden", { name: esc(hidden.name || d.name) }));
    const warnings = compiled.warnings.map((w) => `<li>${esc(w)}</li>`).join("");
    return `
      <h4>${esc(fmt("BEF.Preview.Title", { stage: stageLabel(d, this.#stage) }))}</h4>
      ${lines ? `<ul class="bef-preview-lines">${lines}</ul>` : `<p class="bef-muted">${loc("BEF.Preview.Empty")}</p>`}
      <p class="bef-preview-rules">${rules.map(esc).join(" · ")}</p>
      ${warnings ? `<ul class="bef-preview-warn">${warnings}</ul>` : ""}`;
  }

  /* -------------------------------- Отрисовка ------------------------------ */

  async _onRender(context, options) {
    await super._onRender(context, options);
    const root = this.element;

    // Поля рецепта и стадии
    root.querySelectorAll("[data-field]").forEach((el) => {
      el.addEventListener("change", (ev) => this.#onFieldChange(ev));
      if (el.tagName !== "SELECT") el.addEventListener("input", (ev) => this.#onFieldChange(ev, { live: true }));
    });

    // Настройки блоков
    root.querySelectorAll(".bef-block [data-param]").forEach((el) => {
      el.addEventListener("change", (ev) => this.#onParamChange(ev));
    });

    // Поиск по палитре — без перерисовки
    const search = root.querySelector(".bef-search");
    search?.addEventListener("input", (ev) => {
      this.#search = ev.target.value;
      this.#applySearch();
    });
    this.#applySearch();

    // Перетаскивание
    root.querySelectorAll("[data-drag]").forEach((el) => {
      el.addEventListener("dragstart", (ev) => this.#onDragStart(ev));
    });
    const zone = root.querySelector(".bef-blocks");
    if (zone) {
      zone.addEventListener("dragover", (ev) => {
        ev.preventDefault();
        zone.classList.add("drag-over");
      });
      zone.addEventListener("dragleave", () => zone.classList.remove("drag-over"));
      zone.addEventListener("drop", (ev) => this.#onDropBlocks(ev));
    }
    root.querySelectorAll("[data-drop-folder]").forEach((el) => {
      el.addEventListener("dragover", (ev) => {
        ev.preventDefault();
        el.classList.add("drag-over");
      });
      el.addEventListener("dragleave", () => el.classList.remove("drag-over"));
      el.addEventListener("drop", (ev) => this.#onDropFolder(ev, el.dataset.dropFolder || null));
    });
  }

  #applySearch() {
    const q = this.#search.trim().toLowerCase();
    const root = this.element;
    root.querySelectorAll(".bef-pal-item").forEach((li) => {
      li.hidden = !!q && !li.dataset.search?.includes(q);
    });
    root.querySelectorAll(".bef-cat").forEach((cat) => {
      const any = [...cat.querySelectorAll(".bef-pal-item")].some((li) => !li.hidden);
      cat.classList.toggle("search-empty", !!q && !any);
      cat.classList.toggle("search-open", !!q && any);
    });
  }

  #markDirty() {
    this.#dirty = true;
    const root = this.element;
    root?.querySelector(".bef-save")?.classList.add("dirty");
    root?.querySelectorAll(".bef-deliver button").forEach((b) => { b.disabled = true; });
    root?.querySelector(".bef-deliver")?.classList.add("locked");
  }

  #refreshPreview() {
    const el = this.element?.querySelector(".bef-preview");
    if (el) el.innerHTML = this.#previewHtml();
  }

  #onFieldChange(ev, { live = false } = {}) {
    if (!this.#draft || this.#readonly) return;
    const el = ev.currentTarget;
    const field = el.dataset.field;
    const d = this.#draft;
    const stage = this.#stage > 0 ? d.stages[this.#stage - 1] : null;
    switch (field) {
      case "name": d.name = el.value; break;
      case "description": d.description = el.value; break;
      case "folder": d.folder = el.value || null; break;
      case "stageName": if (stage) stage.name = el.value; break;
      case "stageValue": if (stage) stage.after.value = Math.max(0, Number(el.value) || 0); break;
      case "stageUnits": if (stage) stage.after.units = el.value; break;
      default: return;
    }
    this.#markDirty();
    if (live) return this.#refreshPreview();
    // Вкладки стадий подписаны именами — их видно сразу
    if (["stageName", "stageUnits"].includes(field)) this.render();
    else this.#refreshPreview();
  }

  #onParamChange(ev) {
    if (!this.#draft || this.#readonly) return;
    const el = ev.currentTarget;
    const uid = el.closest(".bef-block")?.dataset.uid;
    const block = this.#stageBlocks().find((b) => b.uid === uid);
    const def = getBlock(block?.type);
    if (!block || !def) return;
    const p = def.params.find((x) => x.key === el.dataset.param);
    if (!p) return;
    let value;
    if (p.type === "bool") value = el.checked;
    else if (p.type === "number") value = Number(el.value) || 0;
    else value = el.value;
    block.params[p.key] = value;
    this.#markDirty();
    // От выбора зависят другие поля блока (например, «своё заклинание»)
    if (def.params.some((x) => x.showIf && p.key in x.showIf)) this.render();
    else this.#refreshPreview();
  }

  /* ----------------------------- Перетаскивание ---------------------------- */

  #onDragStart(ev) {
    const el = ev.currentTarget;
    let data;
    switch (el.dataset.drag) {
      case "block": data = { type: DRAG_BLOCK, blockType: el.dataset.blockType }; break;
      case "recipe": data = { type: DRAG_RECIPE, recipeId: el.dataset.recipeId }; break;
      case "chip": data = { type: DRAG_CHIP, uid: el.dataset.uid }; break;
      default: return;
    }
    if (el.classList.contains("disabled")) return ev.preventDefault();
    ev.dataTransfer.setData("text/plain", JSON.stringify(data));
    ev.dataTransfer.effectAllowed = "copyMove";
  }

  #readDrop(ev) {
    try {
      return JSON.parse(ev.dataTransfer.getData("text/plain"));
    } catch {
      return null;
    }
  }

  async #onDropBlocks(ev) {
    ev.preventDefault();
    ev.currentTarget.classList.remove("drag-over");
    const data = this.#readDrop(ev);
    if (!data || !this.#draft || this.#readonly) return;
    const before = ev.target.closest(".bef-block")?.dataset.uid ?? null;
    if (data.type === DRAG_BLOCK) this.#addBlock(data.blockType, { before });
    else if (data.type === DRAG_RECIPE) this.#addBlock(NESTED_BLOCK, { recipeId: data.recipeId, before });
    else if (data.type === DRAG_CHIP) this.#moveBlock(data.uid, before);
  }

  async #onDropFolder(ev, folderId) {
    ev.preventDefault();
    ev.currentTarget.classList.remove("drag-over");
    const data = this.#readDrop(ev);
    if (data?.type !== DRAG_RECIPE || Library.isFactory(data.recipeId)) return;
    if (this.#draft?.id === data.recipeId) {
      this.#draft.folder = folderId;
      if (this.#isNew) return this.render();
    }
    await Library.moveRecipe(data.recipeId, folderId);
  }

  #addBlock(type, { recipeId = null, before = null } = {}) {
    if (!this.#draft || this.#readonly) return;
    const list = this.#stageBlocks();
    let block;
    if (type === NESTED_BLOCK) {
      if (!recipeId || recipeId === this.#draft.id) return ui.notifications.warn(loc("BEF.Notify.NestSelf"));
      block = { uid: randomId(), type, params: { recipeId } };
    } else {
      const def = getBlock(type);
      if (!def) return;
      if (isRuleBlock(type) && this.#stage > 0) return ui.notifications.warn(loc("BEF.Palette.RuleOnlyBase"));
      if (def.single && this.#draft.blocks.some((b) => b.type === type)) {
        return ui.notifications.warn(loc("BEF.Palette.AlreadyUsed"));
      }
      block = { uid: randomId(), type, params: withDefaults(def, {}) };
    }
    const i = before ? list.findIndex((b) => b.uid === before) : -1;
    if (i >= 0) list.splice(i, 0, block);
    else list.push(block);
    this.#dirty = true;
    this.render();
  }

  #moveBlock(uid, before) {
    const list = this.#stageBlocks();
    const from = list.findIndex((b) => b.uid === uid);
    if (from < 0 || uid === before) return;
    const [block] = list.splice(from, 1);
    const to = before ? list.findIndex((b) => b.uid === before) : -1;
    if (to >= 0) list.splice(to, 0, block);
    else list.push(block);
    this.#dirty = true;
    this.render();
  }

  /* -------------------------------- Действия ------------------------------- */

  /** Перед уходом с изменённого черновика — спросить */
  async #confirmLeave() {
    if (!this.#dirty) return true;
    const ok = await DialogV2.confirm({
      window: { title: loc("BEF.Title") },
      content: `<p>${loc("BEF.Confirm.Discard")}</p>`
    });
    if (ok) this.#dirty = false;
    return ok;
  }

  static #onSwitchTab(_ev, target) {
    this.#tab = target.dataset.tab;
    this.render();
  }

  static async #onSelectRecipe(_ev, target) {
    const id = target.dataset.recipeId;
    if (id === this.#draft?.id) return;
    if (!(await this.#confirmLeave())) return;
    this.#select(id);
    this.render();
  }

  static #onToggleFolder(_ev, target) {
    const id = target.closest("[data-folder-id]")?.dataset.folderId;
    if (!id) return;
    if (this.#collapsedFolders.has(id)) this.#collapsedFolders.delete(id);
    else this.#collapsedFolders.add(id);
    this.render();
  }

  static async #onNewRecipe(_ev, target) {
    if (!(await this.#confirmLeave())) return;
    const folder = target.closest("[data-folder-id]")?.dataset.folderId ?? null;
    this.#draft = normalizeRecipe({ name: loc("BEF.Recipe.New"), folder: Library.isFactory(folder) ? null : folder });
    this.#isNew = true;
    this.#dirty = true;
    this.#stage = 0;
    this.render();
  }

  static async #onNewFolder() {
    const name = await promptText(loc("BEF.Folder.New"), loc("BEF.Folder.Name"), loc("BEF.Folder.New"));
    if (name) await Library.createFolder(name);
  }

  static async #onRenameFolder(_ev, target) {
    const id = target.closest("[data-folder-id]")?.dataset.folderId;
    const current = Library.folderName(id);
    const name = await promptText(loc("BEF.Folder.Rename"), loc("BEF.Folder.Name"), current);
    if (name) await Library.renameFolder(id, name);
  }

  static async #onDeleteFolder(_ev, target) {
    const id = target.closest("[data-folder-id]")?.dataset.folderId;
    const ok = await DialogV2.confirm({
      window: { title: loc("BEF.Folder.Delete") },
      content: `<p>${fmt("BEF.Confirm.DeleteFolder", { name: esc(Library.folderName(id)) })}</p>`
    });
    if (ok) await Library.deleteFolder(id);
  }

  static async #onSaveRecipe() {
    if (!this.#draft || this.#readonly) return;
    const saved = await Library.saveRecipe(this.#draft);
    this.#draft = foundry.utils.deepClone(saved);
    this.#dirty = false;
    this.#isNew = false;
    const n = await syncAll();
    ui.notifications.info(n ? fmt("BEF.Notify.SavedSynced", { name: saved.name, count: n }) : fmt("BEF.Notify.Saved", { name: saved.name }));
    this.render();
  }

  static async #onRevertRecipe() {
    if (!this.#draft) return;
    if (this.#isNew) {
      this.#draft = null;
      this.#isNew = false;
      this.#dirty = false;
    } else this.#select(this.#draft.id);
    this.render();
  }

  static async #onDuplicateRecipe() {
    if (!this.#draft) return;
    if (!(await this.#confirmLeave())) return;
    const src = Library.get(this.#draft.id) ?? this.#draft;
    const copy = await Library.duplicate(src.id);
    if (!copy) return;
    this.#select(copy.id);
    ui.notifications.info(fmt("BEF.Notify.Copied", { name: copy.name }));
    this.render();
  }

  static async #onDeleteRecipe() {
    if (!this.#draft || this.#readonly) return;
    if (this.#isNew) return ForgeApp.#onRevertRecipe.call(this);
    const ok = await DialogV2.confirm({
      window: { title: loc("BEF.Recipe.Delete") },
      content: `<p>${fmt("BEF.Confirm.DeleteRecipe", { name: esc(this.#draft.name) })}</p>`
    });
    if (!ok) return;
    const id = this.#draft.id;
    this.#draft = null;
    this.#dirty = false;
    await Library.deleteRecipe(id);
  }

  static #onPickImage() {
    if (!this.#draft || this.#readonly) return;
    const FP = foundry.applications.apps.FilePicker.implementation;
    new FP({
      type: "image",
      current: this.#draft.img,
      callback: (path) => {
        this.#draft.img = path;
        this.#dirty = true;
        this.render();
      }
    }).render({ force: true });
  }

  static #onSelectStage(_ev, target) {
    this.#stage = Number(target.dataset.stage) || 0;
    this.render();
  }

  static #onAddStage() {
    if (!this.#draft || this.#readonly) return;
    this.#draft.stages.push({ uid: randomId(), name: "", after: { value: 1, units: "days" }, blocks: [] });
    this.#stage = this.#draft.stages.length;
    this.#dirty = true;
    this.render();
  }

  static async #onRemoveStage() {
    if (!this.#draft || this.#readonly || this.#stage === 0) return;
    const st = this.#draft.stages[this.#stage - 1];
    if (st.blocks.length) {
      const ok = await DialogV2.confirm({
        window: { title: loc("BEF.Stage.Remove") },
        content: `<p>${fmt("BEF.Confirm.DeleteStage", { name: esc(stageLabel(this.#draft, this.#stage)) })}</p>`
      });
      if (!ok) return;
    }
    this.#draft.stages.splice(this.#stage - 1, 1);
    this.#stage = Math.min(this.#stage, this.#draft.stages.length);
    this.#dirty = true;
    this.render();
  }

  static #onAddBlock(_ev, target) {
    if (target.classList.contains("disabled")) return;
    const type = target.dataset.blockType;
    this.#addBlock(type, { recipeId: target.dataset.recipeId ?? null });
  }

  static #onRemoveBlock(_ev, target) {
    if (this.#readonly) return;
    const uid = target.closest(".bef-block")?.dataset.uid;
    const list = this.#stageBlocks();
    const i = list.findIndex((b) => b.uid === uid);
    if (i < 0) return;
    list.splice(i, 1);
    this.#dirty = true;
    this.render();
  }

  static #onTogglePalette() {
    this.#paletteOpen = !this.#paletteOpen;
    this.render();
  }

  static #onToggleCategory(_ev, target) {
    const id = target.closest("[data-category]")?.dataset.category;
    if (!id) return;
    if (this.#collapsedCats.has(id)) this.#collapsedCats.delete(id);
    else this.#collapsedCats.add(id);
    this.render();
  }

  /* --------------------------------- Выдача -------------------------------- */

  #needTokens() {
    const tokens = pickTokens();
    if (!tokens.length) ui.notifications.warn(loc("BEF.Notify.NoTokens"));
    return tokens;
  }

  static async #onApplyTargets() {
    if (!this.#deliverable) return;
    const tokens = this.#needTokens();
    if (tokens.length) await applyToTokens(this.#draft.id, tokens);
  }

  static async #onApplyTargetsSave() {
    if (!this.#deliverable) return;
    const tokens = this.#needTokens();
    if (!tokens.length) return;
    const save = await saveDialog();
    if (save) await applyToTokens(this.#draft.id, tokens, save);
  }

  static async #onRemoveTargets() {
    if (!this.#draft) return;
    const tokens = this.#needTokens();
    if (!tokens.length) return;
    const n = await removeFromTokens(this.#draft.id, tokens);
    ui.notifications.info(fmt("BEF.Notify.Removed", { count: n }));
  }

  static async #onMakeSpell() {
    if (!this.#deliverable) return;
    const opts = await spellDialog(this.#draft);
    if (!opts) return;
    const actors = opts.toTokens ? [...new Set(pickTokens().map((t) => t.actor).filter(Boolean))] : [];
    if (opts.toTokens && !actors.length) return ui.notifications.warn(loc("BEF.Notify.NoTokens"));
    const items = await createSpellItem(this.#draft.id, { ...opts, actors });
    if (!items.length) return;
    ui.notifications.info(actors.length
      ? fmt("BEF.Notify.SpellGiven", { name: items[0].name, count: actors.length })
      : fmt("BEF.Notify.SpellCreated", { name: items[0].name }));
    if (!actors.length) items[0].sheet?.render(true);
  }

  static async #onGrantBlessing() {
    if (!this.#deliverable) return;
    const actors = [...new Set(pickTokens().map((t) => t.actor).filter(Boolean))];
    if (!actors.length) {
      const ok = await DialogV2.confirm({
        window: { title: loc("BEF.Deliver.Blessing") },
        content: `<p>${loc("BEF.Confirm.BlessingToItems")}</p>`
      });
      if (!ok) return;
    }
    const { created, skipped } = await grantBlessing(this.#draft.id, actors);
    if (created.length) {
      ui.notifications.info(actors.length
        ? fmt("BEF.Notify.BlessingGiven", { name: created[0].name, count: created.length })
        : fmt("BEF.Notify.BlessingCreated", { name: created[0].name }));
    }
    if (skipped.length) ui.notifications.warn(fmt("BEF.Notify.BlessingSkipped", { names: skipped.join(", ") }));
  }

  static async #onRevokeBlessing() {
    if (!this.#draft) return;
    const actors = [...new Set(pickTokens().map((t) => t.actor).filter(Boolean))];
    if (!actors.length) return ui.notifications.warn(loc("BEF.Notify.NoTokens"));
    const n = await revokeBlessing(this.#draft.id, actors);
    ui.notifications.info(fmt("BEF.Notify.Removed", { count: n }));
  }

  /** «Регион»: свернуть окно и ждать, пока Мастер нарисует регион */
  static async #onPlaceRegion() {
    if (!this.#deliverable) return;
    const res = await placeRegion(this.#draft.id);
    if (res === "armed") this.minimize();
  }

  /* ----------------------------- Обмен файлами ----------------------------- */

  static #onExport() {
    const data = Library.exportData();
    const name = `burn-effect-forge-${new Date().toISOString().slice(0, 10)}.json`;
    foundry.utils.saveDataToFile(JSON.stringify(data, null, 2), "application/json", name);
  }

  static async #onImport() {
    const content = `<p>${loc("BEF.Import.Hint")}</p><input type="file" name="file" accept=".json,application/json">`;
    const file = await DialogV2.prompt({
      window: { title: loc("BEF.Import.Title") },
      content,
      ok: { label: loc("BEF.Import.Button"), callback: (_ev, button) => button.form.elements.file.files?.[0] ?? null }
    }).catch(() => null);
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      const n = await Library.importData(data);
      await syncAll();
      ui.notifications.info(fmt("BEF.Notify.Imported", { count: n }));
    } catch (err) {
      console.error(`${MODULE_ID} | импорт не удался`, err);
      ui.notifications.error(loc("BEF.Notify.ImportBad"));
    }
  }

  /* ------------------------------- Наложенное ------------------------------ */

  static async #onAppliedStage(_ev, target) {
    const effect = await fromUuid(target.dataset.uuid);
    if (!effect) return;
    const dir = Number(target.dataset.dir) || 0;
    await setStage(effect, (flagsOf(effect)?.stage ?? 0) + dir);
    this.render();
  }

  static async #onAppliedRemove(_ev, target) {
    const itemUuid = target.dataset.itemUuid;
    const doc = await fromUuid(itemUuid || target.dataset.uuid);
    if (!doc) return;
    await doc.delete();
    this.render();
  }

  static async #onAppliedOpen(_ev, target) {
    const actor = await fromUuid(target.dataset.uuid);
    actor?.sheet?.render(true);
  }

  static async #onAppliedRecipe(_ev, target) {
    const effect = await fromUuid(target.dataset.uuid);
    const id = flagsOf(effect)?.recipeId;
    if (!id || !Library.get(id)) return;
    if (!(await this.#confirmLeave())) return;
    this.#select(id);
    this.#tab = "forge";
    this.render();
  }
}

/* ------------------------------- Диалоги ---------------------------------- */

async function promptText(title, label, value = "") {
  return DialogV2.prompt({
    window: { title },
    content: `<div class="form-group"><label>${esc(label)}</label><input type="text" name="text" value="${esc(value)}" autofocus></div>`,
    ok: { callback: (_ev, button) => button.form.elements.text.value.trim() }
  }).catch(() => null);
}

function abilityOptions(selected) {
  return Object.entries(CONFIG.DND5E.abilities)
    .map(([k, v]) => `<option value="${k}" ${k === selected ? "selected" : ""}>${esc(v.label)}</option>`).join("");
}

/** Спасбросок для выдачи по цели */
async function saveDialog() {
  const content = `
    <div class="form-group"><label>${loc("BEF.Param.ability")}</label><select name="ability">${abilityOptions("wis")}</select></div>
    <div class="form-group"><label>${loc("BEF.Param.dc")}</label><input type="number" name="dc" value="13" min="1" max="40"></div>`;
  return DialogV2.prompt({
    window: { title: loc("BEF.Deliver.SaveTitle") },
    content,
    ok: {
      label: loc("BEF.Deliver.Apply"),
      callback: (_ev, button) => ({ ability: button.form.elements.ability.value, dc: Number(button.form.elements.dc.value) || 13 })
    }
  }).catch(() => null);
}

/** Настройки предмета-заклинания */
async function spellDialog(recipe) {
  const opt = (v, l, sel) => `<option value="${v}" ${v === sel ? "selected" : ""}>${esc(l)}</option>`;
  const content = `
    <div class="form-group"><label>${loc("BEF.Spell.Name")}</label><input type="text" name="name" value="${esc(recipe.name)}"></div>
    <div class="form-group"><label>${loc("BEF.Spell.Kind")}</label><select name="kind">
      ${opt("spell", loc("BEF.Spell.KindSpell"), "spell")}${opt("feat", loc("BEF.Spell.KindFeat"), "spell")}</select></div>
    <div class="form-group"><label>${loc("BEF.Spell.Level")}</label><input type="number" name="level" value="1" min="0" max="9"></div>
    <div class="form-group"><label>${loc("BEF.Spell.Activity")}</label><select name="activity">
      ${opt("save", loc("BEF.Spell.ActivitySave"), "save")}${opt("utility", loc("BEF.Spell.ActivityUtility"), "save")}</select></div>
    <div class="form-group"><label>${loc("BEF.Param.ability")}</label><select name="ability">${abilityOptions("wis")}</select></div>
    <div class="form-group"><label>${loc("BEF.Spell.DcMode")}</label><select name="dcMode">
      ${opt("spellcasting", loc("BEF.Spell.DcCaster"), "spellcasting")}${opt("flat", loc("BEF.Spell.DcFlat"), "spellcasting")}</select></div>
    <div class="form-group"><label>${loc("BEF.Param.dc")}</label><input type="number" name="dc" value="13" min="1" max="40"></div>
    <div class="form-group"><label>${loc("BEF.Spell.Activation")}</label><select name="activation">
      ${opt("action", loc("BEF.Spell.Action"), "action")}${opt("bonus", loc("BEF.Spell.Bonus"), "action")}${opt("reaction", loc("BEF.Spell.Reaction"), "action")}</select></div>
    <div class="form-group"><label>${loc("BEF.Spell.Range")}</label><input type="number" name="range" value="60" min="0" step="5"></div>
    <div class="form-group"><label>${loc("BEF.Spell.Targets")}</label><input type="number" name="targets" value="1" min="1" max="20"></div>
    <div class="form-group"><label>${loc("BEF.Spell.Where")}</label><select name="where">
      ${opt("items", loc("BEF.Spell.WhereItems"), "items")}${opt("tokens", loc("BEF.Spell.WhereTokens"), "items")}</select></div>`;
  return DialogV2.prompt({
    window: { title: loc("BEF.Deliver.Spell") },
    position: { width: 420 },
    content,
    ok: {
      label: loc("BEF.Spell.Create"),
      callback: (_ev, button) => {
        const f = new foundry.applications.ux.FormDataExtended(button.form).object;
        return { ...f, toTokens: f.where === "tokens" };
      }
    }
  }).catch(() => null);
}

Hooks.on(LIBRARY_HOOK, () => ForgeApp.onLibraryChanged());
onPlacementChange(() => ForgeApp.onPlacementChanged());
