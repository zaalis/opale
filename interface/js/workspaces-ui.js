// Opale — Customizable Workspaces UI (pill switcher, presets, save & manager).
import { api, app, bus, confirmDialog, h, icon, openModal, promptText, reportError, showMenu, toast } from './core.js';
import { ensureWorkspaceStyles, uiIcon } from './widgets/registry.js';
import { isRemote } from './remote.js';

const PRESET_OPTIONS = [
  { preset: '3d', label: 'Création 3D', icon: 'layers', hint: 'Moodboards, palettes & Drop Zone' },
  { preset: 'dev', label: 'Développement', icon: 'code', hint: 'Code, tâches & documentation web' },
  { preset: 'study', label: 'Études', icon: 'book', hint: 'Calendrier, tâches & prise de notes' },
  { preset: 'blank', label: 'Workspace vierge', icon: 'template', hint: 'Tableau de bord épuré' },
];

export const workspacesUi = {
  data: { activeId: 'default', items: [], presets: [] },
  pillEl: null,
  labelEl: null,
  initialized: false,
  available: true,

  async init(anchorOrContainer) {
    ensureWorkspaceStyles();
    if (!this.pillEl) {
      this.labelEl = h('span.workspace-pill-label', 'Défaut');
      this.pillEl = h('button.workspace-pill', {
        type: 'button',
        title: 'Changer d’espace de travail (Workspaces)',
        'aria-haspopup': 'menu',
        'aria-expanded': 'false',
        onClick: () => this.openMenu(this.pillEl),
      },
      h('span.workspace-pill-icon', { html: uiIcon('dashboard', 14) }),
      this.labelEl,
      h('span.workspace-pill-chevron', { html: icon('chevron-down', 12) }));
    }

    if (anchorOrContainer && !this.pillEl.isConnected) {
      anchorOrContainer.append(this.pillEl);
    }

    if (!this.initialized) {
      this.initialized = true;
      bus.on('workspaces', () => this.refresh());
      this.registerCommands();
    }

    await this.refresh();
    return this.pillEl;
  },

  registerCommands() {
    if (!app.commands) return;
    if (typeof app.commands.register === 'function') {
      app.commands.register('workspace:switch', 'Changer d’espace de travail (Workspace)', () => {
        if (this.pillEl?.isConnected) this.openMenu(this.pillEl);
        else this.openManagerModal();
      }, { when: () => !isRemote || this.available });
      app.commands.register('workspace:save', 'Sauvegarder l’espace de travail actuel', () => this.saveCurrent(), { when: () => !isRemote || this.available });
    }
    if (typeof app.commands.registerProvider === 'function') {
      app.commands.registerProvider({
        id: 'workspaces',
        prefix: '/',
        label: 'Workspaces',
        icon: 'dashboard',
        priority: 30,
        search: (query) => {
          const q = String(query || '').toLowerCase();
          return (this.data.items || [])
            .filter((w) => !q || w.name.toLowerCase().includes(q))
            .map((w) => ({
              label: w.name,
              detail: w.id === this.data.activeId ? 'Actif' : (w.description || 'Workspace'),
              run: () => this.switchTo(w.id),
            }));
        },
      });
    }
  },

  async refresh() {
    try {
      const res = await api('/api/workspaces');
      if (res && Array.isArray(res.items)) {
        this.available = true;
        this.data = res;
      }
    } catch (error) {
      if (error?.status === 403 || error?.code === 'web-disabled') {
        this.available = false;
      }
    }
    this.updatePill();
  },

  activeWorkspace() {
    return (this.data.items || []).find((w) => w.id === this.data.activeId) || this.data.items?.[0] || null;
  },

  updatePill() {
    if (this.pillEl) this.pillEl.hidden = !this.available || (isRemote && !(this.data.items || []).length);
    if (!this.labelEl) return;
    const active = this.activeWorkspace();
    this.labelEl.textContent = active ? active.name : 'Défaut';
  },

  openMenu(anchor = this.pillEl) {
    const rect = anchor ? anchor.getBoundingClientRect() : { left: 60, bottom: 44 };
    const items = [];

    for (const ws of this.data.items || []) {
      items.push({
        label: ws.name,
        icon: ws.icon || 'template',
        checked: ws.id === this.data.activeId,
        run: () => this.switchTo(ws.id),
      });
    }

    if (items.length) items.push('separator');

    items.push({
      label: 'Sauvegarder l’état actuel',
      icon: 'check',
      run: () => this.saveCurrent(),
    });

    items.push('separator');
    for (const p of PRESET_OPTIONS) {
      items.push({
        label: `Nouveau : ${p.label}`,
        icon: p.icon,
        run: () => this.createFromPreset(p.preset),
      });
    }

    items.push('separator');
    items.push({
      label: 'Gérer les workspaces…',
      icon: 'settings',
      run: () => this.openManagerModal(),
    });

    showMenu(rect.left, rect.bottom + 6, items, anchor);
  },

  async captureState() {
    const dashboard = await api('/api/dashboard').catch(() => null);
    return {
      tree: app.workspace?.serializeTree?.() || null,
      focusedGroupId: app.workspace?.focusedGroupId || null,
      layout: app.layout?.state?.() || null,
      explorer: app.explorer?.state?.() || null,
      ...(dashboard ? { dashboard } : {}),
    };
  },

  async applyWorkspace(ws) {
    if (!ws) return;
    if (ws.layout && app.layout?.restore) app.layout.restore(ws.layout);
    if (ws.explorer && app.explorer?.restore) app.explorer.restore(ws.explorer);
    if (ws.tree && app.workspace?.restoreTree) await app.workspace.restoreTree(ws.tree, ws.focusedGroupId || null);
    if (ws.dashboard) {
      try {
        await api('/api/dashboard', { method: 'PUT', body: ws.dashboard });
        bus.emit('dashboard-updated', ws.dashboard);
      } catch {}
    }
    app.workspace?.persistNow?.();
  },

  async switchTo(id) {
    try {
      const current = this.activeWorkspace();
      if (current && current.id !== id) {
        // Persist current layout/tree into the active workspace before leaving it.
        await api('/api/workspaces', {
          method: 'POST',
          body: { action: 'save', id: current.id, patch: await this.captureState() },
        }).catch(() => {});
      }
      const res = await api('/api/workspaces', {
        method: 'POST',
        body: { action: 'activate', id },
      });
      this.data = res;
      this.updatePill();
      await this.applyWorkspace(res.active || this.activeWorkspace());
      toast(`Workspace « ${(res.active || this.activeWorkspace())?.name || id} » activé`);
    } catch (err) {
      reportError(err);
    }
  },

  async saveCurrent() {
    const current = this.activeWorkspace();
    if (!current) return;
    try {
      const patch = await this.captureState();
      const res = await api('/api/workspaces', {
        method: 'POST',
        body: { action: 'save', id: current.id, patch },
      });
      this.data = res;
      this.updatePill();
      toast(`Workspace « ${current.name} » sauvegardé`);
    } catch (err) {
      reportError(err);
    }
  },

  async createFromPreset(preset = 'blank', customName = '') {
    try {
      let name = customName;
      if (!name && (preset === 'blank' || preset === 'empty')) {
        name = await promptText({
          title: 'Nouveau workspace',
          label: 'Nom de l’espace de travail',
          placeholder: 'Ex. Projet Architecture',
        });
        if (!name) return null;
      }
      const body = {
        action: 'create',
        preset,
        ...(name ? { name } : {}),
        ...(preset === 'blank' || preset === 'empty' ? { state: await this.captureState() } : {}),
        activate: true,
      };
      const res = await api('/api/workspaces', { method: 'POST', body });
      this.data = res;
      this.updatePill();
      await this.applyWorkspace(res.created || this.activeWorkspace());
      toast(`Workspace « ${res.created?.name || 'Nouveau'} » créé`);
      return res.created;
    } catch (err) {
      reportError(err);
      return null;
    }
  },

  openManagerModal() {
    const listEl = h('div.workspaces-manage-list');
    let modal;

    const renderList = () => {
      const items = this.data.items || [];
      listEl.replaceChildren(...items.map((ws) => {
        const isActive = ws.id === this.data.activeId;
        return h(`div.workspaces-manage-row${isActive ? '.is-active' : ''}`,
          h('span.workspaces-manage-icon', { html: icon(ws.icon || 'template', 16) }),
          h('div.workspaces-manage-info',
            h('strong', ws.name, isActive ? h('span.badge', 'Actif') : null),
            ws.description ? h('span.workspaces-manage-desc', ws.description) : null),
          h('div.workspaces-manage-actions',
            !isActive ? h('button.btn.small.primary', {
              type: 'button',
              onClick: async () => { await this.switchTo(ws.id); renderList(); },
            }, 'Activer') : null,
            h('button.btn.small', {
              type: 'button',
              onClick: async () => {
                try {
                  const next = await promptText({ title: 'Renommer le workspace', label: 'Nom', value: ws.name });
                  if (!next) return;
                  this.data = await api('/api/workspaces', { method: 'POST', body: { action: 'save', id: ws.id, patch: { name: next } } });
                  this.updatePill();
                  renderList();
                } catch (err) {
                  reportError(err);
                }
              },
            }, 'Renommer'),
            h('button.btn.small', {
              type: 'button',
              onClick: async () => {
                try {
                  this.data = await api('/api/workspaces', { method: 'POST', body: { action: 'duplicate', id: ws.id } });
                  this.updatePill();
                  renderList();
                } catch (err) {
                  reportError(err);
                }
              },
            }, 'Dupliquer'),
            items.length > 1 ? h('button.btn.small.danger', {
              type: 'button',
              onClick: async () => {
                try {
                  if (!await confirmDialog({ title: 'Supprimer ce workspace ?', message: `Supprimer « ${ws.name} » ? Vos notes ne seront pas affectées.`, confirm: 'Supprimer', danger: true })) return;
                  this.data = await api(`/api/workspaces?id=${encodeURIComponent(ws.id)}`, { method: 'DELETE' });
                  this.updatePill();
                  renderList();
                } catch (err) {
                  reportError(err);
                }
              },
            }, 'Supprimer') : null));
      }));
    };

    renderList();
    modal = openModal({
      title: 'Gérer les espaces de travail',
      className: 'modal-workspaces',
      body: h('div.workspaces-manage',
        listEl,
        h('div.workspaces-presets-row',
          h('span.field-label', 'Créer depuis un modèle :'),
          h('div.workspaces-presets-btns', ...PRESET_OPTIONS.map((p) =>
            h('button.btn.small', {
              type: 'button',
              onClick: async () => { await this.createFromPreset(p.preset); renderList(); },
            }, p.label)
          )))),
      footer: [
        h('button.btn.primary', { type: 'button', onClick: () => modal.close() }, 'Fermer'),
      ],
    });
  },
};

app.workspacesUi = workspacesUi;
