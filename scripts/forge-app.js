/**
 * 🔥 Кузня эффектов — окно Кузни (ApplicationV2 + Handlebars).
 *
 * Три колонки. Слева библиотека: поиск, переключатель «Все / Мои /
 * Заводские», папки. В середине карточка выбранного эффекта: значок,
 * имя, описание, стадии вкладками, действия строками и правила плашками.
 * Действия и правила добавляются из всплывающего списка с подсказками.
 * Справа цели с портретами и способы выдачи.
 *
 * Правка идёт в черновике: в библиотеку и на персонажей она попадает
 * по кнопке «Сохранить». Сохранение запускает живое обновление копий.
 *
 * Вторая вкладка — «Наложенное»: карточки персонажей с эффектами Кузни,
 * настоящими именами скрытых проклятий и переключением стадий.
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

/** Перетаскивание строки внутри карточки (смена порядка) */
const DRAG_CHIP = "BurnForgeChip";
/** Сколько портретов целей показывать, остальные — числом */
const MAX_TARGETS = 6;

const LIB_FILTERS = ["all", "mine", "factory"];
const APPLIED_SCOPES = ["scene", "players", "world"];

export class ForgeApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static #instance = null;

  static DEFAULT_OPTIONS = {
    id: "burn-effect-forge",
    classes: ["bef-app"],
    window: { title: "BEF.Title", icon: "fa-solid fa-hammer", resizable: true },
    position: { width: 1180, height: 780 },
    actions: {
      switchTab: ForgeApp.#onSwitchTab,
      libFilter: ForgeApp.#onLibFilter,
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
      openPicker: ForgeApp.#onOpenPicker,
      pickBlock: ForgeApp.#onPickBlock,
      toggleRule: ForgeApp.#onToggleRule,
      removeBlock: ForgeApp.#onRemoveBlock,
      applyTargets: ForgeApp.#onApplyTargets,
      applyTargetsSave: ForgeApp.#onApplyTargetsSave,
      removeTargets: ForgeApp.#onRemoveTargets,
      makeSpell: ForgeApp.#onMakeSpell,
      grantBlessing: ForgeApp.#onGrantBlessing,
      revokeBlessing: ForgeApp.#onRevokeBlessing,
      exportLibrary: ForgeApp.#onExport,
      importLibrary: ForgeApp.#onImport,
      appliedScope: ForgeApp.#onAppliedScope,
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
      scrollable: [".bef-library-list", ".bef-card-body", ".bef-applied-list", ".bef-picker-items ul"]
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
  #collapsedFolders = new Set();
  #libFilter = "all";
  #libSearch = "";
  /** Открытый список выбора: "action" | "rule" | null */
  #picker = null;
  #pickerCat = null;
  /** Правило, раскрытое для правки (uid блока) */
  #openRule = null;
  #appliedScope = "scene";
  #appliedSearch = "";
  /** Снимает слушатели документа, повешенные при прошлой отрисовке */
  #docListeners = null;
  /** Следит за кнопкой мыши, пока окно открыто */
  #pressListeners = null;
  #pressed = false;
  #renderPending = false;
  /** Открытый вопрос о несохранённых правках */
  #asking = null;

  /* -------------------------------- Открытие ------------------------------- */

  /** Открыть окно; с recipeId — сразу на этом рецепте */
  static async open(recipeId = null) {
    if (!game.user.isGM) return null;
    // Своя библиотека не прочиталась в прошлый раз — попробовать снова
    if (!Library.loaded || Library.userBroken) await Library.load();
    this.#instance ??= new ForgeApp();
    const app = this.#instance;
    if (recipeId && Library.get(recipeId)) {
      // Свой недописанный черновик молча не бросаем
      if (recipeId !== app.#draft?.id && (await app.#confirmLeave())) app.#select(recipeId);
      app.#tab = "forge";
    }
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

  /** Цели или выделение поменялись — обновить только колонку целей */
  static refreshTargets = foundry.utils.debounce(() => {
    const app = ForgeApp.#instance;
    const el = app?.rendered ? app.element.querySelector(".bef-targets") : null;
    if (el) el.innerHTML = app.#targetsHtml();
  }, 50);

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
    if (!options.force && !(await this.#confirmLeave())) return this;
    this.#docListeners?.abort();
    this.#docListeners = null;
    this.#pressListeners?.abort();
    this.#pressListeners = null;
    this.#pressed = this.#renderPending = false;
    this.#picker = null;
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
    this.#picker = null;
    this.#openRule = null;
  }

  /** Массив блоков текущей вкладки (основа или стадия) */
  #stageBlocks() {
    if (!this.#draft) return [];
    if (this.#stage === 0) return this.#draft.blocks;
    return this.#draft.stages[this.#stage - 1]?.blocks ?? this.#draft.blocks;
  }

  /** Список, в котором лежит блок: основа или одна из стадий */
  #listOf(uid) {
    const d = this.#draft;
    if (!d || !uid) return null;
    for (const list of [d.blocks, ...d.stages.map((s) => s.blocks)]) {
      if (list.some((b) => b.uid === uid)) return list;
    }
    return null;
  }

  #findBlock(uid) {
    return this.#listOf(uid)?.find((b) => b.uid === uid) ?? null;
  }

  async _prepareContext(_options) {
    const ctx = {
      tab: this.#tab,
      isForge: this.#tab === "forge"
    };
    if (this.#tab === "applied") {
      ctx.applied = this.#appliedContext();
      ctx.appliedSearch = this.#appliedSearch;
      ctx.appliedScopes = APPLIED_SCOPES.map((id) => ({ id, label: loc(`BEF.Applied.Scope.${id}`), active: id === this.#appliedScope }));
      return ctx;
    }
    ctx.library = this.#libraryContext();
    ctx.libSearch = this.#libSearch;
    ctx.libFilters = LIB_FILTERS.map((id) => ({ id, label: loc(`BEF.Library.Filter.${id}`), active: id === this.#libFilter }));
    if (this.#draft) {
      ctx.editor = this.#editorContext();
      if (this.#picker && !this.#readonly) ctx.picker = this.#pickerContext();
    }
    ctx.deliver = this.#deliverContext();
    ctx.targetsHtml = this.#targetsHtml();
    return ctx;
  }

  #libraryContext() {
    const tree = Library.tree();
    const selected = this.#draft?.id;
    const decorateRecipe = (r) => ({
      id: r.id, name: r.name, img: r.img, factory: !!r.factory,
      selected: r.id === selected,
      stages: r.stages.length ? r.stages.length + 1 : 0,
      hidden: r.blocks.some((b) => b.type === "hidden"),
      search: r.name.toLowerCase()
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
    const factory = decorate(tree.factory);
    // Новый ещё не сохранённый рецепт виден в списке — в той папке, куда ляжет
    if (this.#isNew && !Library.get(this.#draft.id)) {
      const row = { id: this.#draft.id, name: this.#draft.name, img: this.#draft.img, selected: true, unsaved: true,
        search: this.#draft.name.toLowerCase() };
      const folder = user.folders.find((f) => f.id === this.#draft.folder);
      if (folder) {
        folder.recipes.push(row);
        folder.collapsed = false;
      } else user.loose.push(row);
    }
    const userEmpty = !user.folders.length && !user.loose.length;
    const f = this.#libFilter;
    const sections = [];
    // Свои сверху; пустой список «без папки» — место, куда бросить свой рецепт
    if (f !== "factory") sections.push({ ...user, factory: false, showLoose: user.loose.length > 0 || user.folders.length > 0 });
    if (f !== "mine") sections.push({ ...factory, factory: true, showLoose: factory.loose.length > 0 });
    return {
      sections,
      empty: f === "mine" && userEmpty ? loc("BEF.Library.EmptyHint") : ""
    };
  }

  /** Подпись «когда наступает» под именем стадии */
  #stageWhen(stage) {
    if (!stage) return loc("BEF.Stage.When.now");
    const s = this.#draft.stages[stage - 1];
    const units = s?.after?.units ?? "manual";
    if (units === "manual") return loc("BEF.Stage.When.manual");
    return fmt(`BEF.Stage.When.${units}`, { n: Number(s.after.value) || 0 });
  }

  /** Строка-сводка блока: «−1 к спасброскам Мудрости» */
  #summaryOf(block) {
    if (block.type === NESTED_BLOCK) {
      const nested = Library.get(block.params?.recipeId);
      return fmt("BEF.Editor.Nested", { name: nested?.name ?? block.params?.recipeId ?? "?" });
    }
    const def = getBlock(block.type);
    if (!def) return fmt("BEF.Warn.UnknownBlock", { type: block.type });
    try {
      return def.summary?.(withDefaults(def, block.params)) || loc(`BEF.Block.${def.id}.Label`);
    } catch {
      return loc(`BEF.Block.${def.id}.Label`);
    }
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
    this.#stage = Math.min(this.#stage, d.stages.length);
    const stages = [{ index: 0, label: loc("BEF.Stage.Base"), when: this.#stageWhen(0), active: this.#stage === 0 }];
    d.stages.forEach((s, i) => stages.push({
      index: i + 1, label: stageLabel(d, i + 1), when: this.#stageWhen(i + 1), active: this.#stage === i + 1
    }));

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

    // Стадии накапливаются: на стадии действует всё, что выше
    const inherited = [];
    if (this.#stage > 0) {
      const lists = [d.blocks, ...d.stages.slice(0, this.#stage - 1).map((s) => s.blocks)];
      lists.forEach((list, i) => {
        const from = fmt(i ? "BEF.Editor.FromStage" : "BEF.Editor.FromBase", { stage: stageLabel(d, i) });
        for (const b of list) {
          if (isRuleBlock(b.type)) continue;
          const view = this.#blockView(b);
          inherited.push({ icon: view.icon, img: view.img, text: this.#summaryOf(b), from });
        }
      });
    }
    const own = this.#stageBlocks().filter((b) => this.#stage > 0 || !isRuleBlock(b.type));

    // Правила — плашками; заданные по умолчанию показаны бледно
    const ruleBlocks = d.blocks.filter((b) => isRuleBlock(b.type));
    if (this.#openRule && !ruleBlocks.some((b) => b.uid === this.#openRule)) this.#openRule = null;
    const rules = ruleBlocks.map((b) => {
      const def = getBlock(b.type);
      return { uid: b.uid, icon: def?.icon ?? "fa-solid fa-question", text: this.#summaryOf(b),
        hint: def ? loc(`BEF.Block.${def.id}.Label`) : "", open: b.uid === this.#openRule, broken: !def };
    });
    const ruleDefaults = [];
    if (!ruleBlocks.some((b) => b.type === "duration")) {
      ruleDefaults.push({ icon: BLOCKS.duration.icon, text: loc("BEF.Preview.Permanent") });
    }
    if (!ruleBlocks.some((b) => b.type === "stacking")) {
      ruleDefaults.push({ icon: BLOCKS.stacking.icon, text: this.#summaryOf({ type: "stacking", params: {} }) });
    }
    const open = this.#openRule ? ruleBlocks.find((b) => b.uid === this.#openRule) : null;

    let warnings = [];
    try {
      warnings = compileRecipe(d, { stage: this.#stage, resolve: this.#resolveForDraft }).warnings ?? [];
    } catch (err) {
      console.error(`${MODULE_ID} | сборка черновика`, err);
    }

    return {
      draft: d,
      readonly: this.#readonly,
      dirty: this.#dirty,
      isNew: this.#isNew,
      folders,
      stages,
      stage: this.#stage,
      stageSettings,
      actionsTitle: this.#actionsTitle(),
      inherited,
      lines: own.map((b) => this.#blockView(b)),
      rules,
      ruleDefaults,
      openRule: open ? this.#blockView(open) : null,
      warnings
    };
  }

  /** Всплывающий список действий или правил */
  #pickerContext() {
    const kind = this.#picker;
    const d = this.#draft;
    const cats = CATEGORIES.filter((c) => !!c.rule === (kind === "rule"))
      .map((c) => ({ id: c.id, icon: c.icon, label: loc(`BEF.Category.${c.id}`), rule: !!c.rule }));
    if (kind === "action") cats.push({ id: "recipes", icon: "fa-solid fa-cubes", label: loc("BEF.Category.recipes") });
    if (!cats.some((c) => c.id === this.#pickerCat)) this.#pickerCat = cats[0]?.id ?? null;
    for (const c of cats) c.active = c.id === this.#pickerCat;

    const ids = new Set(cats.map((c) => c.id));
    const items = Object.values(BLOCKS).filter((b) => ids.has(b.category)).map((def) => {
      const label = loc(`BEF.Block.${def.id}.Label`);
      const hint = loc(`BEF.Block.${def.id}.Hint`);
      const missing = missingModules(def);
      const used = def.single && [d.blocks, ...d.stages.map((s) => s.blocks)].some((l) => l.some((b) => b.type === def.id));
      return {
        type: def.id, cat: def.category, icon: def.icon, label, hint,
        needs: missing.length ? fmt("BEF.Palette.Needs", { modules: missing.join(", ") }) : "",
        disabled: used ? loc("BEF.Palette.AlreadyUsed") : "",
        search: `${label} ${hint}`.toLowerCase()
      };
    });
    if (kind === "action") {
      for (const r of Library.all().filter((x) => x.id !== d.id).sort((a, b) => a.name.localeCompare(b.name, game.i18n.lang))) {
        items.push({ type: NESTED_BLOCK, recipeId: r.id, cat: "recipes", img: r.img, label: r.name,
          hint: loc("BEF.Palette.NestHint"), disabled: "", search: r.name.toLowerCase() });
      }
    }
    return { kind, action: kind === "action", rule: kind === "rule", cats, items };
  }

  #deliverContext() {
    const d = this.#draft;
    let note = "";
    if (!d) note = loc("BEF.Deliver.PickEffect");
    else if (!this.#deliverable) note = loc("BEF.Deliver.SaveFirst");
    return {
      ready: this.#deliverable,
      hasDraft: !!d && !!Library.get(d.id),
      regionArmed: !!d && placementRecipe() === d.id,
      note
    };
  }

  /** Колонка целей: портреты наведённых целей или выделенных токенов */
  #targetsHtml() {
    const tokens = pickTokens();
    const targeted = game.user.targets.size > 0;
    const title = `<h3>${esc(tokens.length ? fmt("BEF.Deliver.TargetsCount", { count: tokens.length }) : loc("BEF.Deliver.Targets"))}</h3>`;
    if (!tokens.length) {
      return `${title}<div class="bef-target-empty"><i class="fa-solid fa-crosshairs"></i><span>${esc(loc("BEF.Deliver.TargetsHint"))}</span></div>`;
    }
    const shown = tokens.length > MAX_TARGETS ? tokens.slice(0, MAX_TARGETS - 1) : tokens;
    const figs = shown.map((t) => {
      const img = t.actor?.img || t.document?.texture?.src || "icons/svg/mystery-man.svg";
      return `<figure data-tooltip="${esc(t.name)}"><img src="${esc(img)}" alt=""><figcaption>${esc(t.name)}</figcaption></figure>`;
    });
    if (tokens.length > shown.length) figs.push(`<figure class="more"><span>+${tokens.length - shown.length}</span></figure>`);
    const src = loc(targeted ? "BEF.Deliver.FromTargets" : "BEF.Deliver.FromSelected");
    return `${title}<div class="bef-target-grid n${Math.min(figs.length, 3)}">${figs.join("")}</div><p class="bef-muted bef-small">${esc(src)}</p>`;
  }

  #appliedContext() {
    return appliedOverview(this.#appliedScope).map((a) => ({
      ...a,
      search: [a.name, ...a.effects.flatMap((e) => [e.name, Library.get(e.recipeId)?.name ?? ""])].join(" ").toLowerCase(),
      effects: a.effects.map((e) => {
        const recipe = Library.get(e.recipeId);
        const details = [];
        if (e.hasStages && recipe) details.push(stageLabel(recipe, e.stageIndex));
        details.push(e.sourceLabel);
        if (e.hidden) details.push(fmt("BEF.Applied.SeesAs", { name: e.shownName }));
        if (e.orphan) details.push(loc("BEF.Applied.Orphan"));
        return { ...e, name: recipe?.name ?? e.name, details: details.join(" · "),
          pips: Array.from({ length: e.stages }, (_, i) => i < e.stage) };
      })
    }));
  }

  /* -------------------------------- Отрисовка ------------------------------ */

  async _onRender(context, options) {
    await super._onRender(context, options);
    const root = this.element;
    this.#docListeners?.abort();
    this.#docListeners = new AbortController();
    this.#watchPress();

    // Поля рецепта и стадии
    root.querySelectorAll("[data-field]").forEach((el) => {
      el.addEventListener("change", (ev) => this.#onFieldChange(ev));
      if (el.tagName !== "SELECT") el.addEventListener("input", (ev) => this.#onFieldChange(ev, { live: true }));
    });

    // Настройки действий и правил
    root.querySelectorAll(".bef-line [data-param]").forEach((el) => {
      el.addEventListener("change", (ev) => this.#onParamChange(ev));
    });

    // Поиск по библиотеке и по «Наложенному» — без перерисовки
    root.querySelector(".bef-lib-search")?.addEventListener("input", (ev) => {
      this.#libSearch = ev.target.value;
      this.#applyLibSearch();
    });
    this.#applyLibSearch();
    root.querySelector(".bef-applied-search")?.addEventListener("input", (ev) => {
      this.#appliedSearch = ev.target.value;
      this.#applyAppliedSearch();
    });
    this.#applyAppliedSearch();

    this.#bindPicker(root);

    // Строку тянут за неё саму: в полях мышью выделяют текст
    root.querySelectorAll(".bef-line[draggable='true']").forEach((line) => {
      line.addEventListener("pointerdown", (ev) => { line.draggable = !ev.target.closest("input, select, textarea"); });
    });

    // Перетаскивание
    root.querySelectorAll("[data-drag]").forEach((el) => {
      el.addEventListener("dragstart", (ev) => this.#onDragStart(ev));
    });
    const zone = root.querySelector(".bef-sec .bef-lines:not(.bef-rule-edit)");
    if (zone && !this.#readonly) {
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

  #watchPress() {
    if (this.#pressListeners) return;
    this.#pressListeners = new AbortController();
    const opts = { signal: this.#pressListeners.signal, capture: true };
    document.addEventListener("pointerdown", () => { this.#pressed = true; }, opts);
    // Щелчок приходит сразу после pointerup — перерисовать уже после него
    const release = () => setTimeout(() => {
      this.#pressed = false;
      if (!this.#renderPending) return;
      this.#renderPending = false;
      if (this.rendered) this.render();
    }, 0);
    document.addEventListener("pointerup", release, opts);
    document.addEventListener("pointercancel", release, opts);
  }

  /**
   * Перерисовать, не съев щелчок: поле теряет фокус при нажатии кнопки мыши,
   * и замена разметки до отпускания уносит кнопку, по которой щёлкают.
   */
  #renderSoon() {
    if (this.#pressed) this.#renderPending = true;
    else this.render();
  }

  /** Список выбора: категории и поиск без перерисовки, закрытие по Esc и клику мимо */
  #bindPicker(root) {
    const pop = root.querySelector(".bef-picker");
    if (!pop) return;
    const search = pop.querySelector(".bef-picker-search");
    const filter = () => {
      const q = search.value.trim().toLowerCase();
      let any = false;
      pop.querySelectorAll(".bef-picker-item").forEach((li) => {
        const show = q ? li.dataset.search.includes(q) : li.dataset.cat === this.#pickerCat;
        li.hidden = !show;
        any ||= show;
      });
      pop.querySelector(".bef-picker-none").hidden = any;
      pop.querySelectorAll(".bef-picker-cats a").forEach((a) => a.classList.toggle("active", !q && a.dataset.cat === this.#pickerCat));
    };
    pop.querySelectorAll(".bef-picker-cats a").forEach((a) => a.addEventListener("click", (ev) => {
      ev.preventDefault();
      this.#pickerCat = a.dataset.cat;
      search.value = "";
      filter();
    }));
    search.addEventListener("input", filter);
    filter();
    // Внизу карточки не помещается — открыть вверх
    const card = root.querySelector(".bef-card")?.getBoundingClientRect();
    const box = pop.getBoundingClientRect();
    if (card && box.bottom > card.bottom - 4) {
      const above = box.top - card.top - pop.parentElement.offsetHeight - 8;
      if (above > card.bottom - box.top) pop.classList.add("up");
      if (Math.max(above, card.bottom - box.top) < box.height) pop.style.height = `${Math.max(200, Math.max(above, card.bottom - box.top - 8))}px`;
    }
    search.focus({ preventScroll: true });

    const signal = this.#docListeners.signal;
    const close = () => {
      if (!this.#picker) return;
      this.#picker = null;
      this.#renderSoon();
    };
    document.addEventListener("pointerdown", (ev) => {
      if (pop.contains(ev.target) || ev.target.closest?.("[data-action='openPicker']")) return;
      close();
    }, { signal, capture: true });
    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") {
        ev.stopPropagation();
        close();
      }
    }, { signal, capture: true });
  }

  #applyLibSearch() {
    const list = this.element?.querySelector(".bef-library-list");
    if (!list) return;
    const q = this.#libSearch.trim().toLowerCase();
    list.classList.toggle("searching", !!q);
    let any = false;
    list.querySelectorAll(".bef-recipe").forEach((li) => {
      li.hidden = !!q && !li.dataset.search?.includes(q);
      any ||= !li.hidden;
    });
    list.querySelectorAll(".bef-folder").forEach((f) => {
      f.hidden = !!q && ![...f.querySelectorAll(".bef-recipe")].some((li) => !li.hidden);
    });
    const none = list.querySelector(".bef-search-none");
    if (none) none.hidden = !q || any;
  }

  #applyAppliedSearch() {
    const list = this.element?.querySelector(".bef-applied-list");
    if (!list) return;
    const q = this.#appliedSearch.trim().toLowerCase();
    let any = false;
    const cards = list.querySelectorAll(".bef-actor");
    cards.forEach((c) => {
      c.hidden = !!q && !c.dataset.search?.includes(q);
      any ||= !c.hidden;
    });
    const none = list.querySelector(".bef-search-none");
    if (none) none.hidden = !q || any || !cards.length;
  }

  #markDirty() {
    this.#dirty = true;
    const root = this.element;
    root?.querySelector(".bef-save")?.classList.add("dirty");
    root?.querySelectorAll(".bef-deliver button").forEach((b) => { b.disabled = true; });
    root?.querySelector(".bef-deliver")?.classList.add("locked");
    const note = root?.querySelector(".bef-deliver-note");
    if (note) {
      note.hidden = false;
      note.querySelector("span").textContent = loc("BEF.Deliver.SaveFirst");
    }
  }

  /** Подписи правил-плашек меняются вместе с настройками */
  #refreshRuleChips() {
    const root = this.element;
    if (!root || !this.#draft) return;
    root.querySelectorAll(".bef-chip[data-uid]").forEach((chip) => {
      const b = this.#findBlock(chip.dataset.uid);
      if (!b) return;
      const icon = chip.querySelector("i")?.outerHTML ?? "";
      chip.innerHTML = `${icon} ${esc(this.#summaryOf(b))}`;
    });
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
    this.#refreshLabels();
    if (!live && ["stageUnits", "folder"].includes(field)) this.#renderSoon();
  }

  /** Имя и срок повторены в библиотеке, на вкладке стадии и в заголовке */
  #refreshLabels() {
    const root = this.element;
    const row = root?.querySelector(".bef-new .bef-recipe-name");
    if (row) row.textContent = this.#draft.name;
    const tab = root?.querySelector(".bef-stage-tab.active");
    if (!tab) return;
    tab.querySelector("span").textContent = stageLabel(this.#draft, this.#stage);
    tab.querySelector("small").textContent = this.#stageWhen(this.#stage);
    const title = root.querySelector(".bef-actions-title");
    if (title) title.textContent = this.#actionsTitle();
  }

  #actionsTitle() {
    return this.#draft.stages.length
      ? fmt("BEF.Editor.ActionsOnStage", { stage: stageLabel(this.#draft, this.#stage) })
      : loc("BEF.Editor.Actions");
  }

  #onParamChange(ev) {
    if (!this.#draft || this.#readonly) return;
    const el = ev.currentTarget;
    const block = this.#findBlock(el.closest(".bef-line")?.dataset.uid);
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
    if (def.params.some((x) => x.showIf && p.key in x.showIf)) this.#renderSoon();
    else this.#refreshRuleChips();
  }

  /* ----------------------------- Перетаскивание ---------------------------- */

  #onDragStart(ev) {
    const el = ev.currentTarget;
    let data;
    switch (el.dataset.drag) {
      case "recipe": data = { type: DRAG_RECIPE, recipeId: el.dataset.recipeId }; break;
      case "chip": data = { type: DRAG_CHIP, uid: el.dataset.uid }; break;
      default: return;
    }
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
    const before = ev.target.closest(".bef-line:not(.inherited)")?.dataset.uid ?? null;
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
    let block;
    let list = this.#stageBlocks();
    if (type === NESTED_BLOCK) {
      if (!recipeId || recipeId === this.#draft.id) return ui.notifications.warn(loc("BEF.Notify.NestSelf"));
      block = { uid: randomId(), type, params: { recipeId } };
    } else {
      const def = getBlock(type);
      if (!def) return;
      const all = [this.#draft.blocks, ...this.#draft.stages.map((s) => s.blocks)];
      if (def.single && all.some((l) => l.some((b) => b.type === type))) {
        return ui.notifications.warn(loc("BEF.Palette.AlreadyUsed"));
      }
      block = { uid: randomId(), type, params: withDefaults(def, {}) };
      // Правила действуют на эффект целиком и живут в основе
      if (isRuleBlock(type)) {
        list = this.#draft.blocks;
        before = null;
        this.#openRule = def.params?.length ? block.uid : null;
      }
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

  /** Перед уходом с изменённого черновика — спросить. false — остаёмся */
  async #confirmLeave() {
    if (!this.#dirty) return true;
    this.#asking ??= this.#askUnsaved().finally(() => { this.#asking = null; });
    return this.#asking;
  }

  async #askUnsaved() {
    const choice = await DialogV2.wait({
      classes: ["bef-dialog"],
      window: { title: loc("BEF.Title") },
      content: `<p>${esc(fmt("BEF.Confirm.SaveChanges", { name: this.#draft.name }))}</p>`,
      buttons: [
        { action: "save", label: loc("BEF.Confirm.Save"), icon: "fa-solid fa-floppy-disk", default: true },
        { action: "discard", label: loc("BEF.Confirm.DontSave") },
        { action: "cancel", label: loc("BEF.Confirm.Cancel") }
      ],
      rejectClose: false
    });
    if (choice === "save") {
      await this.#save();
      return !this.#dirty;
    }
    if (choice !== "discard") return false;
    this.#revert();
    return true;
  }

  /** Вернуть сохранённую версию; ни разу не сохранённый рецепт закрыть */
  #revert() {
    const id = this.#draft?.id;
    this.#draft = null;
    this.#dirty = false;
    this.#isNew = false;
    if (id) this.#select(id);
  }

  async #save() {
    const draft = this.#draft;
    const sent = JSON.stringify(draft);
    const saved = await Library.saveRecipe(draft);
    // Пока файл писался, черновик могли править или сменить — правки не терять
    if (this.#draft === draft) {
      this.#isNew = false;
      if (JSON.stringify(draft) === sent) {
        this.#draft = foundry.utils.deepClone(saved);
        this.#dirty = false;
      }
      if (this.rendered) this.#renderSoon();
    }
    const n = await syncAll();
    ui.notifications.info(n ? fmt("BEF.Notify.SavedSynced", { name: saved.name, count: n }) : fmt("BEF.Notify.Saved", { name: saved.name }));
  }

  static #onSwitchTab(_ev, target) {
    this.#tab = target.dataset.tab;
    this.#picker = null;
    this.render();
  }

  static #onLibFilter(_ev, target) {
    const f = target.dataset.filter;
    if (!LIB_FILTERS.includes(f) || f === this.#libFilter) return;
    this.#libFilter = f;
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
    this.#picker = null;
    this.#openRule = null;
    if (this.#libFilter === "factory") this.#libFilter = "all";
    this.render();
  }

  static async #onNewFolder() {
    const name = await promptText(loc("BEF.Folder.New"), loc("BEF.Folder.Name"), loc("BEF.Folder.New"));
    if (!name) return;
    if (this.#libFilter === "factory") this.#libFilter = "all";
    await Library.createFolder(name);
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
      classes: ["bef-dialog"],
      yes: { label: loc("BEF.Confirm.Delete"), icon: "fa-solid fa-trash" },
      no: { label: loc("BEF.Confirm.Cancel"), icon: "" },
      content: `<p>${fmt("BEF.Confirm.DeleteFolder", { name: esc(Library.folderName(id)) })}</p>`
    });
    if (ok) await Library.deleteFolder(id);
  }

  static async #onSaveRecipe() {
    if (!this.#draft || this.#readonly) return;
    await this.#save();
  }

  static async #onRevertRecipe() {
    if (!this.#draft) return;
    this.#revert();
    this.render();
  }

  static async #onDuplicateRecipe() {
    if (!this.#draft) return;
    const { id } = this.#draft;
    if (!(await this.#confirmLeave())) return;
    const copy = await Library.duplicate(id);
    if (!copy) return void this.render();
    this.#select(copy.id);
    if (this.#libFilter === "factory") this.#libFilter = "all";
    ui.notifications.info(fmt("BEF.Notify.Copied", { name: copy.name }));
    this.render();
  }

  static async #onDeleteRecipe() {
    if (!this.#draft || this.#readonly) return;
    if (this.#isNew) return ForgeApp.#onRevertRecipe.call(this);
    const ok = await DialogV2.confirm({
      window: { title: loc("BEF.Recipe.Delete") },
      classes: ["bef-dialog"],
      yes: { label: loc("BEF.Confirm.Delete"), icon: "fa-solid fa-trash" },
      no: { label: loc("BEF.Confirm.Cancel"), icon: "" },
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
    this.#picker = null;
    this.render();
  }

  static #onAddStage() {
    if (!this.#draft || this.#readonly) return;
    this.#draft.stages.push({ uid: randomId(), name: "", after: { value: 1, units: "days" }, blocks: [] });
    this.#stage = this.#draft.stages.length;
    this.#picker = null;
    this.#dirty = true;
    this.render();
  }

  static async #onRemoveStage() {
    if (!this.#draft || this.#readonly || this.#stage === 0) return;
    const st = this.#draft.stages[this.#stage - 1];
    if (st.blocks.length) {
      const ok = await DialogV2.confirm({
        window: { title: loc("BEF.Stage.Remove") },
        classes: ["bef-dialog"],
        yes: { label: loc("BEF.Confirm.Delete"), icon: "fa-solid fa-trash" },
        no: { label: loc("BEF.Confirm.Cancel"), icon: "" },
        content: `<p>${fmt("BEF.Confirm.DeleteStage", { name: esc(stageLabel(this.#draft, this.#stage)) })}</p>`
      });
      if (!ok) return;
    }
    this.#draft.stages.splice(this.#stage - 1, 1);
    this.#stage = Math.min(this.#stage, this.#draft.stages.length);
    this.#dirty = true;
    this.render();
  }

  static #onOpenPicker(_ev, target) {
    if (!this.#draft || this.#readonly) return;
    const kind = target.dataset.picker === "rule" ? "rule" : "action";
    if (this.#picker !== kind) this.#pickerCat = null;
    this.#picker = this.#picker === kind ? null : kind;
    this.render();
  }

  static #onPickBlock(_ev, target) {
    if (target.classList.contains("disabled")) return;
    this.#picker = null;
    this.#addBlock(target.dataset.blockType, { recipeId: target.dataset.recipeId ?? null });
  }

  static #onToggleRule(_ev, target) {
    const uid = target.dataset.uid;
    this.#openRule = this.#openRule === uid ? null : uid;
    this.render();
  }

  static #onRemoveBlock(_ev, target) {
    if (this.#readonly) return;
    const uid = target.closest(".bef-line")?.dataset.uid;
    const list = this.#listOf(uid);
    const i = list?.findIndex((b) => b.uid === uid) ?? -1;
    if (i < 0) return;
    list.splice(i, 1);
    if (this.#openRule === uid) this.#openRule = null;
    this.#dirty = true;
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
        classes: ["bef-dialog"],
        yes: { label: loc("BEF.Confirm.Put"), icon: "fa-solid fa-suitcase" },
        no: { label: loc("BEF.Confirm.Cancel"), icon: "" },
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

  static #onAppliedScope(_ev, target) {
    const s = target.dataset.scope;
    if (!APPLIED_SCOPES.includes(s) || s === this.#appliedScope) return;
    this.#appliedScope = s;
    this.render();
  }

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
      label: loc("BEF.Deliver.ApplyBig"),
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
    window: { title: loc("BEF.Deliver.SpellMake") },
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
for (const hook of ["targetToken", "controlToken", "canvasReady"]) Hooks.on(hook, () => ForgeApp.refreshTargets());
