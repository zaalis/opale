// Opale — Customizable 12-column Dashboard view with modular widgets.
import { api, app, bus, debounce, h, icon, iconButton, openModal, reportError, toast } from './core.js';
import { store } from './store.js';
import { ensureWorkspaceStyles, getWidget, listWidgets, mountWidget, uiIcon } from './widgets/registry.js';
import { registerBuiltinWidgets } from './widgets/builtins.js';
import { openQuickGuide } from './guide.js';

registerBuiltinWidgets();

const FALLBACK_WIDGETS = [
  { id: 'w-recent', type: 'recent-files', title: 'Fichiers récents', colSpan: 6, rowSpan: 2, order: 0, config: { filter: 'all', limit: 10 } },
  { id: 'w-quick-note', type: 'quick-note', title: 'Note rapide', colSpan: 6, rowSpan: 2, order: 1, config: { path: '', text: '' } },
  { id: 'w-tasks', type: 'tasks', title: 'Tâches du coffre', colSpan: 4, rowSpan: 2, order: 2, config: { filter: 'open', limit: 20 } },
  { id: 'w-calendar', type: 'calendar', title: 'Calendrier', colSpan: 4, rowSpan: 2, order: 3, config: {} },
  { id: 'w-quick-access', type: 'quick-access', title: 'Accès rapide', colSpan: 4, rowSpan: 2, order: 4, config: {} },
];

const SIZE_PRESETS = [
  { label: 'S', cols: 4, title: 'Petit (4 colonnes)' },
  { label: 'M', cols: 6, title: 'Moyen (6 colonnes)' },
  { label: 'L', cols: 8, title: 'Grand (8 colonnes)' },
  { label: 'XL', cols: 12, title: 'Pleine largeur (12 colonnes)' },
];

function shouldShowTips() {
  if (app.settings?.showQuickTips === false) return false;
  return localStorage.getItem('opale.showQuickTips') !== 'false';
}

function dashboardFallbackKey() {
  return app.vault?.path ? `opale.dashboard.fallback:${app.vault.path}` : 'opale.dashboard.fallback';
}

export class DashboardView {
  constructor(options = {}) {
    ensureWorkspaceStyles();
    this.type = 'dashboard';
    this.options = options;
    this.customizing = false;
    this.widgets = [];
    this.mounted = new Map();
    this.dragId = null;
    this.destroyed = false;
    this.stopResize = null;
    this.saveSoon = debounce(() => this.saveNow(), 350);
    this.build();
    this.off = [
      bus.on('dashboard-updated', () => this.load()),
      bus.on('quick-tips-changed', () => this.renderTips()),
    ];
    this.load();
  }

  build() {
    this.vaultTitle = h('h1.dashboard-title', app.vault?.name || 'Tableau de bord');
    this.searchTrigger = h('button.dashboard-search-trigger', {
      type: 'button',
      onClick: () => {
        if (app.commands?.openUniversal) app.commands.openUniversal();
        else app.commands?.run?.('palette:open');
      },
    },
    h('span.dashboard-search-icon', { html: icon('search', 15) }),
    h('span.dashboard-search-text', 'Rechercher ou lancer une action…'),
    h('kbd', 'Ctrl+K'));

    this.customizeBtn = h('button.btn.small', {
      type: 'button',
      onClick: () => this.toggleCustomize(),
    }, h('span', { html: uiIcon('sliders', 14) }), 'Personnaliser');

    this.addWidgetBtn = h('button.btn.small', {
      type: 'button',
      onClick: () => this.openCatalog(),
    }, h('span', { html: icon('plus', 14) }), 'Widget');

    this.guideBtn = h('button.btn.small', {
      type: 'button',
      onClick: () => openQuickGuide(),
    }, h('span', { html: uiIcon('help', 14) }), 'Guide ?');

    this.header = h('header.dashboard-header',
      h('div.dashboard-brand',
        h('span.dashboard-brand-icon', { html: uiIcon('dashboard', 18) }),
        this.vaultTitle),
      this.searchTrigger,
      h('div.dashboard-actions', this.customizeBtn, this.addWidgetBtn, this.guideBtn));

    this.customizeBar = h('div.dashboard-customize-bar', { hidden: true },
      h('span', 'Mode personnalisation : glissez les cartes pour réorganiser, ajustez S/M/L/XL ou la poignée en bas à droite.'),
      h('button.btn.small', { type: 'button', onClick: () => this.resetDefaults() }, 'Réinitialiser'),
      h('button.btn.small.primary', { type: 'button', onClick: () => this.toggleCustomize(false) }, 'Terminer'));

    this.tipsBanner = h('div.dashboard-tips');
    this.grid = h('div.dashboard-grid');
    this.scroller = h('div.dashboard-scroll', this.header, this.customizeBar, this.tipsBanner, this.grid);
    this.el = h('div.view.dashboard-view', this.scroller);
    this.renderTips();
  }

  renderTips() {
    if (!shouldShowTips()) {
      this.tipsBanner.hidden = true;
      this.tipsBanner.replaceChildren();
      return;
    }
    const collapsed = localStorage.getItem('opale.tipsCollapsed') === 'true';
    const chip = (label, fn) => h('button.dashboard-tip-chip', { type: 'button', onClick: fn }, label);
    this.tipsBanner.hidden = false;
    this.tipsBanner.replaceChildren(
      h('div.dashboard-tips-head',
        h('span.dashboard-tips-badge', { html: uiIcon('sparkles', 14) }, 'Bien démarrer'),
        h('span.dashboard-tips-summary', 'Notes Markdown, fenêtres de référence flottantes, multi-vues et outils créatifs réunis au même endroit.'),
        h('div.dashboard-tips-controls',
          h('button.dashboard-tips-link', {
            type: 'button',
            onClick: () => {
              localStorage.setItem('opale.tipsCollapsed', String(!collapsed));
              this.renderTips();
            },
          }, collapsed ? 'Déplier' : 'Replier'),
          h('button.dashboard-tips-link', {
            type: 'button',
            onClick: () => this.dismissTipsForever(),
          }, 'Ne plus afficher'))),
      collapsed ? null : h('div.dashboard-tips-body',
        chip('Nouvelle note (Ctrl+N)', () => app.commands?.run?.('note:new')),
        chip('Nouveau moodboard', () => app.commands?.run?.('board:new')),
        chip('Palette universelle (Ctrl+K)', () => (app.commands?.openUniversal ? app.commands.openUniversal() : app.commands?.run?.('palette:open'))),
        chip('Scinder la vue', () => app.workspace?.splitActive?.('row')),
        chip('Ouvrir le Guide rapide', () => openQuickGuide()))
    );
  }

  dismissTipsForever() {
    localStorage.setItem('opale.showQuickTips', 'false');
    if (app.settings) app.settings.showQuickTips = false;
    app.settings_ui?.change?.({ showQuickTips: false })?.catch?.(() => {});
    this.renderTips();
  }

  async load() {
    try {
      const data = await api('/api/dashboard');
      if (this.destroyed) return;
      this.widgets = Array.isArray(data.widgets) ? data.widgets : structuredClone(FALLBACK_WIDGETS);
    } catch {
      if (this.destroyed) return;
      const local = localStorage.getItem(dashboardFallbackKey());
      if (local) {
        try { this.widgets = JSON.parse(local); } catch { this.widgets = structuredClone(FALLBACK_WIDGETS); }
      } else {
        this.widgets = structuredClone(FALLBACK_WIDGETS);
      }
    }
    if (this.destroyed) return;
    this.widgets.sort((a, b) => (a.order || 0) - (b.order || 0));
    this.renderGrid();
  }

  async saveNow() {
    this.widgets.forEach((w, idx) => { w.order = idx; });
    localStorage.setItem(dashboardFallbackKey(), JSON.stringify(this.widgets));
    try {
      await api('/api/dashboard', { method: 'PUT', body: { columns: 12, widgets: this.widgets } });
      try { app.docSync?.send?.('dashboard', { widgets: this.widgets }); } catch {}
    } catch {}
  }

  toggleCustomize(force) {
    this.customizing = force !== undefined ? !!force : !this.customizing;
    this.customizeBtn.classList.toggle('primary', this.customizing);
    this.customizeBar.hidden = !this.customizing;
    this.el.classList.toggle('is-customizing', this.customizing);
    this.renderGrid();
  }

  destroyMounted() {
    for (const handle of this.mounted.values()) {
      try { handle.destroy?.(); } catch {}
    }
    this.mounted.clear();
  }

  renderGrid() {
    this.destroyMounted();
    if (!this.widgets.length) {
      this.grid.replaceChildren(
        h('div.dashboard-empty',
          h('p', 'Votre tableau de bord est vide.'),
          h('button.btn.primary', { type: 'button', onClick: () => this.openCatalog() }, 'Ajouter un widget'))
      );
      return;
    }

    const cards = this.widgets.map((widget, index) => this.buildCard(widget, index));
    this.grid.replaceChildren(...cards);
  }

  buildCard(widget, index) {
    const def = getWidget(widget.type);
    const title = widget.title || def?.title || widget.type;
    const colSpan = Math.max(2, Math.min(12, Number(widget.colSpan) || def?.defaultSize?.cols || 4));
    const rowSpan = Math.max(1, Math.min(6, Number(widget.rowSpan) || def?.defaultSize?.rows || 2));

    const bodyEl = h('div.widget-body');
    const titleEl = h('span.widget-title', title);

    const card = h(`section.widget-card${this.customizing ? '.is-customizing' : ''}`, {
      dataset: { id: widget.id, type: widget.type },
      style: {
        gridColumn: `span ${colSpan}`,
        gridRow: `span ${rowSpan}`,
      },
      draggable: this.customizing,
    });

    const headActions = h('div.widget-head-actions');
    if (this.customizing) {
      for (const preset of SIZE_PRESETS) {
        headActions.append(h(`button.widget-size-btn${colSpan === preset.cols ? '.active' : ''}`, {
          type: 'button',
          title: preset.title,
          onClick: () => {
            widget.colSpan = preset.cols;
            this.renderGrid();
            this.saveSoon();
          },
        }, preset.label));
      }
      headActions.append(
        iconButton('arrow-up', 'Déplacer avant', () => this.moveWidget(index, -1)),
        iconButton('arrow-down', 'Déplacer après', () => this.moveWidget(index, 1)),
        iconButton('settings', 'Configurer ce widget', () => this.openConfigModal(widget)),
        iconButton('trash', 'Retirer ce widget', () => this.removeWidget(widget.id))
      );
    } else {
      headActions.append(
        iconButton('detach', 'Ouvrir dans un volet', () => {
          app.workspace?.openWidget?.(widget.type, widget.config, { title, newTab: true });
        }),
        iconButton('more', 'Options du widget', () => this.openConfigModal(widget))
      );
    }

    const head = h('div.widget-head',
      this.customizing ? h('span.widget-drag-grip', { html: uiIcon('drag', 14), title: 'Glisser pour réordonner' }) : null,
      h('span.widget-icon', { html: uiIcon(def?.icon || 'dashboard', 15) }),
      titleEl,
      headActions);

    card.append(head, bodyEl);

    if (this.customizing) {
      const resizeHandle = h('div.widget-resize-handle', {
        title: 'Glisser pour redimensionner',
        onPointerdown: (e) => this.startResize(e, widget, card),
      });
      card.append(resizeHandle);
      this.bindDrag(card, widget);
    }

    const handle = mountWidget(bodyEl, widget, {
      updateConfig: (patch) => {
        widget.config = { ...(widget.config || {}), ...(patch || {}) };
        this.saveSoon();
      },
      setTitle: (nextTitle) => {
        widget.title = nextTitle;
        titleEl.textContent = nextTitle;
        this.saveSoon();
      },
    });
    this.mounted.set(widget.id, handle);

    return card;
  }

  bindDrag(card, widget) {
    card.addEventListener('dragstart', (e) => {
      this.dragId = widget.id;
      card.classList.add('is-dragging');
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', widget.id);
      }
    });
    card.addEventListener('dragend', () => {
      this.dragId = null;
      card.classList.remove('is-dragging');
      for (const el of this.grid.querySelectorAll('.is-drop-over')) el.classList.remove('is-drop-over');
    });
    card.addEventListener('dragover', (e) => {
      if (!this.dragId || this.dragId === widget.id) return;
      e.preventDefault();
      card.classList.add('is-drop-over');
    });
    card.addEventListener('dragleave', () => card.classList.remove('is-drop-over'));
    card.addEventListener('drop', (e) => {
      e.preventDefault();
      card.classList.remove('is-drop-over');
      if (!this.dragId || this.dragId === widget.id) return;
      const from = this.widgets.findIndex((w) => w.id === this.dragId);
      const to = this.widgets.findIndex((w) => w.id === widget.id);
      if (from < 0 || to < 0 || from === to) return;
      const [moved] = this.widgets.splice(from, 1);
      this.widgets.splice(to, 0, moved);
      this.renderGrid();
      this.saveSoon();
    });
  }

  startResize(event, widget, card) {
    event.preventDefault();
    event.stopPropagation();
    this.stopResize?.();
    const startX = event.clientX;
    const startY = event.clientY;
    const gridRect = this.grid.getBoundingClientRect();
    const colWidth = Math.max(40, gridRect.width / 12);
    const baseCols = Number(widget.colSpan) || 4;
    const baseRows = Number(widget.rowSpan) || 2;
    let nextCols = baseCols;
    let nextRows = baseRows;

    const move = (e) => {
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      nextCols = Math.max(3, Math.min(12, Math.round(baseCols + dx / colWidth)));
      nextRows = Math.max(1, Math.min(6, Math.round(baseRows + dy / 130)));
      card.style.gridColumn = `span ${nextCols}`;
      card.style.gridRow = `span ${nextRows}`;
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      if (this.stopResize === cleanup) this.stopResize = null;
    };
    const up = () => {
      cleanup();
      if (this.destroyed) return;
      if (nextCols !== widget.colSpan || nextRows !== widget.rowSpan) {
        widget.colSpan = nextCols;
        widget.rowSpan = nextRows;
        this.renderGrid();
        this.saveSoon();
      }
    };
    this.stopResize = cleanup;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }

  moveWidget(index, delta) {
    const target = index + delta;
    if (target < 0 || target >= this.widgets.length) return;
    const [moved] = this.widgets.splice(index, 1);
    this.widgets.splice(target, 0, moved);
    this.renderGrid();
    this.saveSoon();
  }

  removeWidget(id) {
    const idx = this.widgets.findIndex((w) => w.id === id);
    if (idx < 0) return;
    const [removed] = this.widgets.splice(idx, 1);
    this.renderGrid();
    this.saveSoon();
    toast(`Widget « ${removed.title || removed.type} » retiré`, {
      action: {
        label: 'Annuler',
        run: () => {
          this.widgets.splice(idx, 0, removed);
          this.renderGrid();
          this.saveSoon();
        },
      },
    });
  }

  addWidget(type) {
    const def = getWidget(type);
    if (!def) return;
    const instance = {
      id: `w-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      type: def.type,
      title: def.title,
      colSpan: def.defaultSize.cols,
      rowSpan: def.defaultSize.rows,
      order: this.widgets.length,
      config: { ...(def.defaults || {}) },
    };
    this.widgets.push(instance);
    this.renderGrid();
    this.saveSoon();
    toast(`Widget « ${def.title} » ajouté`);
  }

  openCatalog() {
    const defs = listWidgets();
    let modal;
    const cards = defs.map((def) =>
      h('div.catalog-card',
        h('div.catalog-card-head',
          h('span.catalog-card-icon', { html: uiIcon(def.icon, 18) }),
          h('div.catalog-card-info',
            h('strong', def.title),
            h('span.catalog-card-size', `${def.defaultSize.cols}×${def.defaultSize.rows}`))),
        h('p.catalog-card-desc', def.description),
        h('button.btn.small.primary', {
          type: 'button',
          onClick: () => { this.addWidget(def.type); modal.close(); },
        }, 'Ajouter'))
    );
    modal = openModal({
      title: 'Catalogue de widgets',
      className: 'modal-catalog',
      body: h('div.catalog-grid', ...cards),
      footer: [h('button.btn', { type: 'button', onClick: () => modal.close() }, 'Fermer')],
    });
  }

  openConfigModal(widget) {
    const def = getWidget(widget.type);
    const titleInput = h('input.text-input', { type: 'text', value: widget.title || def?.title || '', placeholder: def?.title || 'Titre' });
    const colsSelect = h('select.select', SIZE_PRESETS.map((p) =>
      h('option', { value: String(p.cols), selected: Number(widget.colSpan) === p.cols }, p.title)
    ));
    const rowsSelect = h('select.select', [1, 2, 3, 4].map((r) =>
      h('option', { value: String(r), selected: Number(widget.rowSpan) === r }, `${r} rangée${r > 1 ? 's' : ''}`)
    ));

    const extraInputs = {};
    const extraFields = (def?.configFields || []).map((field) => {
      const currentVal = widget.config?.[field.key] ?? def?.defaults?.[field.key] ?? '';
      let input;
      if (field.type === 'select') {
        input = h('select.select', (field.options || []).map(([val, label]) =>
          h('option', { value: val, selected: String(currentVal) === String(val) }, label)
        ));
      } else if (field.type === 'note' || field.type === 'board') {
        const choices = [...store.files.values()].filter((f) => f.kind === field.type).slice(0, 60);
        input = h('select.select',
          h('option', { value: '', selected: !currentVal }, field.placeholder || 'Aucun'),
          ...choices.map((c) => h('option', { value: c.path, selected: c.path === currentVal }, c.path))
        );
      } else {
        input = h('input.text-input', {
          type: field.type === 'number' ? 'number' : 'text',
          value: String(currentVal),
          placeholder: field.placeholder || '',
          min: field.min,
          max: field.max,
        });
      }
      extraInputs[field.key] = { field, input };
      return h('div.form-row', h('label.field-label', field.label), input);
    });

    let modal;
    const save = () => {
      widget.title = titleInput.value.trim() || def?.title || widget.type;
      widget.colSpan = Number(colsSelect.value) || 4;
      widget.rowSpan = Number(rowsSelect.value) || 2;
      widget.config = { ...(widget.config || {}) };
      for (const [key, { field, input }] of Object.entries(extraInputs)) {
        widget.config[key] = field.type === 'number' ? Number(input.value) : input.value;
      }
      this.renderGrid();
      this.saveSoon();
      modal.close();
    };

    modal = openModal({
      title: `Configurer « ${def?.title || widget.type} »`,
      className: 'modal-small',
      body: h('div.form',
        h('label.field-label', 'Titre affiché'),
        titleInput,
        h('div.form-split',
          h('div', h('label.field-label', 'Largeur'), colsSelect),
          h('div', h('label.field-label', 'Hauteur'), rowsSelect)),
        ...extraFields),
      footer: [
        h('button.btn.danger', { type: 'button', onClick: () => { modal.close(); this.removeWidget(widget.id); } }, 'Supprimer'),
        h('button.btn', { type: 'button', onClick: () => modal.close() }, 'Annuler'),
        h('button.btn.primary', { type: 'button', onClick: save }, 'Enregistrer'),
      ],
    });
  }

  resetDefaults() {
    this.widgets = structuredClone(FALLBACK_WIDGETS);
    this.renderGrid();
    this.saveSoon();
    toast('Tableau de bord réinitialisé');
  }

  updateHeader() {
    this.vaultTitle.textContent = app.vault?.name || 'Tableau de bord';
  }
  onShow() { this.updateHeader(); }
  onHide() {}
  destroy() {
    this.destroyed = true;
    this.stopResize?.();
    this.stopResize = null;
    this.saveSoon.flush();
    this.destroyMounted();
    for (const off of this.off) off();
  }
}
