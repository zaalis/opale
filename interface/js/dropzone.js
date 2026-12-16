// Opale — Drop Zone & Inbox UI: universal drag-and-drop capture for files,
// URLs, and text snippets with 1-click triage (move, to-note, board, archive).
import { api, app, bus, confirmDialog, h, icon, iconButton, Meta, openModal, reportError, showMenu, toast } from './core.js';
import { store } from './store.js';
import { isRemote } from './remote.js';

function formatSize(bytes) {
  if (!Number.isFinite(bytes)) return '';
  if (bytes < 1024) return `${bytes} o`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace('.', ',')} Ko`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} Mo`;
}

function sendItemToActiveBoard(item) {
  const view = app.workspace?.activeView;
  if (!view || view.type !== 'board' || !window.OpaleBoard) {
    toast('Ouvrez un moodboard pour y envoyer cet élément.');
    return false;
  }
  if (view.readOnly) {
    toast('Ce moodboard est en lecture seule.', { kind: 'error' });
    return false;
  }
  const Board = window.OpaleBoard;
  const center = view.viewCenter ? view.viewCenter() : { x: 100, y: 100 };
  let el;
  if (item.kind === 'file') {
    const fileKind = Meta.kindOf(item.path);
    const kind = fileKind === 'image' ? 'image' : fileKind === 'video' ? 'video' : 'file';
    el = Board.create(kind, {
      x: center.x - 150,
      y: center.y - 100,
      data: { file: item.path, alt: item.title || '' },
    });
  } else if (item.kind === 'url') {
    el = Board.create('link', {
      x: center.x - 160,
      y: center.y - 48,
      data: { url: item.url, title: item.title || item.url },
    });
  } else {
    el = Board.create('sticky', {
      x: center.x - 100,
      y: center.y - 100,
      data: { text: item.text || item.title || '' },
    });
  }
  view.ui?.addElements?.([el]);
  toast('Élément envoyé sur le moodboard actif.');
  return true;
}

async function promptFolderMove(item, onMoved) {
  const folders = ['', ...(store.folders || [])];
  const select = h('select.select', { style: { width: '100%' } },
    ...folders.map((f) => h('option', { value: f }, f || '/ (Racine du coffre)')));
  const custom = h('input.text-input', { type: 'text', placeholder: 'Ou nouveau dossier (ex. Projets/3D)', 'aria-label': 'Dossier cible' });

  const modal = openModal({
    title: `Déplacer « ${item.title} »`,
    className: 'modal-small',
    body: h('div.form',
      h('label.field-label', 'Dossier existant'), select,
      h('label.field-label', 'Ou chemin personnalisé'), custom),
    footer: [
      h('button.btn', { type: 'button', onClick: () => modal.close() }, 'Annuler'),
      h('button.btn.primary', {
        type: 'button',
        onClick: async () => {
          const folder = custom.value.trim() || select.value;
          try {
            const res = await api('/api/inbox/triage', { method: 'POST', body: { id: item.id, action: 'move', folder } });
            modal.close();
            toast(`Déplacé vers ${res.path}`);
            onMoved?.();
          } catch (error) { reportError(error); }
        },
      }, 'Déplacer'),
    ],
  });
}

export const dropzoneUi = {
  _mounted: new Set(),
  container: null,

  init(container) {
    this.container = container || null;
    app.dropzone = this;
    if (container) this.mountPanel(container);

    if (!this._bound) {
      this._bound = true;
      app.nativeBridge?.on?.('hotkey:triggered', (payload) => {
        if (payload?.action === 'dropzone:toggle') {
          if (app.nativeBridge?.isNative && app.nativeBridge?.openWindow) {
            app.nativeBridge.openWindow({
              id: 'dropzone',
              kind: 'dropzone',
              url: '/?view=dropzone',
              title: 'Boîte de réception — Opale',
              w: 360,
              h: 480,
              topmost: true,
              skipTaskbar: true,
            });
          } else {
            this.openModal();
          }
        }
      });
      bus.on('inbox-changed', () => this.refreshAll());
    }
    return this;
  },

  refreshAll() {
    for (const entry of [...this._mounted]) {
      if (!entry.el.isConnected) {
        this._mounted.delete(entry);
        continue;
      }
      entry.reload();
    }
  },

  async handleDropEvent(event) {
    event.preventDefault();
    event.stopPropagation();
    const dt = event.dataTransfer;
    if (!dt) return [];

    const created = [];
    const files = [...(dt.files || [])];
    if (files.length) {
      for (const file of files) {
        try {
          const res = await api(`/api/inbox/upload?name=${encodeURIComponent(file.name || 'Fichier')}&mime=${encodeURIComponent(file.type || 'application/octet-stream')}`, {
            method: 'PUT',
            raw: true,
            body: file,
          });
          if (res.item) created.push(res.item);
        } catch (error) {
          reportError(error);
        }
      }
      if (created.length) {
        toast(`${created.length} fichier${created.length > 1 ? 's déposés' : ' déposé'} dans la boîte de réception.`);
        this.refreshAll();
      }
      return created;
    }

    const uriList = dt.getData('text/uri-list') || '';
    const plain = dt.getData('text/plain') || '';
    const candidateUrl = uriList.split(/\r?\n/).find((line) => line && !line.startsWith('#')) || (/^https?:\/\/\S+$/i.test(plain.trim()) ? plain.trim() : '');
    try {
      if (candidateUrl) {
        const res = await api('/api/inbox/item', { method: 'POST', body: { kind: 'url', url: candidateUrl } });
        if (res.item) created.push(res.item);
        toast('Lien ajouté à la boîte de réception.');
      } else if (plain.trim()) {
        const res = await api('/api/inbox/item', { method: 'POST', body: { kind: 'text', text: plain } });
        if (res.item) created.push(res.item);
        toast('Texte ajouté à la boîte de réception.');
      }
      this.refreshAll();
    } catch (error) {
      reportError(error);
    }
    return created;
  },

  _bindDropTarget(zone) {
    let depth = 0;
    zone.addEventListener('dragenter', (e) => {
      e.preventDefault();
      depth++;
      zone.classList.add('is-dragover');
    });
    zone.addEventListener('dragover', (e) => {
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    });
    zone.addEventListener('dragleave', () => {
      depth = Math.max(0, depth - 1);
      if (!depth) zone.classList.remove('is-dragover');
    });
    zone.addEventListener('drop', (e) => {
      depth = 0;
      zone.classList.remove('is-dragover');
      this.handleDropEvent(e);
    });
  },

  _buildWidget(options = {}) {
    const compact = !!options.compact;
    let status = 'pending';
    const root = h(`div.ct-dropzone${compact ? '.compact' : ''}`);

    const fileInput = h('input', {
      type: 'file',
      multiple: true,
      hidden: true,
      onChange: async () => {
        const files = [...(fileInput.files || [])];
        fileInput.value = '';
        if (!files.length) return;
        for (const file of files) {
          try {
            await api(`/api/inbox/upload?name=${encodeURIComponent(file.name)}&mime=${encodeURIComponent(file.type || 'application/octet-stream')}`, {
              method: 'PUT',
              raw: true,
              body: file,
            });
          } catch (error) { reportError(error); }
        }
        toast(`${files.length} fichier${files.length > 1 ? 's ajoutés' : ' ajouté'} dans la boîte de réception.`);
        reload();
      },
    });

    const dropArea = h('div.ct-drop-target', {
      role: 'button',
      tabIndex: 0,
      onClick: () => fileInput.click(),
      onKeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } },
    },
    h('span.ct-drop-icon', { html: icon('download', compact ? 18 : 22) }),
    h('div.ct-drop-label', compact ? 'Déposer ici (fichiers, liens, texte)' : 'Glissez-déposez fichiers (.blend, .fbx, PDF, images…), liens ou textes'),
    fileInput);
    this._bindDropTarget(dropArea);

    const quickNoteInput = h('input.text-input.small', {
      type: 'text',
      placeholder: 'Capture rapide (texte ou URL)…',
      'aria-label': 'Capture rapide',
      onKeydown: async (e) => {
        if (e.key !== 'Enter') return;
        const val = quickNoteInput.value.trim();
        if (!val) return;
        try {
          await api('/api/inbox/item', { method: 'POST', body: { text: val } });
          quickNoteInput.value = '';
          reload();
        } catch (error) { reportError(error); }
      },
    });

    const folderBadge = h('span.ct-chip', 'Boîte de réception');
    const toggleArchivedBtn = h('button.btn.small', {
      type: 'button',
      onClick: () => {
        status = status === 'pending' ? 'archived' : 'pending';
        toggleArchivedBtn.textContent = status === 'pending' ? 'Archives' : 'En attente';
        reload();
      },
    }, 'Archives');

    const listEl = h('div.ct-inbox-list');

    const triage = async (item, action) => {
      try {
        if (action === 'delete') {
          const ok = await confirmDialog({
            title: 'Supprimer de la boîte de réception',
            message: `Supprimer « ${item.title} » ?`,
            confirm: 'Supprimer',
            danger: true,
          });
          if (!ok) return;
        }
        const res = await api('/api/inbox/triage', { method: 'POST', body: { id: item.id, action } });
        if (action === 'to-note' && res.notePath) {
          await app.workspace?.waitFor?.(res.notePath);
          app.workspace?.openPath?.(res.notePath, { newTab: true });
          toast(`Note créée : ${Meta.stem(res.notePath)}`);
        } else if (action === 'archive') {
          toast('Élément archivé.');
        }
        reload();
      } catch (error) {
        reportError(error);
      }
    };

    const reload = async () => {
      if (isRemote) {
        listEl.replaceChildren(h('div.ct-empty', 'Boîte de réception disponible uniquement sur l’ordinateur.'));
        return;
      }
      try {
        const data = await api(`/api/inbox?status=${encodeURIComponent(status)}`);
        folderBadge.textContent = `${data.folder} (${(data.items || []).length})`;
        const items = data.items || [];
        if (!items.length) {
          listEl.replaceChildren(h('div.ct-empty', status === 'pending' ? 'Boîte de réception vide.' : 'Aucune archive.'));
          return;
        }
        listEl.replaceChildren(...items.map((item) => {
          const iconName = item.kind === 'url' ? 'link' : item.kind === 'text' ? 'file' : (Meta.kindOf(item.path || '') === 'image' ? 'image' : 'file');
          const detail = item.kind === 'file' ? formatSize(item.size) : item.kind === 'url' ? item.url : (item.text || '').slice(0, 80);
          return h('div.ct-inbox-row',
            h('div.ct-inbox-main',
              {
                onClick: () => {
                  if (item.kind === 'file' && item.path) app.workspace?.openPath?.(item.path, { newTab: true });
                },
              },
              h('span.ct-inbox-icon', { html: icon(iconName, 15) }),
              h('div.ct-inbox-meta',
                h('div.ct-inbox-title', item.title),
                detail ? h('div.ct-inbox-detail', detail) : null)),
            h('div.ct-inbox-actions',
              iconButton('folder', 'Déplacer vers un dossier…', () => promptFolderMove(item, reload)),
              iconButton('file-plus', 'Créer une note', () => triage(item, 'to-note')),
              iconButton('layers', 'Envoyer au moodboard actif', () => sendItemToActiveBoard(item)),
              status === 'pending' ? iconButton('check', 'Archiver', () => triage(item, 'archive')) : null,
              iconButton('trash', 'Supprimer', () => triage(item, 'delete'))));
        }));
      } catch (error) {
        if (error?.status === 403 || error?.code === 'web-disabled') {
          listEl.replaceChildren(h('div.ct-empty', 'Boîte de réception disponible uniquement sur l’ordinateur.'));
          return;
        }
        listEl.replaceChildren(h('div.ct-error', error.message));
      }
    };

    root.append(
      h('div.ct-toolbar', folderBadge, toggleArchivedBtn, iconButton('refresh', 'Actualiser', reload)),
      dropArea,
      h('div.ct-toolbar', quickNoteInput),
      listEl);

    const handle = { el: root, reload };
    this._mounted.add(handle);
    reload();
    return handle;
  },

  mountPanel(container) {
    const widget = this._buildWidget({ compact: false });
    container.replaceChildren(widget.el);
    return widget;
  },

  mountExplorerDock(container) {
    const widget = this._buildWidget({ compact: true });
    const dock = h('div.ct-explorer-dock',
      h('div.ct-dock-header',
        h('span.ct-dock-title', 'Zone de dépôt'),
        iconButton('external', 'Ouvrir en fenêtre', () => this.openModal())),
      widget.el);
    container.append(dock);
    return widget;
  },

  mountFloatingWindow(root) {
    const widget = this._buildWidget({ compact: false });
    const win = h('div.ct-floating-dropzone',
      h('div.ct-floating-bar',
        h('span', 'Opale — Boîte de réception'),
        app.nativeBridge?.isNative
          ? iconButton('x', 'Fermer', () => app.nativeBridge.closeWindow('dropzone'))
          : null),
      widget.el);
    root.replaceChildren(win);
    return widget;
  },

  openModal() {
    const body = h('div.ct-modal-host');
    this.mountPanel(body);
    return openModal({
      title: 'Boîte de réception (Drop Zone)',
      className: 'ct-modal-wide',
      body,
    });
  },
};
