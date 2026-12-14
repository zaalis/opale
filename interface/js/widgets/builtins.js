// Opale — 10 built-in modular widgets for Dashboard & Split Panes.
import { api, app, bus, debounce, h, icon, iconButton, Meta, noteTitle, reportError, toast } from '../core.js';
import { store } from '../store.js';
import { registerWidget, uiIcon } from './registry.js';
import { isRemote } from '../remote.js';

function relativeTime(ms) {
  if (!ms) return '';
  const diff = Math.max(0, Date.now() - ms);
  const min = Math.floor(diff / 60000);
  if (min < 1) return 'À l’instant';
  if (min < 60) return `Il y a ${min} min`;
  const hrs = Math.floor(min / 60);
  if (hrs < 24) return `Il y a ${hrs} h`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `Il y a ${days} j`;
  return new Date(ms).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
}

function noteIsOpenClean(path) {
  for (const tab of app.workspace?.tabs || []) {
    if (tab.view?.type === 'note' && tab.view.path === path && tab.view.loaded && !tab.view.dirty) {
      return tab.view;
    }
  }
  return null;
}

function parseTaskLine(rawLine) {
  const match = /^(\s*(?:>\s?)*(?:[-*+]|\d+[.)])\s+)\[(.)\]\s+(.*)$/.exec(String(rawLine || ''));
  return match ? { done: match[2] !== ' ', text: match[3].trim(), prefix: match[1], marker: match[2] } : null;
}

// ------------------------------------------------------------------ 1. recent-files
registerWidget({
  type: 'recent-files',
  title: 'Fichiers récents',
  icon: 'files',
  description: 'Notes et moodboards modifiés récemment avec filtre instantané.',
  defaultSize: { cols: 6, rows: 2 },
  minSize: { cols: 3, rows: 2 },
  defaults: { filter: 'all', limit: 12 },
  configFields: [
    { key: 'filter', label: 'Afficher par défaut', type: 'select', options: [['all', 'Tout'], ['note', 'Notes'], ['board', 'Moodboards']] },
    { key: 'limit', label: 'Nombre maximal', type: 'number', min: 4, max: 30 },
  ],
  mount(container, config, host) {
    let filter = config.filter || 'all';
    let query = '';
    const limit = Number(config.limit) || 12;

    const searchInput = h('input.text-input.small', {
      type: 'search',
      placeholder: 'Filtrer…',
      'aria-label': 'Filtrer les fichiers récents',
      onInput: () => { query = searchInput.value.trim().toLowerCase(); render(); },
    });
    const pills = h('div.w-pills');
    const list = h('div.w-list');
    const root = h('div.w-recent', h('div.w-toolbar', pills, searchInput), list);
    container.append(root);

    const MODES = [['all', 'Tout'], ['note', 'Notes'], ['board', 'Moodboards']];
    function renderPills() {
      pills.replaceChildren(...MODES.map(([key, label]) =>
        h(`button.w-pill${filter === key ? '.active' : ''}`, {
          type: 'button',
          onClick: () => { filter = key; host.updateConfig({ filter }); renderPills(); render(); },
        }, label)
      ));
    }

    function render() {
      const files = [...store.files.values()]
        .filter((f) => ['note', 'board'].includes(f.kind))
        .filter((f) => filter === 'all' || f.kind === filter)
        .filter((f) => !query || f.path.toLowerCase().includes(query))
        .sort((a, b) => (b.mtime || 0) - (a.mtime || 0))
        .slice(0, limit);

      if (!files.length) {
        list.replaceChildren(h('div.w-empty', 'Aucun fichier récent correspondant.'));
        return;
      }

      list.replaceChildren(...files.map((entry) => {
        const title = entry.kind === 'note' ? noteTitle(entry.path) : Meta.stem(entry.path);
        const dir = Meta.dirName(entry.path);
        return h('button.w-row', {
          type: 'button',
          title: entry.path,
          onClick: (event) => host.openPath(entry.path, { newTab: event.ctrlKey || event.metaKey }),
          onAuxclick: (event) => { if (event.button === 1) host.openPath(entry.path, { newTab: true }); },
        },
        h('span.w-row-icon', { html: icon(entry.kind === 'board' ? 'template' : 'file', 14) }),
        h('span.w-row-main',
          h('span.w-row-title', title),
          dir ? h('span.w-row-sub', dir) : null),
        h('span.w-row-meta', relativeTime(entry.mtime)));
      }));
    }

    renderPills();
    render();
    const off = bus.on('index', () => render());
    return {
      update(next) { filter = next.filter || 'all'; renderPills(); render(); },
      destroy() { off(); },
    };
  },
});

// ------------------------------------------------------------------ 2. quick-note
registerWidget({
  type: 'quick-note',
  title: 'Note rapide',
  icon: 'pencil',
  description: 'Bloc-notes instantané ou note du coffre épinglée et éditable en direct.',
  defaultSize: { cols: 6, rows: 2 },
  minSize: { cols: 3, rows: 2 },
  defaults: { path: '', text: '' },
  configFields: [
    { key: 'path', label: 'Chemin d’une note du coffre (optionnel)', type: 'note', placeholder: 'Laisser vide pour mémo rapide' },
  ],
  mount(container, config, host) {
    let notePath = config.path || '';
    let localText = config.text || '';
    let baseMtime = null;
    let loading = false;

    const select = h('select.select.w-note-select', { 'aria-label': 'Choisir une note' });
    const status = h('span.w-status-text');
    const openBtn = iconButton('external', 'Ouvrir dans un onglet', () => {
      if (notePath && store.has(notePath)) host.openPath(notePath);
    });
    const toNoteBtn = iconButton('file-plus', 'Convertir en note du coffre', async () => {
      try {
        const created = await api('/api/note', { method: 'POST', body: { name: 'Note rapide', content: area.value } });
        await app.workspace?.waitFor?.(created.path);
        notePath = created.path;
        host.updateConfig({ path: notePath });
        syncSelect();
        await loadLinkedNote();
        toast('Note créée dans le coffre');
      } catch (err) { reportError(err); }
    });

    const area = h('textarea.w-note-area', {
      placeholder: 'Écrivez une idée rapide, une liste ou un mémo…',
      spellcheck: !!app.settings?.spellcheck,
    });

    const bar = h('div.w-toolbar', select, status, toNoteBtn, openBtn);
    const root = h('div.w-quick-note', bar, area);
    container.append(root);

    function syncSelect() {
      const notes = store.notes().slice().sort((a, b) => (b.mtime || 0) - (a.mtime || 0)).slice(0, 40);
      select.replaceChildren(
        h('option', { value: '', selected: !notePath }, 'Mémo rapide (tableau de bord)'),
        ...notes.map((n) => h('option', { value: n.path, selected: n.path === notePath }, Meta.stem(n.path) + (Meta.dirName(n.path) ? ` — ${Meta.dirName(n.path)}` : '')))
      );
      openBtn.hidden = !notePath || !store.has(notePath);
      toNoteBtn.hidden = !!notePath;
    }

    async function loadLinkedNote() {
      if (!notePath || !store.has(notePath)) {
        notePath = '';
        area.value = localText;
        status.textContent = 'Mémo';
        openBtn.hidden = true;
        toNoteBtn.hidden = false;
        return;
      }
      loading = true;
      status.textContent = 'Chargement…';
      try {
        const res = await api(`/api/note?path=${encodeURIComponent(notePath)}`);
        area.value = res.content || '';
        baseMtime = res.mtime;
        status.textContent = 'Synchronisé';
      } catch (err) {
        status.textContent = err.message || 'Erreur';
      } finally {
        loading = false;
      }
    }

    const saveSoon = debounce(async () => {
      if (loading) return;
      if (!notePath) {
        localText = area.value;
        host.updateConfig({ text: localText });
        status.textContent = 'Enregistré';
        return;
      }
      status.textContent = 'Enregistrement…';
      try {
        const res = await api('/api/note', {
          method: 'PUT',
          body: { path: notePath, content: area.value, baseMtime },
        });
        baseMtime = res.mtime;
        status.textContent = 'Enregistré';
        try { app.docSync?.notifyNoteSaved?.(notePath, { mtime: res.mtime, content: area.value }); } catch {}
      } catch (err) {
        if (err.code === 'conflict') {
          status.textContent = 'Conflit — rechargez';
        } else {
          status.textContent = 'Erreur';
          reportError(err);
        }
      }
    }, 450);

    area.addEventListener('input', () => {
      status.textContent = 'Modifié…';
      saveSoon();
    });

    select.addEventListener('change', () => {
      saveSoon.flush();
      notePath = select.value;
      host.updateConfig({ path: notePath });
      syncSelect();
      loadLinkedNote();
    });

    syncSelect();
    loadLinkedNote();

    const offIndex = bus.on('index', (change) => {
      syncSelect();
      if (notePath && (change?.upserts || []).some((u) => u.path === notePath) && document.activeElement !== area) {
        loadLinkedNote();
      }
    });

    return {
      update(next) {
        if ((next.path || '') !== notePath) {
          notePath = next.path || '';
          syncSelect();
          loadLinkedNote();
        }
      },
      destroy() {
        saveSoon.flush();
        offIndex();
      },
    };
  },
});

// ------------------------------------------------------------------ 3. tasks
registerWidget({
  type: 'tasks',
  title: 'Tâches du coffre',
  icon: 'tasks',
  description: 'Liste toutes les cases à cocher (- [ ]) du coffre, cochables en un clic.',
  defaultSize: { cols: 4, rows: 2 },
  minSize: { cols: 3, rows: 2 },
  defaults: { filter: 'open', limit: 25 },
  configFields: [
    { key: 'filter', label: 'Filtre initial', type: 'select', options: [['open', 'À faire'], ['done', 'Terminées'], ['all', 'Toutes']] },
    { key: 'limit', label: 'Limite d’affichage', type: 'number', min: 5, max: 100 },
  ],
  mount(container, config, host) {
    let filter = config.filter || 'open';
    const limit = Number(config.limit) || 25;
    let items = [];
    let scanToken = 0;
    let destroyed = false;

    const pills = h('div.w-pills');
    const counter = h('span.w-status-text');
    const refreshBtn = iconButton('refresh', 'Actualiser les tâches', () => scan());
    const list = h('div.w-list');
    const root = h('div.w-tasks', h('div.w-toolbar', pills, counter, refreshBtn), list);
    container.append(root);

    const MODES = [['open', 'À faire'], ['done', 'Faites'], ['all', 'Toutes']];
    function renderPills() {
      pills.replaceChildren(...MODES.map(([key, label]) =>
        h(`button.w-pill${filter === key ? '.active' : ''}`, {
          type: 'button',
          onClick: () => { filter = key; host.updateConfig({ filter }); renderPills(); render(); },
        }, label)
      ));
    }

    async function scan() {
      if (destroyed) return;
      const token = ++scanToken;
      const candidates = store.notes()
        .filter((n) => (n.meta?.tasks?.total || 0) > 0)
        .sort((a, b) => (b.mtime || 0) - (a.mtime || 0))
        .slice(0, 40);

      if (!candidates.length) {
        if (destroyed) return;
        items = [];
        render();
        return;
      }

      const found = [];
      await Promise.all(candidates.map(async (entry) => {
        try {
          const text = await store.text(entry.path);
          if (destroyed || token !== scanToken) return;
          const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
          const masked = Meta.maskLines(lines, Meta.splitFrontmatter(text || '').bodyLine);
          for (let i = 0; i < lines.length; i++) {
            const m = /^(\s*(?:[-*+]|\d+[.)])\s+)\[(.)\]\s+(.*)$/.exec(masked[i]);
            if (!m) continue;
            const realMatch = /^(\s*(?:[-*+]|\d+[.)])\s+)\[(.)\]\s+(.*)$/.exec(lines[i]);
            const done = m[2] !== ' ';
            found.push({
              path: entry.path,
              line: i,
              done,
              text: (realMatch ? realMatch[3] : m[3]).trim(),
              rawLine: lines[i],
              mtime: entry.mtime || 0,
            });
          }
        } catch {}
      }));

      if (destroyed || token !== scanToken) return;
      found.sort((a, b) => Number(a.done) - Number(b.done) || b.mtime - a.mtime || a.line - b.line);
      items = found;
      render();
    }

    async function toggleTask(item, checkbox) {
      checkbox.disabled = true;
      try {
        const openView = noteIsOpenClean(item.path);
        if (openView) {
          const currentLines = String(openView.content || '').replace(/\r\n?/g, '\n').split('\n');
          const currentTask = parseTaskLine(currentLines[item.line]);
          if (!currentTask || currentTask.done !== item.done || currentTask.text !== item.text) {
            throw new Error('Cette tâche a changé depuis son affichage. Actualisez la liste avant de la modifier.');
          }
          openView.toggleTask(item.line);
          await openView.flush();
        } else {
          const note = await api(`/api/note?path=${encodeURIComponent(item.path)}`);
          const lines = String(note.content || '').replace(/\r\n?/g, '\n').split('\n');
          const line = lines[item.line] || '';
          const currentTask = parseTaskLine(line);
          if (!currentTask || currentTask.done !== item.done || currentTask.text !== item.text) {
            throw new Error('Cette tâche a changé depuis son affichage. Actualisez la liste avant de la modifier.');
          }
          lines[item.line] = `${currentTask.prefix}[${currentTask.marker === ' ' ? 'x' : ' '}]${line.slice(currentTask.prefix.length + 3)}`;
          await api('/api/note', {
            method: 'PUT',
            body: { path: item.path, content: lines.join('\n'), baseMtime: note.mtime },
          });
        }
        item.done = !item.done;
        render();
      } catch (err) {
        checkbox.checked = item.done;
        reportError(err);
      } finally {
        checkbox.disabled = false;
      }
    }

    function render() {
      const openCount = items.filter((t) => !t.done).length;
      counter.textContent = `${openCount} à faire`;
      const shown = items.filter((t) => filter === 'all' || (filter === 'open' ? !t.done : t.done)).slice(0, limit);
      if (!shown.length) {
        list.replaceChildren(h('div.w-empty', filter === 'open' ? 'Aucune tâche en attente dans vos notes.' : 'Aucune tâche trouvée.'));
        return;
      }
      list.replaceChildren(...shown.map((item) => {
        const cb = h('input', {
          type: 'checkbox',
          checked: item.done,
          'aria-label': item.text,
          onChange: () => toggleTask(item, cb),
        });
        return h(`div.w-task-row${item.done ? '.is-done' : ''}`,
          cb,
          h('span.w-task-text', item.text || '(tâche vide)'),
          h('button.w-task-source', {
            type: 'button',
            title: `Ouvrir ${item.path}`,
            onClick: (e) => host.openPath(item.path, { line: item.line, newTab: e.ctrlKey || e.metaKey }),
          }, noteTitle(item.path)));
      }));
    }

    renderPills();
    scan();
    const debouncedScan = debounce(() => scan(), 350);
    const off = bus.on('index', debouncedScan);
    const offSaved = bus.on('note-saved', debouncedScan);
    return {
      update(next) { filter = next.filter || 'open'; renderPills(); render(); },
      destroy() { destroyed = true; debouncedScan.cancel(); off(); offSaved(); },
    };
  },
});

// ------------------------------------------------------------------ 4. mini-board
registerWidget({
  type: 'mini-board',
  title: 'Moodboards',
  icon: 'template',
  description: 'Accès rapide aux moodboards et à leur fenêtre de référence flottante.',
  defaultSize: { cols: 6, rows: 2 },
  minSize: { cols: 3, rows: 2 },
  defaults: { path: '' },
  configFields: [
    { key: 'path', label: 'Moodboard favori (optionnel)', type: 'board', placeholder: 'Tous les moodboards récents' },
  ],
  mount(container, config, host) {
    let favPath = config.path || '';
    const list = h('div.w-list');
    const newBtn = h('button.btn.small', {
      type: 'button',
      onClick: () => app.explorer?.newBoard?.('', 'canvas'),
    }, h('span', { html: icon('plus', 14) }), 'Nouveau');
    const root = h('div.w-mini-board', h('div.w-toolbar', h('span.w-status-text', 'Tableaux visuels'), newBtn), list);
    container.append(root);

    function render() {
      const boards = [...store.files.values()]
        .filter((f) => f.kind === 'board')
        .sort((a, b) => {
          if (favPath) {
            if (a.path === favPath) return -1;
            if (b.path === favPath) return 1;
          }
          return (b.mtime || 0) - (a.mtime || 0);
        })
        .slice(0, 8);

      if (!boards.length) {
        list.replaceChildren(h('div.w-empty', 'Aucun moodboard dans ce coffre. Créez-en un avec « Nouveau ».'));
        return;
      }

      list.replaceChildren(...boards.map((b) =>
        h('div.w-board-card',
          h('button.w-board-open', {
            type: 'button',
            title: b.path,
            onClick: (e) => host.openPath(b.path, { newTab: e.ctrlKey || e.metaKey }),
          },
          h('span.w-row-icon', { html: icon('template', 15) }),
          h('span.w-row-main',
            h('span.w-row-title', Meta.stem(b.path)),
            h('span.w-row-sub', `${(b.refs || []).length} média(s) · ${relativeTime(b.mtime)}`))),
          !isRemote ? h('button.btn.small', {
            type: 'button',
            title: 'Ouvrir dans une fenêtre de référence flottante',
            onClick: () => host.openPureRef(b.path),
          }, h('span', { html: uiIcon('detach', 13) }), 'Ouvrir') : null)
      ));
    }

    render();
    const off = bus.on('index', () => render());
    return {
      update(next) { favPath = next.path || ''; render(); },
      destroy() { off(); },
    };
  },
});

// ------------------------------------------------------------------ 5. calendar
registerWidget({
  type: 'calendar',
  title: 'Calendrier',
  icon: 'calendar',
  description: 'Calendrier mensuel ouvrant la note quotidienne d’un simple clic.',
  defaultSize: { cols: 4, rows: 2 },
  minSize: { cols: 3, rows: 2 },
  defaults: {},
  mount(container, config, host) {
    const now = new Date();
    let year = now.getFullYear();
    let month = now.getMonth();

    const title = h('span.w-cal-title');
    const prevBtn = iconButton('back', 'Mois précédent', () => { month--; if (month < 0) { month = 11; year--; } render(); });
    const nextBtn = iconButton('forward', 'Mois suivant', () => { month++; if (month > 11) { month = 0; year++; } render(); });
    const todayBtn = h('button.btn.small', {
      type: 'button',
      onClick: () => openDailyDate(new Date()),
    }, 'Aujourd’hui');

    const grid = h('div.w-cal-grid');
    const root = h('div.w-calendar', h('div.w-toolbar', prevBtn, title, nextBtn, todayBtn), grid);
    container.append(root);

    async function openDailyDate(dateObj) {
      const y = dateObj.getFullYear();
      const m = String(dateObj.getMonth() + 1).padStart(2, '0');
      const d = String(dateObj.getDate()).padStart(2, '0');
      try {
        const res = await api('/api/daily', { method: 'POST', body: { date: `${y}-${m}-${d}` } });
        await app.workspace?.waitFor?.(res.path);
        host.openPath(res.path);
      } catch (err) { reportError(err); }
    }

    function dailyPathsForMonth() {
      const folder = (app.settings?.dailyFolder || 'Journal').replace(/\/+$/, '').toLowerCase();
      const prefix = folder ? `${folder}/` : '';
      const hitDates = new Set();
      for (const entry of store.notes()) {
        if (prefix && !entry.path.toLowerCase().startsWith(prefix)) continue;
        const m = /(\d{4})-(\d{2})-(\d{2})/.exec(Meta.stem(entry.path));
        if (m) hitDates.add(`${m[1]}-${m[2]}-${m[3]}`);
      }
      return hitDates;
    }

    function render() {
      const monthLabel = new Date(year, month, 1).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
      title.textContent = monthLabel.charAt(0).toUpperCase() + monthLabel.slice(1);
      const first = new Date(year, month, 1);
      const offset = (first.getDay() + 6) % 7; // Monday = 0
      const daysInMonth = new Date(year, month + 1, 0).getDate();
      const existing = dailyPathsForMonth();
      const todayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

      const cells = ['L', 'M', 'M', 'J', 'V', 'S', 'D'].map((d) => h('div.w-cal-dow', d));
      for (let i = 0; i < offset; i++) cells.push(h('div.w-cal-pad'));
      for (let day = 1; day <= daysInMonth; day++) {
        const key = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        const isToday = key === todayKey;
        const hasNote = existing.has(key);
        cells.push(h(`button.w-cal-day${isToday ? '.is-today' : ''}${hasNote ? '.has-note' : ''}`, {
          type: 'button',
          title: `Note du ${day} ${monthLabel}`,
          onClick: () => openDailyDate(new Date(year, month, day)),
        }, String(day)));
      }
      grid.replaceChildren(...cells);
    }

    render();
    const off = bus.on('index', () => render());
    return { destroy() { off(); } };
  },
});

// ------------------------------------------------------------------ 6. quick-access
registerWidget({
  type: 'quick-access',
  title: 'Accès rapide',
  icon: 'external',
  description: 'Raccourcis épinglés vers dossiers, fichiers, applications et URLs.',
  defaultSize: { cols: 4, rows: 2 },
  minSize: { cols: 3, rows: 2 },
  defaults: {},
  mount(container, config, host) {
    const list = h('div.w-list');
    const addBtn = h('button.btn.small', {
      type: 'button',
      hidden: isRemote,
      onClick: async () => {
        if (app.quickAccess?.openAddDialog) {
          await app.quickAccess.openAddDialog();
          load();
          return;
        }
        try {
          const mod = await import('../quick-access.js');
          if (mod?.quickAccessUi?.openAddDialog) {
            await mod.quickAccessUi.openAddDialog();
            load();
            return;
          }
        } catch {}
        const url = window.prompt('URL ou chemin à ajouter en accès rapide :');
        if (!url) return;
        try {
          await api('/api/quick-access', {
            method: 'POST',
            body: { label: url.replace(/^https?:\/\//, '').slice(0, 32), kind: /^https?:\/\//i.test(url) ? 'url' : 'file', target: url },
          });
          load();
        } catch (err) { reportError(err); }
      },
    }, h('span', { html: icon('plus', 14) }), 'Ajouter');

    const root = h('div.w-quick-access', h('div.w-toolbar', h('span.w-status-text', 'Raccourcis'), addBtn), list);
    container.append(root);

    async function load() {
      if (isRemote) {
        const bms = (app.bookmarks || []).filter((p) => store.has(p)).slice(0, 8);
        if (!bms.length) {
          list.replaceChildren(h('div.w-empty', 'Ajoutez des signets pour y accéder ici.'));
          return;
        }
        list.replaceChildren(...bms.map((p) =>
          h('button.w-row', {
            type: 'button',
            onClick: (e) => host.openPath(p, { newTab: e.ctrlKey || e.metaKey }),
          },
          h('span.w-row-icon', { html: icon('bookmark', 14) }),
          h('span.w-row-main', h('span.w-row-title', noteTitle(p)), h('span.w-row-sub', Meta.dirName(p))))
        ));
        return;
      }
      try {
        const data = await api('/api/quick-access');
        const items = Array.isArray(data.items) ? data.items : [];
        if (!items.length) {
          list.replaceChildren(h('div.w-empty', 'Aucun raccourci. Ajoutez des dossiers, applications ou sites utiles.'));
          return;
        }
        list.replaceChildren(...items.slice(0, 12).map((item) =>
          h('button.w-row', {
            type: 'button',
            title: item.target,
            onClick: async () => {
              try {
                if (item.kind === 'url' && /^https?:\/\//i.test(item.target)) {
                  host.openWeb(item.target, item.label);
                } else if (item.kind === 'note' && app.quickAccess?.openItem) {
                  await app.quickAccess.openItem(item);
                } else {
                  await api('/api/quick-access/open', { method: 'POST', body: { id: item.id } });
                }
              } catch (err) { reportError(err); }
            },
          },
          h('span.w-row-icon', { html: item.kind === 'url' ? uiIcon('globe', 14) : icon(item.kind === 'folder' ? 'folder' : 'external', 14) }),
          h('span.w-row-main',
            h('span.w-row-title', item.label || item.target),
            item.group ? h('span.w-row-sub', item.group) : null))
        ));
      } catch {
        // Fallback when quick-access API is not registered yet: show bookmarks from vault.
        const bms = (app.bookmarks || []).filter((p) => store.has(p)).slice(0, 8);
        if (!bms.length) {
          list.replaceChildren(h('div.w-empty', 'Ajoutez des raccourcis ou signets pour y accéder ici.'));
          return;
        }
        list.replaceChildren(...bms.map((p) =>
          h('button.w-row', {
            type: 'button',
            onClick: (e) => host.openPath(p, { newTab: e.ctrlKey || e.metaKey }),
          },
          h('span.w-row-icon', { html: icon('bookmark', 14) }),
          h('span.w-row-main', h('span.w-row-title', noteTitle(p)), h('span.w-row-sub', Meta.dirName(p))))
        ));
      }
    }

    load();
    const off = bus.on('quick-access', () => load());
    return { destroy() { off(); } };
  },
});

// ------------------------------------------------------------------ 7. inbox
registerWidget({
  type: 'inbox',
  title: 'Boîte de réception',
  icon: 'inbox',
  description: 'Mini Drop Zone pour déposer fichiers, liens ou notes à trier plus tard.',
  defaultSize: { cols: 4, rows: 2 },
  minSize: { cols: 3, rows: 2 },
  defaults: {},
  mount(container, config, host) {
    const list = h('div.w-list');
    const dropHint = h('div.w-drop-zone', { tabIndex: 0 },
      h('span', { html: uiIcon('inbox', 18) }),
      h('span', 'Déposez un fichier, une image ou un lien ici'));

    const quickAdd = h('button.btn.small', {
      type: 'button',
      onClick: async () => {
        const text = window.prompt('Ajouter une note ou URL rapide à la boîte de réception :');
        if (!text || !text.trim()) return;
        try {
          await api('/api/inbox/item', { method: 'POST', body: { text: text.trim(), kind: /^https?:\/\//i.test(text.trim()) ? 'url' : 'text' } });
          load();
        } catch (err) { reportError(err); }
      },
    }, h('span', { html: icon('plus', 14) }), 'Capturer');

    const root = h('div.w-inbox', h('div.w-toolbar', h('span.w-status-text', 'Drop Zone'), quickAdd), dropHint, list);
    container.append(root);

    dropHint.addEventListener('dragover', (e) => { e.preventDefault(); dropHint.classList.add('is-over'); });
    dropHint.addEventListener('dragleave', () => dropHint.classList.remove('is-over'));
    dropHint.addEventListener('drop', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      dropHint.classList.remove('is-over');
      try {
        if (app.dropzone?.handleDropEvent) {
          await app.dropzone.handleDropEvent(e);
          load();
          return;
        }
        const files = [...(e.dataTransfer?.files || [])];
        if (files.length) {
          for (const file of files) {
            await fetch(`/api/inbox/upload?name=${encodeURIComponent(file.name)}`, {
              method: 'PUT',
              headers: { 'X-Opale': '1' },
              body: file,
            });
          }
          toast(`${files.length} élément(s) envoyé(s) dans la boîte de réception`);
          load();
          return;
        }
        const url = e.dataTransfer?.getData('text/uri-list') || e.dataTransfer?.getData('text/plain');
        if (url && url.trim()) {
          await api('/api/inbox/item', { method: 'POST', body: { text: url.trim(), kind: /^https?:\/\//i.test(url.trim()) ? 'url' : 'text' } });
          load();
        }
      } catch (err) { reportError(err); }
    });

    async function load() {
      if (isRemote) {
        list.replaceChildren(h('div.w-empty', 'Boîte de réception disponible uniquement sur l’ordinateur.'));
        return;
      }
      try {
        const data = await api('/api/inbox');
        const items = Array.isArray(data.items) ? data.items.slice(0, 8) : [];
        if (!items.length) {
          list.replaceChildren(h('div.w-empty', 'Boîte de réception vide.'));
          return;
        }
        list.replaceChildren(...items.map((item) =>
          h('button.w-row', {
            type: 'button',
            onClick: () => {
              if (item.path && store.has(item.path)) host.openPath(item.path);
              else if (item.url) host.openWeb(item.url, item.title || item.url);
            },
          },
          h('span.w-row-icon', { html: icon(item.path ? 'file' : 'link', 14) }),
          h('span.w-row-main',
            h('span.w-row-title', item.title || item.name || item.path || item.text || 'Élément'),
            item.createdAt ? h('span.w-row-sub', relativeTime(item.createdAt)) : null))
        ));
      } catch {
        list.replaceChildren(h('div.w-empty', 'Déposez vos idées et fichiers ici pour les trier ensuite.'));
      }
    }

    load();
    const off = bus.on('inbox', () => load());
    return { destroy() { off(); } };
  },
});

// ------------------------------------------------------------------ 8. palette
registerWidget({
  type: 'palette',
  title: 'Couleurs & Palettes',
  icon: 'palette',
  description: 'Pipette d’écran, historique des couleurs récentes et palettes enregistrées.',
  defaultSize: { cols: 6, rows: 2 },
  minSize: { cols: 3, rows: 2 },
  defaults: {},
  mount(container) {
    const swatches = h('div.w-swatches');
    const palettesList = h('div.w-list');
    const pickBtn = h('button.btn.small.primary', {
      type: 'button',
      onClick: async () => {
        try {
          if (app.colorPicker?.pickFromScreen) {
            await app.colorPicker.pickFromScreen();
            load();
            return;
          }
          if (app.nativeBridge?.capabilities?.screenPicker) {
            const res = await app.nativeBridge.pickScreenColor();
            if (res?.ok && res.hex) {
              await recordColor(res.hex);
              return;
            }
          }
          if (window.EyeDropper) {
            const picked = await new window.EyeDropper().open();
            if (picked?.sRGBHex) await recordColor(picked.sRGBHex);
          } else {
            toast('Pipette écran indisponible dans ce navigateur.');
          }
        } catch (err) {
          if (err?.name !== 'AbortError') reportError(err);
        }
      },
    }, h('span', { html: uiIcon('pipette', 14) }), 'Pipette');

    const root = h('div.w-palette',
      h('div.w-toolbar', h('span.w-status-text', 'Couleurs récentes'), pickBtn),
      swatches,
      palettesList);
    container.append(root);

    async function recordColor(hex) {
      try { await navigator.clipboard.writeText(hex); } catch {}
      try { await api('/api/palettes/history', { method: 'POST', body: { hex } }); bus.emit('palettes'); } catch {}
      toast(`Couleur ${hex} copiée`);
      load();
    }

    function swatchButton(hex) {
      return h('button.w-swatch', {
        type: 'button',
        title: `Copier ${hex}`,
        style: { background: hex },
        onClick: async () => {
          try { await navigator.clipboard.writeText(hex); toast(`${hex} copié`); } catch {}
        },
      }, h('span.w-swatch-label', hex));
    }

    async function load() {
      try {
        const data = await api('/api/palettes');
        const history = Array.isArray(data.history) ? data.history.slice(0, 12) : [];
        const palettes = Array.isArray(data.palettes) ? data.palettes.slice(0, 5) : [];
        swatches.replaceChildren(...(history.length ? history.map((c) => swatchButton(typeof c === 'string' ? c : c.hex)) : ['#fbbf24', '#38bdf8', '#34d399', '#fb7185', '#a78bfa'].map(swatchButton)));
        palettesList.replaceChildren(...(palettes.length ? palettes.map((pal) =>
          h('div.w-pal-row',
            h('span.w-pal-name', pal.name),
            h('div.w-pal-dots', ...(pal.colors || []).slice(0, 8).map((hex) =>
              h('button.w-pal-dot', { type: 'button', title: hex, style: { background: hex }, onClick: () => navigator.clipboard?.writeText(hex).then(() => toast(`${hex} copié`)) })
            )))
        ) : [h('div.w-empty', 'Cliquez sur une pastille pour copier son code HEX.')]));
      } catch {
        swatches.replaceChildren(...['#fbbf24', '#38bdf8', '#34d399', '#fb7185', '#a78bfa', '#f472b6'].map(swatchButton));
        palettesList.replaceChildren(h('div.w-empty', 'Utilisez la pipette pour capturer une couleur à l’écran.'));
      }
    }

    load();
    const off = bus.on('palettes', () => load());
    return { destroy() { off(); } };
  },
});

// ------------------------------------------------------------------ 9. code-pad
registerWidget({
  type: 'code-pad',
  title: 'Bloc de code',
  icon: 'code',
  description: 'Zone de code ou snippet persistant avec copie en un clic.',
  defaultSize: { cols: 6, rows: 2 },
  minSize: { cols: 3, rows: 2 },
  defaults: { language: 'javascript', code: '' },
  configFields: [
    { key: 'language', label: 'Langage', type: 'select', options: [['javascript', 'JavaScript'], ['python', 'Python'], ['glsl', 'GLSL / Shader'], ['bash', 'PowerShell / Shell'], ['json', 'JSON'], ['markdown', 'Markdown']] },
  ],
  mount(container, config, host) {
    let language = config.language || 'javascript';
    const langSelect = h('select.select.w-code-lang', {
      'aria-label': 'Langage du bloc de code',
      onChange: () => { language = langSelect.value; host.updateConfig({ language }); },
    }, ['javascript', 'python', 'glsl', 'bash', 'json', 'markdown'].map((lang) => h('option', { value: lang, selected: lang === language }, lang.toUpperCase())));

    const copyBtn = h('button.btn.small', {
      type: 'button',
      onClick: () => navigator.clipboard?.writeText(area.value).then(() => toast('Snippet copié')),
    }, h('span', { html: icon('copy', 13) }), 'Copier');

    const area = h('textarea.w-code-area', {
      value: config.code || '',
      placeholder: '// Collez ou rédigez un snippet réutilisable…',
      spellcheck: false,
    });
    const saveSoon = debounce(() => host.updateConfig({ code: area.value }), 300);
    area.addEventListener('input', saveSoon);
    area.addEventListener('keydown', (e) => {
      if (e.key === 'Tab') {
        e.preventDefault();
        const start = area.selectionStart;
        area.setRangeText('  ', start, area.selectionEnd, 'end');
        saveSoon();
      }
    });

    const root = h('div.w-code-pad', h('div.w-toolbar', langSelect, h('div.w-spacer'), copyBtn), area);
    container.append(root);

    return {
      update(next) {
        if (next.language && next.language !== language) {
          language = next.language;
          langSelect.value = language;
        }
        if (typeof next.code === 'string' && next.code !== area.value && document.activeElement !== area) {
          area.value = next.code;
        }
      },
      destroy() { saveSoon.flush(); },
    };
  },
});

// ------------------------------------------------------------------ 10. web-embed
registerWidget({
  type: 'web-embed',
  title: 'Raccourcis Web',
  icon: 'globe',
  description: 'Accès rapide vers vos outils web favoris (Google Docs, Figma, Miro, GitHub) dans un volet Opale.',
  defaultSize: { cols: 6, rows: 2 },
  minSize: { cols: 3, rows: 2 },
  defaults: {
    url: 'https://www.figma.com',
    label: 'Figma',
    links: [
      { label: 'Google Docs', url: 'https://docs.google.com' },
      { label: 'Figma', url: 'https://www.figma.com' },
      { label: 'Miro', url: 'https://miro.com' },
      { label: 'GitHub', url: 'https://github.com' },
    ],
  },
  configFields: [
    { key: 'label', label: 'Nom du lien principal', type: 'text', placeholder: 'Ex. Documentation Blender' },
    { key: 'url', label: 'URL HTTPS principale', type: 'text', placeholder: 'https://...' },
  ],
  mount(container, config, host) {
    const urlInput = h('input.text-input.small', {
      type: 'url',
      value: config.url || 'https://github.com',
      placeholder: 'https://...',
      'aria-label': 'URL à ouvrir',
    });
    const openPaneBtn = h('button.btn.small.primary', {
      type: 'button',
      onClick: () => {
        const val = urlInput.value.trim();
        if (!val) return;
        const normalized = /^https?:\/\//i.test(val) ? val : `https://${val}`;
        host.updateConfig({ url: normalized });
        host.openWeb(normalized, config.label || normalized);
      },
    }, 'Ouvrir en volet');

    const shortcuts = Array.isArray(config.links) && config.links.length ? config.links : [
      { label: 'Google Docs', url: 'https://docs.google.com' },
      { label: 'Figma', url: 'https://www.figma.com' },
      { label: 'Miro', url: 'https://miro.com' },
      { label: 'GitHub', url: 'https://github.com' },
    ];

    const grid = h('div.w-web-grid', ...shortcuts.map((item) =>
      h('button.w-web-chip', {
        type: 'button',
        title: item.url,
        onClick: () => host.openWeb(item.url, item.label),
      },
      h('span.w-row-icon', { html: uiIcon('globe', 14) }),
      h('span', item.label))
    ));

    const root = h('div.w-web-embed',
      h('div.w-toolbar', urlInput, openPaneBtn),
      grid);
    container.append(root);

    urlInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); openPaneBtn.click(); }
    });

    return {
      update(next) {
        if (next.url && next.url !== urlInput.value && document.activeElement !== urlInput) {
          urlInput.value = next.url;
        }
      },
    };
  },
});

export function registerBuiltinWidgets() {
  // All 10 widgets are registered on module evaluation; helper exposed for clarity.
  return true;
}
