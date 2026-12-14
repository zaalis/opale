// Opale — version history timeline, green/red diff viewer, restore, and
// local trash recovery UI.
import { api, app, bus, confirmDialog, h, icon, iconButton, Meta, openModal, reportError, toast } from './core.js';
import { isRemote } from './remote.js';

const REASON_LABELS = {
  edit: 'Modification',
  manual: 'Enregistrement manuel',
  ai: 'Assistant IA',
  restore: 'Restauration',
  delete: 'Avant suppression',
  rename: 'Renommage',
  current: 'Version actuelle',
};

function formatDate(ts) {
  if (!ts) return '—';
  return new Intl.DateTimeFormat('fr-FR', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(ts));
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return '';
  if (bytes < 1024) return `${bytes} o`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace('.', ',')} Ko`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} Mo`;
}

function renderDiffView(diffData) {
  if (!diffData) return h('div.ct-empty', 'Sélectionnez deux versions à comparer.');

  if (diffData.kind === 'canvas') {
    const groups = [];
    if (diffData.added?.length) {
      groups.push(h('div.ct-diff-group',
        h('div.ct-diff-group-title.add', `Éléments ajoutés (${diffData.added.length})`),
        ...diffData.added.map((item) => h('div.ct-diff-item.add', `+ ${item.summary}`))));
    }
    if (diffData.removed?.length) {
      groups.push(h('div.ct-diff-group',
        h('div.ct-diff-group-title.del', `Éléments supprimés (${diffData.removed.length})`),
        ...diffData.removed.map((item) => h('div.ct-diff-item.del', `− ${item.summary}`))));
    }
    if (diffData.modified?.length) {
      groups.push(h('div.ct-diff-group',
        h('div.ct-diff-group-title.mod', `Éléments modifiés (${diffData.modified.length})`),
        ...diffData.modified.map((item) => h('div.ct-diff-item.mod', `~ ${item.summary}`, item.fields?.length ? h('span.ct-chip', item.fields.join(', ')) : null))));
    }
    if (!groups.length) {
      return h('div.ct-empty', diffData.summary || 'Aucune différence entre ces deux versions.');
    }
    return h('div.ct-diff-canvas',
      h('div.ct-diff-summary', diffData.summary),
      ...groups);
  }

  const lines = diffData.lines || [];
  if (!lines.length || (!diffData.stats?.added && !diffData.stats?.removed)) {
    return h('div.ct-empty', 'Aucune différence de contenu entre ces deux versions.');
  }

  return h('div.ct-diff-lines',
    h('div.ct-diff-summary',
      h('span.ct-diff-stat.add', `+${diffData.stats?.added || 0} ligne${(diffData.stats?.added || 0) > 1 ? 's' : ''}`),
      h('span.ct-diff-stat.del', `−${diffData.stats?.removed || 0} ligne${(diffData.stats?.removed || 0) > 1 ? 's' : ''}`)),
    h('div.ct-diff-code', ...lines.map((line) => h(`div.ct-diff-line.${line.type}`,
      h('span.ct-diff-ln', line.oldLine ? String(line.oldLine) : ''),
      h('span.ct-diff-ln', line.newLine ? String(line.newLine) : ''),
      h('span.ct-diff-sign', line.type === 'add' ? '+' : line.type === 'del' ? '−' : ' '),
      h('span.ct-diff-text', line.text || ' ')))));
}

function buildHistoryWidget(initialPath, options = {}) {
  let currentPath = initialPath || app.workspace?.activeView?.path || '';
  let activeTab = options.tab || 'versions';
  let versions = [];
  let fromId = '';
  let toId = 'current';
  let selectedId = '';
  let reloadTicket = 0;

  const root = h('div.ct-history');
  const tabVersionsBtn = h('button.btn.small.active', { type: 'button', onClick: () => switchTab('versions') }, 'Versions');
  const tabTrashBtn = h('button.btn.small', { type: 'button', onClick: () => switchTab('trash') }, 'Corbeille');
  const pathLabel = h('span.ct-history-path', currentPath || 'Aucun fichier sélectionné');
  const refreshBtn = iconButton('refresh', 'Actualiser', () => reload());
  const header = h('div.ct-toolbar',
    h('div.ct-seg', tabVersionsBtn, tabTrashBtn),
    pathLabel,
    refreshBtn);

  const body = h('div.ct-history-body');
  root.append(header, body);

  function switchTab(next) {
    activeTab = next;
    tabVersionsBtn.classList.toggle('active', next === 'versions');
    tabTrashBtn.classList.toggle('active', next === 'trash');
    reload();
  }

  async function loadDiff(diffContainer) {
    if (!currentPath || !fromId || !toId) {
      diffContainer.replaceChildren(h('div.ct-empty', 'Sélectionnez deux versions pour afficher les différences.'));
      return;
    }
    diffContainer.replaceChildren(h('div.ct-empty', 'Calcul des différences…'));
    try {
      const data = await api(`/api/history/diff?path=${encodeURIComponent(currentPath)}&from=${encodeURIComponent(fromId)}&to=${encodeURIComponent(toId)}`);
      diffContainer.replaceChildren(renderDiffView(data));
    } catch (error) {
      diffContainer.replaceChildren(h('div.ct-error', error.message));
    }
  }

  async function doRestore(id, asCopy) {
    if (!currentPath || !id) return;
    if (!asCopy) {
      const ok = await confirmDialog({
        title: 'Restaurer cette version',
        message: `Remplacer le contenu actuel de « ${Meta.baseName(currentPath)} » par cette version ? Une sauvegarde de l’état actuel sera conservée.`,
        confirm: 'Restaurer',
      });
      if (!ok) return;
    }
    const openViews = (app.workspace?.tabs || [])
      .map((t) => t.view)
      .filter((v) => v && v.path === currentPath);
    try {
      // Persist edits from every open view first. This makes the server's
      // pre-restore snapshot include what the user currently sees, and keeps
      // the live editors untouched if the restore request fails.
      if (!asCopy) {
        for (const view of openViews) {
          if (view.type === 'note' && view.dirty) await view.flush?.();
          else if (view.type === 'board' && (view.unsaved || view.saving || view.editing)) await view.flush?.();
        }
      }
      const res = await api('/api/history/restore', { method: 'POST', body: { path: currentPath, id, asCopy } });
      toast(asCopy ? `Copie restaurée : ${Meta.baseName(res.path)}` : 'Version restaurée.');
      if (asCopy && res.path) {
        await app.workspace?.waitFor?.(res.path);
        app.workspace?.openPath?.(res.path, { newTab: true });
      } else {
        for (const view of openViews) {
          if (typeof view.reloadFromDisk === 'function') await view.reloadFromDisk();
          else await view.load?.();
        }
      }
      await reload();
    } catch (error) {
      reportError(error);
    }
  }

  async function renderVersions(ticket) {
    if (!currentPath) {
      body.replaceChildren(h('div.ct-empty', 'Ouvrez une note ou un moodboard pour consulter son historique.'));
      return;
    }
    body.replaceChildren(h('div.ct-empty', 'Chargement de l’historique…'));
    try {
      const res = await api(`/api/history?path=${encodeURIComponent(currentPath)}`);
      if (ticket !== reloadTicket) return;
      versions = res.versions || [];
    } catch (error) {
      if (ticket !== reloadTicket) return;
      if (error?.status === 403 || error?.code === 'web-disabled') {
        body.replaceChildren(h('div.ct-empty', 'Historique disponible uniquement sur l’application ordinateur.'));
        return;
      }
      body.replaceChildren(h('div.ct-error', error.message));
      return;
    }

    if (!versions.length) {
      body.replaceChildren(h('div.ct-empty', 'Aucune version archivée pour ce fichier pour le moment.'));
      return;
    }

    if (!selectedId || !versions.some((v) => v.id === selectedId)) selectedId = versions[0].id;
    if (!fromId || !versions.some((v) => v.id === fromId)) fromId = (versions[1] || versions[0]).id;
    if (toId !== 'current' && !versions.some((v) => v.id === toId)) toId = 'current';

    const fromSelect = h('select.select.small', { 'aria-label': 'Version de départ', onChange: () => { fromId = fromSelect.value; loadDiff(diffContainer); } },
      ...versions.map((v, idx) => h('option', { value: v.id, selected: v.id === fromId }, `#${versions.length - idx} · ${formatDate(v.ts)}`)));
    const toSelect = h('select.select.small', { 'aria-label': 'Version d’arrivée', onChange: () => { toId = toSelect.value; loadDiff(diffContainer); } },
      h('option', { value: 'current', selected: toId === 'current' }, 'Version actuelle'),
      ...versions.map((v, idx) => h('option', { value: v.id, selected: v.id === toId }, `#${versions.length - idx} · ${formatDate(v.ts)}`)));

    const diffContainer = h('div.ct-diff-panel');
    const timeline = h('div.ct-timeline');

    const drawTimeline = () => {
      timeline.replaceChildren(...versions.map((v, idx) => {
        const active = v.id === selectedId;
        const selectItem = () => {
          selectedId = v.id;
          fromId = v.id;
          fromSelect.value = fromId;
          drawTimeline();
          loadDiff(diffContainer);
        };
        return h(`div.ct-timeline-item${active ? '.active' : ''}`, {
          role: 'button',
          tabIndex: 0,
          onClick: selectItem,
          onKeydown: (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              selectItem();
            }
          },
        },
        h('div.ct-timeline-head',
          h('strong', `v${versions.length - idx}`),
          h('span.ct-chip', REASON_LABELS[v.reason] || v.reason || 'Sauvegarde')),
        h('div.ct-timeline-meta', `${formatDate(v.ts)} · ${formatBytes(v.size)}`),
        h('div.ct-timeline-actions',
          h('button.btn.small', { type: 'button', onClick: (e) => { e.stopPropagation(); doRestore(v.id, false); } }, 'Restaurer'),
          h('button.btn.small', { type: 'button', onClick: (e) => { e.stopPropagation(); doRestore(v.id, true); } }, 'Copie')));
      }));
    };

    const compareBar = h('div.ct-compare-bar',
      h('label.ct-compare-field', 'Comparer', fromSelect),
      h('span', '→'),
      h('label.ct-compare-field', 'avec', toSelect));

    const split = h('div.ct-history-split',
      timeline,
      h('div.ct-history-diff-col', compareBar, diffContainer));

    drawTimeline();
    body.replaceChildren(split);
    loadDiff(diffContainer);
  }

  async function renderTrash(ticket) {
    body.replaceChildren(h('div.ct-empty', 'Chargement de la corbeille…'));
    let items = [];
    try {
      items = (await api('/api/trash')).items || [];
      if (ticket !== reloadTicket) return;
    } catch (error) {
      if (ticket !== reloadTicket) return;
      if (error?.status === 403 || error?.code === 'web-disabled') {
        body.replaceChildren(h('div.ct-empty', 'Corbeille disponible uniquement sur l’application ordinateur.'));
        return;
      }
      body.replaceChildren(h('div.ct-error', error.message));
      return;
    }

    if (!items.length) {
      body.replaceChildren(h('div.ct-empty', 'La corbeille locale est vide.'));
      return;
    }

    const list = h('div.ct-trash-list', ...items.map((item) => h('div.ct-trash-row',
      h('div.ct-trash-info',
        h('div.ct-trash-name', item.name),
        h('div.ct-trash-meta', `${item.trashName} · ${formatBytes(item.size)} · ${formatDate(item.mtime)}`)),
      h('button.btn.small.primary', {
        type: 'button',
        onClick: async () => {
          try {
            const res = await api('/api/trash/restore', { method: 'POST', body: { trashName: item.trashName } });
            toast(`Restauré : ${res.path}`, {
              action: {
                label: 'Ouvrir',
                run: () => app.workspace?.waitFor?.(res.path).then(() => app.workspace?.openPath?.(res.path)),
              },
            });
            reload();
          } catch (error) {
            reportError(error);
          }
        },
      }, 'Restaurer'))));
    body.replaceChildren(list);
  }

  async function reload() {
    const ticket = ++reloadTicket;
    pathLabel.textContent = currentPath || 'Aucun fichier sélectionné';
    if (isRemote) {
      body.replaceChildren(h('div.ct-empty', 'Historique disponible uniquement sur l’application ordinateur.'));
      return;
    }
    if (activeTab === 'trash') await renderTrash(ticket);
    else await renderVersions(ticket);
  }

  return {
    el: root,
    setPath(nextPath, opts = {}) {
      currentPath = nextPath || '';
      fromId = '';
      toId = 'current';
      selectedId = '';
      if (opts.tab) {
        activeTab = opts.tab;
        tabVersionsBtn.classList.toggle('active', activeTab === 'versions');
        tabTrashBtn.classList.toggle('active', activeTab === 'trash');
      }
      reload();
    },
    setTab(tab) { switchTab(tab); },
    reload,
  };
}

export const historyUi = {
  container: null,
  widget: null,

  init(container) {
    this.container = container || null;
    app.history = this;
    if (container) {
      this.widget = buildHistoryWidget(app.workspace?.activeView?.path || '');
      container.replaceChildren(this.widget.el);
      this.widget.reload();
    }
    if (!this._listening) {
      this._listening = true;
      bus.on('active-view', (view) => {
        if (this.widget && view?.path && !isRemote) this.widget.setPath(view.path);
      });
    }
    return this;
  },

  openFor(path, options = {}) {
    const target = path || app.workspace?.activeView?.path || '';
    if (this.widget && this.container?.isConnected) {
      this.widget.setPath(target, { tab: options.tab });
      return this.widget;
    }
    return this.openModal(target, options);
  },

  openModal(path, options = {}) {
    const target = path || app.workspace?.activeView?.path || '';
    const widget = buildHistoryWidget(target, options);
    const modal = openModal({
      title: target ? `Historique — ${Meta.baseName(target)}` : 'Historique & Corbeille',
      className: 'ct-modal-wide',
      body: widget.el,
    });
    widget.reload();
    return modal;
  },
};
