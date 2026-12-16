// Opale — Quick Access shortcuts panel (folders, files, apps, URLs, vaults)
// with grouped rendering, pinning, and safe ID-based launching.
import { api, app, bus, confirmDialog, h, icon, iconButton, openModal, reportError, showMenu, toast } from './core.js';
import { store } from './store.js';
import { isRemote } from './remote.js';

const KIND_META = {
  folder: { label: 'Dossier', icon: 'folder' },
  file: { label: 'Fichier', icon: 'file' },
  note: { label: 'Note Opale', icon: 'file' },
  app: { label: 'Application', icon: 'command' },
  url: { label: 'Lien web', icon: 'link' },
  vault: { label: 'Coffre', icon: 'vault' },
};

export const quickAccessUi = {
  _mounted: new Set(),
  container: null,

  init(container) {
    this.container = container || null;
    app.quickAccess = this;
    if (container) this.renderInto(container);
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

  async openItem(item, options = {}) {
    if (item.kind === 'note' && item.target) {
      try {
        if (!store.has(item.target)) await store.load();
        if (!store.has(item.target)) throw new Error(`La note « ${item.target} » est introuvable dans ce coffre.`);
        app.workspace?.openPath?.(item.target, options);
      } catch (error) { reportError(error); }
      return;
    }
    try {
      await api('/api/quick-access/open', { method: 'POST', body: { id: item.id } });
    } catch (error) {
      if (item.target && store.has(item.target)) {
        app.workspace?.openPath?.(item.target);
        return;
      }
      reportError(error);
    }
  },

  openAddDialog(defaults = {}, existingItem = null) {
    const isEdit = !!existingItem;
    const labelInput = h('input.text-input', {
      type: 'text',
      value: existingItem?.label || defaults.label || '',
      placeholder: 'Ex. Assets 3D, Références Figma…',
      'aria-label': 'Nom du raccourci',
    });
    const kindSelect = h('select.select', { 'aria-label': 'Type de cible' },
      ...Object.entries(KIND_META).map(([k, meta]) =>
        h('option', { value: k, selected: (existingItem?.kind || defaults.kind || 'folder') === k }, meta.label)));
    const targetInput = h('input.text-input', {
      type: 'text',
      value: existingItem?.target || defaults.target || '',
      placeholder: 'Chemin local ou URL https://…',
      'aria-label': 'Cible',
    });
    const groupInput = h('input.text-input', {
      type: 'text',
      value: existingItem?.group || defaults.group || 'Général',
      placeholder: 'Général',
      'aria-label': 'Groupe',
    });
    const scopeSelect = h('select.select', { 'aria-label': 'Portée', disabled: isEdit },
      h('option', { value: 'vault', selected: (existingItem?.scope || defaults.scope || 'vault') === 'vault' }, 'Ce coffre'),
      h('option', { value: 'global', selected: (existingItem?.scope || defaults.scope) === 'global' }, 'Global (tous les coffres)'));
    const globalScopeOption = scopeSelect.querySelector('option[value="global"]');
    const syncNoteScope = () => {
      const isNote = kindSelect.value === 'note';
      globalScopeOption.disabled = isNote;
      if (isNote) scopeSelect.value = 'vault';
      targetInput.placeholder = isNote ? 'Chemin du fichier .md dans ce coffre' : 'Chemin local ou URL https://…';
    };
    kindSelect.addEventListener('change', syncNoteScope);
    syncNoteScope();
    const pinnedCheck = h('input', { type: 'checkbox', checked: !!(existingItem?.pinned ?? defaults.pinned) });
    const errorEl = h('p.field-error', { hidden: true });

    const browseBtn = h('button.btn.small', {
      type: 'button',
      onClick: async () => {
        try {
          const kind = kindSelect.value;
          if (kind === 'folder' || kind === 'vault') {
            const picked = app.nativeBridge?.isNative && app.nativeBridge?.pickFolder
              ? await app.nativeBridge.pickFolder()
              : (await api('/api/pick-folder', { method: 'POST' })).path;
            if (picked) {
              targetInput.value = picked;
              if (!labelInput.value.trim()) labelInput.value = picked.split(/[\\/]/).filter(Boolean).pop() || '';
            }
          } else if ((kind === 'file' || kind === 'app') && app.nativeBridge?.pickFile) {
            const picked = await app.nativeBridge.pickFile();
            if (picked) {
              targetInput.value = picked;
              if (!labelInput.value.trim()) labelInput.value = picked.split(/[\\/]/).filter(Boolean).pop() || '';
            }
          } else if (kind === 'note') {
            toast('Saisissez le chemin de la note dans le coffre (ex. Notes/Idée.md).');
          } else {
            toast('Saisissez le chemin complet ou une URL https://.');
          }
        } catch (error) {
          reportError(error);
        }
      },
    }, 'Parcourir…');

    const submit = async () => {
      errorEl.hidden = true;
      const payload = {
        label: labelInput.value.trim(),
        kind: kindSelect.value,
        target: targetInput.value.trim(),
        group: groupInput.value.trim() || 'Général',
        pinned: pinnedCheck.checked,
        scope: scopeSelect.value,
      };
      if (!payload.label || !payload.target) {
        errorEl.textContent = 'Le nom et la cible sont requis.';
        errorEl.hidden = false;
        return;
      }
      try {
        if (isEdit) {
          await api('/api/quick-access', { method: 'PUT', body: { id: existingItem.id, ...payload } });
          toast('Raccourci mis à jour.');
        } else {
          await api('/api/quick-access', { method: 'POST', body: payload });
          toast('Raccourci ajouté.');
        }
        modal.close();
        this.refreshAll();
        bus.emit('quick-access');
      } catch (error) {
        errorEl.textContent = error.message;
        errorEl.hidden = false;
      }
    };

    const modal = openModal({
      title: isEdit ? 'Modifier le raccourci' : 'Nouveau raccourci',
      className: 'modal-small',
      body: h('div.form',
        h('label.field-label', 'Nom'), labelInput,
        h('label.field-label', 'Type'), kindSelect,
        h('label.field-label', 'Cible'), h('div.inline', targetInput, browseBtn),
        h('label.field-label', 'Groupe'), groupInput,
        h('label.field-label', 'Enregistrement'), scopeSelect,
        h('label.ct-check-row', pinnedCheck, 'Épingler en haut de la liste'),
        errorEl),
      footer: [
        h('button.btn', { type: 'button', onClick: () => modal.close() }, 'Annuler'),
        h('button.btn.primary', { type: 'button', onClick: submit }, isEdit ? 'Enregistrer' : 'Ajouter'),
      ],
    });
    labelInput.focus();
    return modal;
  },

  renderInto(container) {
    let filter = '';
    const root = h('div.ct-quick-access');
    const searchInput = h('input.text-input.small', {
      type: 'search',
      placeholder: 'Filtrer les raccourcis…',
      'aria-label': 'Filtrer les raccourcis',
      onInput: () => { filter = searchInput.value.trim().toLowerCase(); draw(); },
    });
    const addBtn = iconButton('plus', 'Ajouter un raccourci', () => this.openAddDialog());
    if (isRemote) addBtn.disabled = true;
    const listEl = h('div.ct-qa-list');
    let items = [];

    const openItemMenu = (x, y, item, meta, anchor = null) => {
      showMenu(x, y, [
        { label: 'Ouvrir', icon: meta.icon, run: () => this.openItem(item) },
        {
          label: item.pinned ? 'Désépingler' : 'Épingler',
          icon: 'pin',
          run: async () => {
            try {
              await api('/api/quick-access', { method: 'PUT', body: { id: item.id, pinned: !item.pinned } });
              bus.emit('quick-access');
              reload();
            } catch (error) {
              reportError(error);
            }
          },
        },
        { label: 'Modifier…', icon: 'pencil', run: () => this.openAddDialog({}, item) },
        'separator',
        {
          label: 'Supprimer',
          icon: 'trash',
          danger: true,
          run: async () => {
            try {
              const ok = await confirmDialog({ title: 'Supprimer le raccourci', message: `Retirer « ${item.label} » de Quick Access ?`, confirm: 'Supprimer', danger: true });
              if (!ok) return;
              await api(`/api/quick-access?id=${encodeURIComponent(item.id)}`, { method: 'DELETE' });
              bus.emit('quick-access');
              reload();
            } catch (error) {
              reportError(error);
            }
          },
        },
      ], anchor);
    };

    const draw = () => {
      const visible = filter
        ? items.filter((it) => it.label.toLowerCase().includes(filter) || it.group.toLowerCase().includes(filter) || it.target.toLowerCase().includes(filter))
        : items;

      if (!visible.length) {
        listEl.replaceChildren(h('div.ct-empty', items.length ? 'Aucun raccourci correspondant.' : 'Aucun raccourci. Ajoutez vos dossiers, liens ou applications fréquents avec +.'));
        return;
      }

      const groups = new Map();
      for (const item of visible) {
        const key = item.pinned ? 'Épinglés' : (item.group || 'Général');
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(item);
      }

      const nodes = [];
      for (const [groupName, groupItems] of groups) {
        nodes.push(h('div.ct-qa-group',
          h('div.ct-qa-group-title', groupName),
          ...groupItems.map((item) => {
            const meta = KIND_META[item.kind] || KIND_META.file;
            return h('div.ct-qa-item', {
              role: 'button',
              tabIndex: 0,
              title: `${item.target} (${item.scope === 'global' ? 'Global' : 'Coffre'})`,
              onClick: () => this.openItem(item),
              onKeydown: (e) => {
                if (e.key === 'Enter') this.openItem(item);
                else if (e.key === ' ') { e.preventDefault(); this.openItem(item); }
              },
              onContextmenu: (e) => {
                e.preventDefault();
                openItemMenu(e.clientX, e.clientY, item, meta);
              },
            },
            h('span.ct-qa-icon', { html: icon(meta.icon, 15) }),
            h('span.ct-qa-label', item.label),
            item.pinned ? h('span.ct-qa-pin', { html: icon('pin', 12) }) : null,
            iconButton('more', 'Options', (e) => {
              e.stopPropagation();
              const rect = e.currentTarget.getBoundingClientRect();
              openItemMenu(rect.right, rect.bottom, item, meta, e.currentTarget);
            }));
          })));
      }
      listEl.replaceChildren(...nodes);
    };

    const reload = async () => {
      if (isRemote) {
        listEl.replaceChildren(h('div.ct-empty', 'Accès rapide disponible uniquement sur l’ordinateur.'));
        return;
      }
      try {
        items = (await api('/api/quick-access')).items || [];
        draw();
      } catch (error) {
        if (error?.status === 403 || error?.code === 'web-disabled') {
          listEl.replaceChildren(h('div.ct-empty', 'Accès rapide disponible uniquement sur l’ordinateur.'));
          return;
        }
        listEl.replaceChildren(h('div.ct-error', error.message));
      }
    };

    root.append(h('div.ct-toolbar', searchInput, addBtn), listEl);
    container.replaceChildren(root);
    reload();

    const handle = { el: root, reload };
    this._mounted.add(handle);
    return handle;
  },
};
