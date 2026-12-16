// Opale — desktop floating sticky notes backed by real Markdown files.
import { api, app, bus, debounce, h, icon, iconButton, Meta, openModal, reportError, toast } from './core.js';
import { nativeBridge } from './native-bridge.js';
import { docSync } from './doc-sync.js';

const COLORS = [
  { id: 'yellow', label: 'Jaune' },
  { id: 'mint', label: 'Menthe' },
  { id: 'lavender', label: 'Lavande' },
  { id: 'coral', label: 'Corail' },
  { id: 'sky', label: 'Ciel' },
  { id: 'slate', label: 'Ardoise' },
];

function ensureWindowsStylesheet() {
  if (typeof document === 'undefined') return;
  if (document.querySelector('link[href*="/css/windows.css"]')) return;
  document.head.append(h('link', { rel: 'stylesheet', href: '/css/windows.css' }));
}

function readParam(params, key, fallback = '') {
  if (!params) return fallback;
  if (typeof params.get === 'function') {
    const val = params.get(key);
    return val === null ? fallback : val;
  }
  return params[key] !== undefined ? params[key] : fallback;
}

function applyThemeFromSettings(settings) {
  if (!settings || typeof document === 'undefined') return;
  if (settings.theme) document.documentElement.dataset.theme = settings.theme === 'light' ? 'light' : 'dark';
  if (settings.accent) document.documentElement.style.setProperty('--accent', settings.accent);
}

function parseChecklist(body) {
  const lines = String(body || '').split('\n');
  const tasks = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*[-*+]\s+\[)([ xX])(\]\s*)(.*)$/.exec(lines[i]);
    if (m) {
      tasks.push({ lineIndex: i, done: m[2].toLowerCase() === 'x', label: m[4] });
    }
  }
  return tasks;
}

function toggleChecklistLine(body, lineIndex) {
  const lines = String(body || '').split('\n');
  if (lineIndex < 0 || lineIndex >= lines.length) return body;
  lines[lineIndex] = lines[lineIndex].replace(/^(\s*[-*+]\s+\[)([ xX])(\])/, (_, pre, mark, post) => {
    return `${pre}${mark.toLowerCase() === 'x' ? ' ' : 'x'}${post}`;
  });
  return lines.join('\n');
}

export async function openFloatingNote(path, opts = {}) {
  if (!path) throw new Error('Chemin de note flottante manquant.');
  await nativeBridge.init();
  const query = new URLSearchParams({ window: 'floating-note', path });
  if (opts.color) query.set('color', opts.color);
  if (opts.opacity !== undefined) query.set('opacity', String(opts.opacity));
  if (opts.topmost === false) query.set('topmost', '0');

  return nativeBridge.openWindow({
    id: opts.id || `floating-note:${path}`,
    kind: 'floating-note',
    url: `/?${query.toString()}`,
    title: opts.title || Meta.stem(path),
    frameless: true,
    topmost: opts.topmost !== false,
    opacity: opts.opacity ?? 1,
    skipTaskbar: opts.skipTaskbar !== undefined ? !!opts.skipTaskbar : false,
    w: opts.w || 340,
    h: opts.h || 330,
    x: opts.x,
    y: opts.y,
  });
}

export async function createFloatingNote(opts = {}) {
  const created = await api('/api/floating-notes', {
    method: 'POST',
    body: {
      title: opts.title || 'Note flottante',
      color: opts.color || 'yellow',
      content: opts.content || '',
      topmost: opts.topmost !== false,
      opacity: opts.opacity ?? 1,
      x: opts.x,
      y: opts.y,
      w: opts.w,
      h: opts.h,
    },
  });
  docSync.notifyFloatingNoteMeta(created.path, { color: created.color, floating: true });
  await openFloatingNote(created.path, {
    ...opts,
    title: created.title,
    color: created.color,
  });
  return created;
}

export async function openFloatingNotesManager() {
  ensureWindowsStylesheet();
  let selectedColor = 'yellow';
  const titleInput = h('input.text-input', {
    type: 'text',
    placeholder: 'Titre de la nouvelle note flottante…',
    'aria-label': 'Titre de la nouvelle note flottante',
  });

  const listEl = h('div.fn-manager-list', h('p.empty-state', 'Chargement…'));
  const swatchRow = h('div.fn-colors',
    ...COLORS.map((c) => h('button.fn-swatch', {
      type: 'button',
      title: c.label,
      'aria-label': c.label,
      dataset: { color: c.id },
      class: c.id === selectedColor ? 'active' : '',
      onClick: (e) => {
        selectedColor = c.id;
        for (const s of swatchRow.querySelectorAll('.fn-swatch')) s.classList.toggle('active', s === e.currentTarget);
      },
    }))
  );

  let modal = null;

  async function refresh() {
    try {
      const data = await api('/api/floating-notes');
      const notes = data.notes || [];
      if (!notes.length) {
        listEl.replaceChildren(h('p.empty-state', 'Aucune note flottante pour le moment. Créez-en une ci-dessus !'));
        return;
      }
      listEl.replaceChildren(...notes.map((note) =>
        h('div.fn-card', { dataset: { noteColor: note.color || 'yellow' } },
          h('div.fn-card-title', note.title || Meta.stem(note.path)),
          h('div.fn-card-preview', note.preview || 'Note vide…'),
          h('div.fn-card-actions',
            h('button.btn.small.primary', {
              type: 'button',
              onClick: () => openFloatingNote(note.path, { color: note.color, topmost: note.topmost, opacity: note.opacity }).catch(reportError),
            }, 'Post-it'),
            h('button.btn.small', {
              type: 'button',
              onClick: () => {
                app.workspace?.openPath?.(note.path);
                modal?.close();
              },
            }, 'Ouvrir')
          )
        )
      ));
    } catch (err) {
      listEl.replaceChildren(h('p.field-error', err.message || String(err)));
    }
  }

  const doCreate = async () => {
    try {
      const title = titleInput.value.trim() || 'Note flottante';
      await createFloatingNote({ title, color: selectedColor });
      titleInput.value = '';
      await refresh();
    } catch (err) {
      reportError(err);
    }
  };
  titleInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doCreate(); } });

  const body = h('div.fn-manager',
    h('div.fn-manager-create',
      titleInput,
      swatchRow,
      h('button.btn.primary', { type: 'button', onClick: doCreate }, '+ Nouveau post-it')
    ),
    listEl
  );

  modal = openModal({
    title: 'Notes flottantes',
    body,
    footer: [h('button.btn', { type: 'button', onClick: () => modal.close() }, 'Fermer')],
  });

  await refresh();
  return modal;
}

export async function mountFloatingNoteWindow(root, params = null) {
  ensureWindowsStylesheet();
  const search = params || (typeof location !== 'undefined' ? new URLSearchParams(location.search) : {});
  let path = String(readParam(search, 'path', '')).trim();
  if (!path) {
    root.replaceChildren(h('div.empty-state', h('p', 'Aucune note indiquée.')));
    return null;
  }

  await nativeBridge.init();
  docSync.init();

  try {
    const state = await api('/api/state');
    if (state.settings) {
      app.settings = state.settings;
      applyThemeFromSettings(state.settings);
    }
  } catch {}

  const state = {
    color: readParam(search, 'color', 'yellow') || 'yellow',
    topmost: readParam(search, 'topmost', '1') !== '0',
    opacity: Math.max(0.2, Math.min(1, Number(readParam(search, 'opacity', '1')) || 1)),
    mtime: 0,
    frontmatter: { floating: true, color: 'yellow' },
    bodyText: '',
    savedRaw: '',
    saving: false,
    savePromise: null,
    saveAgain: false,
    conflict: false,
    dirty: false,
  };

  const titleInput = h('input.fn-title', {
    type: 'text',
    value: Meta.stem(path),
    'aria-label': 'Titre de la note flottante',
    spellcheck: false,
  });

  const statusEl = h('span', 'Chargement…');
  const btnTopmost = iconButton('pin', 'Toujours au premier plan', () => setTopmost(!state.topmost));
  const btnAddTask = iconButton('check', 'Ajouter une tâche (- [ ])', () => appendTask());
  const btnOpenOpale = iconButton('external', 'Ouvrir dans Opale', () => openInOpale());
  const btnClose = iconButton('x', 'Fermer la note flottante', () => closeSelf());

  const header = h('div.fn-header',
    {
      onPointerdown: (e) => {
        if (e.button !== 0 || e.target.closest('button, input')) return;
        nativeBridge.startDrag('self').catch(() => {});
      },
    },
    titleInput,
    h('div.fn-actions', btnTopmost, btnAddTask, btnOpenOpale, btnClose)
  );

  const opacityLabel = h('span', `${Math.round(state.opacity * 100)} %`);
  const opacitySlider = h('input', {
    type: 'range',
    min: '20',
    max: '100',
    step: '5',
    value: String(Math.round(state.opacity * 100)),
    'aria-label': 'Opacité du post-it',
    onInput: (e) => setOpacity(Number(e.target.value) / 100),
  });

  const swatches = COLORS.map((c) => h('button.fn-swatch', {
    type: 'button',
    title: c.label,
    'aria-label': `Couleur ${c.label}`,
    dataset: { color: c.id },
    onClick: () => setColor(c.id),
  }));

  const subbar = h('div.fn-subbar',
    h('div.fn-colors', ...swatches),
    h('label.fn-opacity-wrap', opacitySlider, opacityLabel)
  );

  const editor = h('textarea.fn-editor', {
    placeholder: 'Écrivez votre note ici…\nAstuce : « - [ ] tâche » crée une case à cocher cliquable.',
    'aria-label': 'Contenu de la note flottante',
  });

  const conflictBanner = h('div.fn-conflict', { hidden: true });
  const tasksWrap = h('div.fn-tasks', { hidden: true });
  const footer = h('div.fn-footer',
    statusEl,
    h('span', 'Ctrl+Molette : opacité')
  );

  const winEl = h('div.fn-window',
    { dataset: { noteColor: state.color } },
    header,
    subbar,
    conflictBanner,
    h('div.fn-body', editor, tasksWrap),
    footer
  );

  root.replaceChildren(winEl);

  function renderVisualMeta() {
    winEl.dataset.noteColor = state.color;
    for (const sw of swatches) {
      sw.classList.toggle('active', sw.dataset.color === state.color);
    }
    btnTopmost.classList.toggle('active', state.topmost);
    btnTopmost.setAttribute('aria-pressed', String(state.topmost));
    const pct = Math.round(state.opacity * 100);
    opacitySlider.value = String(pct);
    opacityLabel.textContent = `${pct} %`;
    if (!nativeBridge.isNative) winEl.style.opacity = String(state.opacity);
  }

  function renderTasks() {
    const tasks = parseChecklist(state.bodyText);
    if (!tasks.length) {
      tasksWrap.hidden = true;
      tasksWrap.replaceChildren();
      return;
    }
    tasksWrap.hidden = false;
    const doneCount = tasks.filter((t) => t.done).length;
    tasksWrap.replaceChildren(
      h('div.fn-tasks-head', h('span', `Tâches (${doneCount}/${tasks.length})`)),
      ...tasks.map((task) =>
        h(`label.fn-task-item${task.done ? '.is-done' : ''}`,
          h('input', {
            type: 'checkbox',
            checked: task.done,
            onChange: () => {
              state.bodyText = toggleChecklistLine(state.bodyText, task.lineIndex);
              editor.value = state.bodyText;
              renderTasks();
              markDirty();
            },
          }),
          h('span', task.label || 'Tâche')
        )
      )
    );
  }

  function buildFullContent() {
    const fm = { ...state.frontmatter, floating: true, color: state.color, topmost: state.topmost, opacity: state.opacity };
    return Meta.withFrontmatter(state.bodyText, fm);
  }

  const saveDebounced = debounce(() => saveNow(), 350);

  function hideConflictBanner() {
    state.conflict = false;
    conflictBanner.hidden = true;
    conflictBanner.replaceChildren();
  }

  function showConflictBanner(current) {
    state.conflict = true;
    statusEl.textContent = 'Conflit détecté';
    conflictBanner.hidden = false;
    conflictBanner.replaceChildren(
      h('span.fn-conflict-msg', 'Modifiée ailleurs sur le disque.'),
      h('div.fn-conflict-actions',
        h('button.btn.small', {
          type: 'button',
          onClick: () => {
            hideConflictBanner();
            state.dirty = false;
            applyLoadedContent(current.content, current.mtime);
            nativeBridge.updateWindow('self', { topmost: state.topmost, opacity: state.opacity }).catch(() => {});
            statusEl.textContent = 'Enregistré';
          },
        }, 'Charger version disque'),
        h('button.btn.small.primary', {
          type: 'button',
          onClick: async () => {
            state.mtime = current.mtime;
            hideConflictBanner();
            state.dirty = true;
            await saveNow();
          },
        }, 'Garder ma version')
      )
    );
  }

  function markDirty() {
    state.dirty = true;
    if (!state.conflict) {
      statusEl.textContent = 'Enregistrement…';
      saveDebounced();
    }
  }

  async function saveNow() {
    if (state.saving) {
      if (state.dirty) state.saveAgain = true;
      return state.savePromise;
    }
    if (!state.dirty || state.conflict) return;
    const content = buildFullContent();
    if (content === state.savedRaw) {
      state.dirty = false;
      statusEl.textContent = 'Enregistré';
      return;
    }
    state.saving = true;
    state.dirty = false;
    state.saveAgain = false;
    const run = (async () => {
      try {
        const res = await api('/api/note', {
          method: 'PUT',
          body: { path, content, baseMtime: state.mtime || undefined },
          keepalive: !!app.unloading && content.length < 60000,
        });
        state.mtime = res.mtime;
        state.savedRaw = content;
        statusEl.textContent = 'Enregistré';
        docSync.notifyNoteSaved(path, { mtime: res.mtime, content });
      } catch (err) {
        if (err.code === 'conflict' && err.data && err.data.current) {
          state.dirty = true;
          showConflictBanner(err.data.current);
        } else {
          state.dirty = true;
          statusEl.textContent = 'Erreur de sauvegarde';
          reportError(err);
        }
      } finally {
        state.saving = false;
        state.savePromise = null;
        if (state.dirty && !state.conflict) {
          if (state.saveAgain) {
            state.saveAgain = false;
            await saveNow();
          } else {
            saveDebounced();
          }
        }
      }
    })();
    state.savePromise = run;
    return run;
  }

  async function loadNote() {
    try {
      const file = await api(`/api/note?path=${encodeURIComponent(path)}`);
      applyLoadedContent(file.content, file.mtime);
      statusEl.textContent = 'Enregistré';
    } catch (err) {
      statusEl.textContent = 'Introuvable';
      reportError(err);
    }
  }

  function applyLoadedContent(rawContent, mtime) {
    state.mtime = mtime || state.mtime;
    state.savedRaw = rawContent;
    const split = Meta.splitFrontmatter(rawContent || '');
    const fm = split.yaml !== null ? Meta.parseYaml(split.yaml) : {};
    state.frontmatter = { ...fm, floating: true };
    if (fm.color && COLORS.some((c) => c.id === fm.color)) state.color = fm.color;
    if (typeof fm.topmost === 'boolean') state.topmost = fm.topmost;
    if (Number.isFinite(Number(fm.opacity))) state.opacity = Math.max(0.2, Math.min(1, Number(fm.opacity)));
    state.bodyText = split.body || '';
    editor.value = state.bodyText;
    titleInput.value = typeof fm.title === 'string' && fm.title.trim() ? fm.title.trim() : Meta.stem(path);
    renderVisualMeta();
    renderTasks();
  }

  async function persistMeta(patch) {
    saveDebounced.flush();
    await saveNow();
    if (state.conflict) return;
    try {
      const res = await api('/api/floating-notes/meta', {
        method: 'PUT',
        body: { path, ...patch, baseMtime: state.mtime || undefined },
      });
      state.mtime = res.mtime;
      state.frontmatter = res.meta || state.frontmatter;
      if (!state.dirty) {
        state.savedRaw = buildFullContent();
        statusEl.textContent = 'Enregistré';
      }
      docSync.notifyFloatingNoteMeta(path, { ...(res.meta || patch), mtime: res.mtime });
    } catch (err) {
      if (err.code === 'conflict' && err.data && err.data.current) {
        showConflictBanner(err.data.current);
      } else {
        reportError(err);
      }
    }
  }

  async function setColor(colorId) {
    state.color = colorId;
    renderVisualMeta();
    await persistMeta({ color: colorId });
  }

  async function setTopmost(next) {
    state.topmost = !!next;
    renderVisualMeta();
    try { await nativeBridge.updateWindow('self', { topmost: state.topmost }); } catch {}
    await persistMeta({ topmost: state.topmost });
  }

  async function setOpacity(next) {
    state.opacity = Math.max(0.2, Math.min(1, Math.round(Number(next) * 20) / 20));
    renderVisualMeta();
    try { await nativeBridge.updateWindow('self', { opacity: state.opacity }); } catch {}
    markDirty();
  }

  function appendTask() {
    const prefix = state.bodyText && !state.bodyText.endsWith('\n') ? '\n' : '';
    state.bodyText = `${state.bodyText}${prefix}- [ ] `;
    editor.value = state.bodyText;
    editor.focus();
    editor.setSelectionRange(editor.value.length, editor.value.length);
    renderTasks();
    markDirty();
  }

  async function renameFromTitle() {
    const wanted = titleInput.value.trim();
    if (!wanted || wanted === Meta.stem(path)) return;
    const dir = Meta.dirName(path);
    const target = Meta.joinPath(dir, `${wanted.replace(/[<>:"|?*\u0000-\u001f/\\]+/g, ' ').trim()}.md`);
    try {
      const res = await api('/api/rename', { method: 'POST', body: { from: path, to: target } });
      if (res && res.to) {
        path = res.to;
        titleInput.value = Meta.stem(path);
        nativeBridge.updateWindow('self', { title: titleInput.value }).catch(() => {});
        docSync.notifyFloatingNoteMeta(path, { renamedFrom: res.from });
      }
    } catch {
      await persistMeta({ title: wanted });
    }
  }

  async function openInOpale() {
    saveDebounced.flush();
    await saveNow();
    docSync.send('open-in-opale', { path });
    try { await nativeBridge.focusWindow('main'); } catch {}
  }

  async function closeSelf() {
    saveDebounced.flush();
    await saveNow();
    try { await nativeBridge.closeWindow('self'); } catch {}
  }

  editor.addEventListener('input', () => {
    state.bodyText = editor.value;
    renderTasks();
    markDirty();
  });

  // Auto-continue markdown checklist on Enter
  editor.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.ctrlKey || e.altKey) return;
    const pos = editor.selectionStart;
    if (pos !== editor.selectionEnd) return;
    const before = editor.value.slice(0, pos);
    const lineStart = before.lastIndexOf('\n') + 1;
    const line = before.slice(lineStart);
    const match = /^(\s*[-*+]\s+\[[ xX]\]\s+)(.*)$/.exec(line);
    if (!match) return;
    e.preventDefault();
    if (!match[2].trim()) {
      // Empty task item -> exit list
      const nextVal = editor.value.slice(0, lineStart) + editor.value.slice(pos);
      editor.value = nextVal;
      editor.setSelectionRange(lineStart, lineStart);
    } else {
      const insert = '\n' + match[1].replace(/\[[xX]\]/, '[ ]');
      const nextVal = editor.value.slice(0, pos) + insert + editor.value.slice(pos);
      editor.value = nextVal;
      const nextPos = pos + insert.length;
      editor.setSelectionRange(nextPos, nextPos);
    }
    state.bodyText = editor.value;
    renderTasks();
    markDirty();
  });

  titleInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); titleInput.blur(); editor.focus(); }
  });
  titleInput.addEventListener('blur', () => { renameFromTitle(); });

  const onWheel = (e) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    setOpacity(state.opacity + (e.deltaY < 0 ? 0.05 : -0.05));
  };
  winEl.addEventListener('wheel', onWheel, { passive: false });

  const onPageHide = () => {
    app.unloading = true;
    saveDebounced.flush();
    saveNow();
  };
  window.addEventListener('pagehide', onPageHide);

  const handleExternalSaved = async (msg) => {
    if (!msg || msg.path !== path) return;
    if (msg.mtime && msg.mtime === state.mtime) return;
    if (!state.dirty && !state.saving) {
      await loadNote();
      nativeBridge.updateWindow('self', { topmost: state.topmost, opacity: state.opacity }).catch(() => {});
    }
  };
  const offSyncSave = docSync.on('note:save', handleExternalSaved);
  const offSyncSaved = docSync.on('note:saved', handleExternalSaved);
  const offSyncMeta = docSync.on('floating-note:meta', async (msg) => {
    if (!msg || msg.path !== path || !msg.meta) return;
    if (msg.meta.mtime && msg.meta.mtime === state.mtime) return;
    if (!state.dirty && !state.saving) {
      if (msg.meta.color) state.color = msg.meta.color;
      if (typeof msg.meta.topmost === 'boolean') state.topmost = msg.meta.topmost;
      if (Number.isFinite(Number(msg.meta.opacity))) state.opacity = msg.meta.opacity;
      renderVisualMeta();
      nativeBridge.updateWindow('self', { topmost: state.topmost, opacity: state.opacity }).catch(() => {});
      await loadNote();
    }
  });
  const offIndex = bus.on('index', async (change) => {
    if (!change) return;
    const upserted = (change.upserts || []).find((entry) => entry.path === path);
    if (upserted && upserted.mtime !== state.mtime && !state.dirty && !state.saving) {
      await loadNote();
      nativeBridge.updateWindow('self', { topmost: state.topmost, opacity: state.opacity }).catch(() => {});
    }
  });

  renderVisualMeta();
  await loadNote();
  nativeBridge.updateWindow('self', { topmost: state.topmost, opacity: state.opacity }).catch(() => {});

  return {
    destroy() {
      saveDebounced.flush();
      window.removeEventListener('pagehide', onPageHide);
      winEl.removeEventListener('wheel', onWheel);
      offSyncSave();
      offSyncSaved();
      offSyncMeta();
      offIndex();
    },
  };
}

app.floatingNotes = {
  create: createFloatingNote,
  open: openFloatingNote,
  manager: openFloatingNotesManager,
};
