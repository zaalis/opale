// Opale — Assistant IA Contextuel : panneau latéral droit, streaming SSE,
// aperçu diff, actions sûres et intégration dans la palette de commandes (:).
import {
  api,
  app,
  bus,
  confirmDialog,
  debounce,
  fuzzy,
  h,
  icon,
  iconButton,
  Markdown,
  Meta,
  promptText,
  reportError,
  toast,
} from './core.js';
import { store } from './store.js';
import { isRemote } from './remote.js';

const STORAGE_KEY = 'opale.assistant.model';
const CHAT_STORAGE_KEY = 'opale.assistant.chats';
const MAX_SAVED_CHATS = 10;
const MAX_CHAT_MESSAGES = 30;
const MAX_CHAT_MESSAGE_CHARS = 6000;
const MAX_HISTORY_CHARS = 16000;
const MAX_HISTORY_MESSAGES = 24;

const QUICK_ACTIONS = [
  { id: 'summarize', label: 'Résumer', icon: 'outline', detail: 'Points clés de la note ou sélection' },
  { id: 'organize', label: 'Structurer', icon: 'layers', detail: 'Réorganiser en Markdown propre' },
  { id: 'tasks', label: 'Extraire tâches', icon: 'check', detail: 'Liste de tâches - [ ]' },
  { id: 'explain', label: 'Expliquer', icon: 'info', detail: 'Explication claire du passage' },
  { id: 'rewrite', label: 'Réécrire', icon: 'pencil', detail: 'Améliorer style et fluidité' },
  { id: 'project-structure', label: 'Structure projet', icon: 'folder-plus', detail: 'Dossier, notes et moodboard' },
];

function countWords(text) {
  const matches = String(text || '').trim().match(/\S+/g);
  return matches ? matches.length : 0;
}

function loadSavedChoice() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveChoice(provider, model) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ provider, model }));
  } catch {}
}

function makeChat() {
  return { id: crypto.randomUUID(), title: 'Nouvelle conversation', messages: [], updatedAt: Date.now() };
}

function normalizeChats(raw) {
  const chats = Array.isArray(raw?.chats) ? raw.chats.slice(0, MAX_SAVED_CHATS).map((chat) => ({
    id: String(chat?.id || crypto.randomUUID()),
    title: String(chat?.title || 'Conversation').slice(0, 80),
    updatedAt: Number(chat?.updatedAt || Date.now()),
    messages: (Array.isArray(chat?.messages) ? chat.messages : []).slice(-MAX_CHAT_MESSAGES).flatMap((message) => {
      if (!message || !['user', 'assistant'].includes(message.role)) return [];
      const text = String(message.text || '').slice(0, MAX_CHAT_MESSAGE_CHARS);
      if (!text && !(message.role === 'assistant' && message.streaming)) return [];
      return [{
        id: String(message.id || crypto.randomUUID()),
        role: message.role,
        text,
        action: String(message.action || ''),
        context: String(message.context || '').slice(0, 120),
        streaming: !!message.streaming,
      }];
    }),
  })).sort((a, b) => b.updatedAt - a.updatedAt) : [];
  if (!chats.length) chats.push(makeChat());
  const currentId = chats.some((chat) => chat.id === raw?.currentId) ? raw.currentId : chats[0].id;
  return { chats, currentId };
}

function loadChats() {
  try {
    const raw = localStorage.getItem(CHAT_STORAGE_KEY);
    return normalizeChats(raw ? JSON.parse(raw) : null);
  } catch {
    return normalizeChats(null);
  }
}

function saveChats(chats, currentId) {
  try {
    const compact = normalizeChats({ chats, currentId });
    localStorage.setItem(CHAT_STORAGE_KEY, JSON.stringify(compact));
  } catch {}
}

function boundedHistory(messages) {
  let total = 0;
  const history = [];
  for (const message of messages.slice(-MAX_HISTORY_MESSAGES)) {
    if (!message || !['user', 'assistant'].includes(message.role) || !String(message.text || '').trim()) continue;
    const left = MAX_HISTORY_CHARS - total;
    if (left <= 0) break;
    const text = String(message.text).slice(0, Math.min(MAX_CHAT_MESSAGE_CHARS, left));
    history.push({ role: message.role, text });
    total += text.length;
  }
  return history;
}

function extractBoardContext(view) {
  const elements = view?.doc?.elements;
  if (!Array.isArray(elements) || !elements.length) return '';
  const Board = window.OpaleBoard;
  const lines = [];
  for (const el of elements) {
    let text = '';
    if (Board && typeof Board.fallbackText === 'function') {
      text = Board.fallbackText(el);
    } else if (el?.data) {
      text = el.data.text || el.data.title || el.data.code || el.data.url || '';
    }
    text = String(text || '').trim();
    if (text) lines.push(text);
  }
  return lines.join('\n\n');
}

// Diff ligne à ligne basé sur LCS pour prévisualiser les remplacements.
function computeLineDiff(beforeText, afterText) {
  const a = String(beforeText || '').replace(/\r\n?/g, '\n').split('\n');
  const b = String(afterText || '').replace(/\r\n?/g, '\n').split('\n');
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;

  const midA = a.slice(pre, a.length - suf);
  const midB = b.slice(pre, b.length - suf);
  const n = midA.length;
  const m = midB.length;
  const rows = [];

  for (let i = 0; i < pre; i++) rows.push({ kind: 'ctx', text: a[i] });

  if (n * m > 250000) {
    for (const line of midA) rows.push({ kind: 'del', text: line });
    for (const line of midB) rows.push({ kind: 'add', text: line });
  } else {
    const width = m + 1;
    const table = new Uint32Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        table[i * width + j] =
          midA[i] === midB[j]
            ? table[(i + 1) * width + j + 1] + 1
            : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && midA[i] === midB[j]) {
        rows.push({ kind: 'ctx', text: midA[i] });
        i++;
        j++;
      } else if (j < m && (i >= n || table[i * width + j + 1] >= table[(i + 1) * width + j])) {
        rows.push({ kind: 'add', text: midB[j] });
        j++;
      } else {
        rows.push({ kind: 'del', text: midA[i] });
        i++;
      }
    }
  }

  for (let i = a.length - suf; i < a.length; i++) rows.push({ kind: 'ctx', text: a[i] });
  return rows;
}

function parsePlanFromText(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  const candidates = [text];
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  if (fenced && fenced[1]) candidates.push(fenced[1].trim());
  const first = text.indexOf('{');
  const last = text.lastIndexOf('}');
  if (first >= 0 && last > first) candidates.push(text.slice(first, last + 1));
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {}
  }
  return null;
}

function readViewSelection(view) {
  if (!view || !view.el || view.type !== 'note') return null;
  const ta = typeof view.activeTextarea === 'function' ? view.activeTextarea() : null;
  if (ta && document.activeElement === ta && ta.selectionStart !== ta.selectionEnd) {
    const start = Math.min(ta.selectionStart, ta.selectionEnd);
    const end = Math.max(ta.selectionStart, ta.selectionEnd);
    const text = ta.value.slice(start, end);
    if (text.trim()) {
      const sourceRange = view.sourceRangeForTextarea?.(ta, start, end);
      return {
        path: view.path,
        text,
        source: view.mode === 'source' ? 'source' : 'live',
        start: sourceRange?.start ?? null,
        end: sourceRange?.end ?? null,
        contentSnapshot: view.content,
      };
    }
  }
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  const range = sel.getRangeAt(0);
  if (!view.el.contains(range.commonAncestorContainer)) return null;
  const text = String(sel.toString() || '');
  if (!text.trim()) return null;
  let offsets = null;
  if (view.mode === 'rich' && view.rich?.el.contains(range.commonAncestorContainer)) {
    offsets = view.rich.offsets(range);
  } else {
    const root = view.mode === 'reading' ? view.body.querySelector('.reading') : null;
    if (root?.contains(range.commonAncestorContainer)) {
      const prefix = document.createRange();
      prefix.selectNodeContents(root);
      prefix.setEnd(range.startContainer, range.startOffset);
      const start = prefix.toString().length;
      offsets = { start, end: start + range.toString().length };
    }
  }
  return {
    path: view.path,
    text,
    source: view.mode === 'source' || view.mode === 'live' ? view.mode : 'visual',
    start: offsets?.start ?? null,
    end: offsets?.end ?? null,
    contentSnapshot: view.content,
  };
}

class AssistantPanel {
  constructor() {
    this.container = null;
    this.providers = [];
    this.allProvidersCount = 0;
    this.loadingProviders = false;
    this.selectedProvider = '';
    this.selectedModel = '';
    this.activeAction = 'custom';
    this.selection = null;
    this.running = false;
    this.currentRunId = '';
    this.abortController = null;
    this.resultText = '';
    this.resultAction = '';
    this.resultPlan = null;
    this.showDiff = false;
    this.errorText = '';
    this.unsubs = [];
    const savedChats = loadChats();
    this.chats = savedChats.chats;
    this.currentChatId = savedChats.currentId;
    this.runningChatId = '';
    this.runningMessageId = '';
  }

  get activeChat() {
    return this.chats.find((chat) => chat.id === this.currentChatId) || this.chats[0];
  }

  persistChats() {
    saveChats(this.chats, this.currentChatId);
  }

  init(container) {
    if (!container) return;
    this.destroy();
    this.container = container;
    this.build();

    const refreshSelection = debounce(() => this.captureSelection(), 100);
    const onSelectionChange = () => {
      const activeEl = document.activeElement;
      if (this.el && activeEl && this.el.contains(activeEl)) return;
      const sel = window.getSelection();
      if (sel && sel.rangeCount) {
        const anchor = sel.anchorNode;
        if (this.el && anchor && this.el.contains(anchor)) return;
      }
      refreshSelection();
    };
    document.addEventListener('selectionchange', onSelectionChange);
    this.unsubs.push(() => {
      refreshSelection.cancel();
      document.removeEventListener('selectionchange', onSelectionChange);
    });

    this.unsubs.push(
      bus.on('active-view', (view) => {
        if (!view || view.path !== this.selection?.path) this.selection = null;
        this.captureSelection();
        this.updateContextBadge();
        this.updateFooter();
      }),
      bus.on('note-content', () => {
        this.updateContextBadge();
        this.updateFooter();
      }),
      bus.on('note-rendered', (view) => {
        if (view === app.workspace?.activeView) {
          this.updateContextBadge();
          this.updateFooter();
        }
      }),
      bus.on('note-saved', (view) => {
        if (view === app.workspace?.activeView) {
          this.updateContextBadge();
          this.updateFooter();
        }
      }),
      bus.on('design-connections', () => {
        this.loadProviders();
      }),
      bus.on('ai-progress', (event) => {
        if (!event || !this.running || event.runId !== this.currentRunId) return;
        if (typeof event.delta === 'string' && event.delta) {
          const chat = this.chats.find((item) => item.id === this.runningChatId);
          const message = chat?.messages.find((item) => item.id === this.runningMessageId);
          if (!message) return;
          message.text += event.delta;
          if (this.currentChatId === this.runningChatId) {
            this.resultText = message.text;
            this.renderResult();
          }
        }
      }),
    );

    this.captureSelection();
    this.updateContextBadge();
    this.loadProviders();
  }

  destroy() {
    this.stop();
    for (const off of this.unsubs) {
      try { off(); } catch {}
    }
    this.unsubs = [];
  }

  build() {
    this.contextBadge = h('div.assistant-context-badge');
    this.clearSelBtn = iconButton('x', 'Effacer la sélection capturée', () => {
      this.selection = null;
      this.updateContextBadge();
      this.updateFooter();
    }, '.assistant-clear-sel');
    this.clearSelBtn.hidden = true;

    this.refreshBtn = iconButton('refresh', 'Actualiser les modèles IA', () => this.loadProviders());
    this.settingsBtn = iconButton('settings', 'Configurer Opal Design', () => app.settings_ui?.open('design'));

    const header = h(
      'div.assistant-header',
      h('div.assistant-title-row',
        h('span.assistant-brand-icon', { html: icon('sparkle', 16) }),
        h('span.assistant-title', 'Assistant IA'),
        h('div.assistant-header-actions', this.refreshBtn, this.settingsBtn),
      ),
      h('div.assistant-session-row',
        this.chatSelect = h('select.select.assistant-session-select', {
          'aria-label': 'Conversation IA',
          onChange: () => this.selectChat(this.chatSelect.value),
        }),
        this.newChatBtn = iconButton('plus', 'Nouvelle conversation', () => this.newChat()),
      ),
      h('div.assistant-context-row', this.contextBadge, this.clearSelBtn),
    );

    this.providerSelect = h('select.select.assistant-select', {
      'aria-label': 'Fournisseur IA',
      onChange: () => this.onProviderChange(),
    });
    this.modelSelect = h('select.select.assistant-select', {
      'aria-label': 'Modèle IA',
      onChange: () => this.onModelChange(),
    });
    this.modelBar = h('div.assistant-model-bar', this.providerSelect, this.modelSelect);

    this.emptyState = h(
      'div.assistant-empty',
      { hidden: true },
      h('div.assistant-empty-icon', { html: icon('sparkle', 24) }),
      h('h3', 'Aucune IA texte configurée'),
      h('p', 'Connectez un fournisseur (OpenAI, Anthropic, Gemini, Mistral) ou utilisez un serveur local Ollama via Opal Design.'),
      h(
        'button.btn.primary.small',
        { type: 'button', onClick: () => app.settings_ui?.open('design') },
        'Configurer une IA (Opal Design / Ollama)',
      ),
    );

    this.chips = new Map();
    this.actionsBar = h(
      'div.assistant-actions',
      { role: 'group', 'aria-label': 'Actions rapides IA' },
      QUICK_ACTIONS.map((action) => {
        const chip = h(
          'button.assistant-chip',
          {
            type: 'button',
            title: action.detail,
            onClick: () => this.onChipClick(action.id),
          },
          h('span.assistant-chip-icon', { html: icon(action.icon, 13) }),
          h('span', action.label),
        );
        this.chips.set(action.id, chip);
        return chip;
      }),
    );
    this.actionsMenu = h(
      'details.assistant-actions-menu',
      h('summary', h('span', { html: icon('sparkle', 13) }), 'Actions rapides'),
      this.actionsBar,
    );

    this.promptInput = h('textarea.text-input.assistant-prompt', {
      rows: 1,
      placeholder: 'Écrivez un message…',
      'aria-label': 'Instruction pour l’assistant IA',
      onInput: () => {
        if (this.promptInput.value.trim()) {
          this.activeAction = 'custom';
          this.updateChips();
        }
        this.resizeComposer();
      },
      onKeydown: (event) => {
        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
          event.preventDefault();
          this.run(this.activeAction || 'custom');
        }
      },
    });

    this.sendBtn = h(
      'button.btn.primary.small',
      { type: 'button', onClick: () => this.run(this.activeAction || 'custom') },
      h('span', { html: icon('sparkle', 14) }),
      'Envoyer',
    );
    this.stopBtn = h(
      'button.btn.danger.small',
      { type: 'button', hidden: true, onClick: () => this.stop() },
      h('span', { html: icon('x', 14) }),
      'Arrêter',
    );
    this.statusEl = h('span.assistant-status', { role: 'status' });

    const composer = h(
      'div.assistant-composer',
      this.promptInput,
      h('div.assistant-composer-bar', this.statusEl, h('div.assistant-composer-btns', this.stopBtn, this.sendBtn)),
    );

    this.diffToggleBtn = h(
      'button.btn.small',
      {
        type: 'button',
        hidden: true,
        onClick: () => {
          this.showDiff = !this.showDiff;
          this.renderResult();
        },
      },
      'Aperçu Diff',
    );

    this.resultMeta = h('div.assistant-result-head', { hidden: true }, h('span.assistant-result-label', 'Résultat'), this.diffToggleBtn);
    this.resultBody = h('div.assistant-result-body');
    this.resultSection = h('div.assistant-output', this.resultBody, this.resultMeta);

    this.btnInsert = h('button.btn.small', { type: 'button', onClick: () => this.insertIntoNote() }, 'Insérer dans la note');
    this.btnReplace = h('button.btn.small', { type: 'button', onClick: () => this.replaceInNote() }, 'Remplacer');
    this.btnNewNote = h('button.btn.small', { type: 'button', onClick: () => this.createNewNote() }, 'Créer une nouvelle note');
    this.btnCopy = h('button.btn.small', { type: 'button', onClick: () => this.copyResult() }, 'Copier');
    this.btnApplyStructure = h(
      'button.btn.primary.small',
      { type: 'button', hidden: true, onClick: () => this.applyStructure() },
      'Créer la structure dans le coffre',
    );

    this.footer = h(
      'div.assistant-footer-actions',
      { hidden: true },
      this.btnApplyStructure,
      this.btnInsert,
      this.btnReplace,
      this.btnCopy,
      this.moreActions = h('details.assistant-more-actions', h('summary', 'Plus'), this.btnNewNote),
    );

    this.bodyWrap = h('div.assistant-workspace', this.actionsMenu, this.resultSection, this.footer, composer);
    this.el = h('div.assistant-panel', header, this.modelBar, this.emptyState, this.bodyWrap);
    this.container.replaceChildren(this.el);
    this.syncChatSelector();
    this.updateChips();
    this.renderResult();
  }

  resizeComposer() {
    if (!this.promptInput) return;
    this.promptInput.style.height = 'auto';
    this.promptInput.style.height = `${Math.min(this.promptInput.scrollHeight, 132)}px`;
  }

  syncChatSelector() {
    if (!this.chatSelect) return;
    const active = this.activeChat;
    this.chatSelect.replaceChildren(...this.chats.map((chat) => h('option', {
      value: chat.id,
      selected: chat.id === active?.id,
    }, chat.title || 'Conversation')));
    this.chatSelect.value = active?.id || '';
  }

  newChat() {
    if (this.running) this.stop();
    const chat = makeChat();
    this.chats.unshift(chat);
    this.chats = this.chats.slice(0, MAX_SAVED_CHATS);
    this.currentChatId = chat.id;
    this.resultText = '';
    this.resultAction = '';
    this.resultPlan = null;
    this.errorText = '';
    this.showDiff = false;
    this.syncChatSelector();
    this.promptInput.value = '';
    this.resizeComposer();
    this.persistChats();
    this.renderResult();
    this.promptInput.focus();
  }

  selectChat(id) {
    if (!this.chats.some((chat) => chat.id === id) || id === this.currentChatId) return;
    if (this.running) this.stop();
    this.currentChatId = id;
    this.errorText = '';
    this.showDiff = false;
    const chat = this.activeChat;
    const latest = [...(chat?.messages || [])].reverse().find((message) => message.role === 'assistant' && message.text);
    this.resultText = latest?.text || '';
    this.resultAction = latest?.action || '';
    this.resultPlan = this.resultAction === 'project-structure' ? parsePlanFromText(this.resultText) : null;
    this.syncChatSelector();
    this.persistChats();
    this.renderResult();
  }

  captureSelection() {
    const view = app.workspace?.activeView;
    if (!view || view.type !== 'note') return;
    const hit = readViewSelection(view);
    if (hit) {
      this.selection = hit;
      this.updateContextBadge();
      this.updateFooter();
      return;
    }
    // Si le focus est toujours dans la vue note et que la sélection est vide, on efface.
    const activeEl = document.activeElement;
    if (view.el && activeEl && view.el.contains(activeEl)) {
      if (this.selection) {
        this.selection = null;
        this.updateContextBadge();
        this.updateFooter();
      }
    }
  }

  getContextInfo() {
    const view = app.workspace?.activeView;
    if (this.selection && this.selection.text) {
      const words = countWords(this.selection.text);
      return {
        kind: 'selection',
        badge: `Sélection · ${words} mot${words > 1 ? 's' : ''}`,
        title: view?.path ? Meta.stem(view.path) : 'Sélection',
        path: this.selection.path || view?.path || '',
        text: this.selection.text,
      };
    }
    if (view && view.type === 'note') {
      const name = Meta.stem(view.path || 'Note');
      const words = countWords(view.content || '');
      return {
        kind: 'note',
        badge: `Note active · ${name}${words ? ` (${words} mots)` : ''}`,
        title: name,
        path: view.path || '',
        text: view.content || '',
      };
    }
    if (view && view.type === 'board') {
      const name = Meta.stem(view.path || 'Moodboard');
      const count = Array.isArray(view.doc?.elements) ? view.doc.elements.length : 0;
      return {
        kind: 'board',
        badge: `Moodboard actif · ${name}${count ? ` (${count} élém.)` : ''}`,
        title: name,
        path: view.path || '',
        text: extractBoardContext(view),
      };
    }
    return {
      kind: 'none',
      badge: 'Aucun document actif',
      title: '',
      path: '',
      text: '',
    };
  }

  updateContextBadge() {
    if (!this.contextBadge) return;
    const info = this.getContextInfo();
    this.contextBadge.textContent = info.badge;
    this.contextBadge.dataset.kind = info.kind;
    this.contextBadge.title = info.path || info.badge;
    if (this.clearSelBtn) this.clearSelBtn.hidden = info.kind !== 'selection';
  }

  async loadProviders() {
    if (this.loadingProviders) return;
    if (isRemote) {
      this.remoteDisabled = true;
      this.providers = [];
      this.syncModelSelectors();
      return;
    }
    this.loadingProviders = true;
    try {
      const data = await api('/api/ai/providers');
      this.remoteDisabled = false;
      this.providers = Array.isArray(data?.configured) ? data.configured : [];
      this.allProvidersCount = Number(data?.allProvidersCount || 0);
      this.syncModelSelectors();
    } catch (error) {
      this.providers = [];
      if (error?.status === 403 || error?.code === 'web-disabled') {
        this.remoteDisabled = true;
        this.syncModelSelectors();
      } else {
        this.syncModelSelectors();
        if (this.statusEl) this.statusEl.textContent = error.message || 'Erreur de chargement IA.';
      }
    } finally {
      this.loadingProviders = false;
    }
  }

  syncModelSelectors() {
    if (!this.el) return;
    const hasProviders = this.providers.length > 0;
    this.emptyState.hidden = hasProviders;
    if (this.remoteDisabled) {
      const title = this.emptyState.querySelector('h3');
      const desc = this.emptyState.querySelector('p');
      const btn = this.emptyState.querySelector('button');
      if (title) title.textContent = 'Assistant IA indisponible à distance';
      if (desc) desc.textContent = 'L’assistant IA est accessible uniquement depuis l’application Opale sur l’ordinateur.';
      if (btn) btn.hidden = true;
    }
    this.modelBar.hidden = !hasProviders;
    this.bodyWrap.hidden = !hasProviders;
    if (!hasProviders) return;

    const saved = loadSavedChoice();
    const wantedProvider = this.selectedProvider || saved.provider;
    const provider = this.providers.find((p) => p.id === wantedProvider) || this.providers[0];
    this.selectedProvider = provider.id;

    this.providerSelect.replaceChildren(
      ...this.providers.map((p) =>
        h('option', { value: p.id, selected: p.id === provider.id }, p.label || p.id),
      ),
    );

    const models = Array.isArray(provider.models) ? provider.models : [];
    const wantedModel = this.selectedModel || saved.model;
    const model = models.find((m) => m.id === wantedModel) || models[0];
    this.selectedModel = model ? model.id : '';

    this.modelSelect.replaceChildren(
      ...models.map((m) =>
        h('option', { value: m.id, selected: m.id === this.selectedModel }, m.label || m.id),
      ),
    );
    saveChoice(this.selectedProvider, this.selectedModel);
  }

  onProviderChange() {
    this.selectedProvider = this.providerSelect.value;
    const provider = this.providers.find((p) => p.id === this.selectedProvider);
    const models = provider?.models || [];
    this.selectedModel = models[0]?.id || '';
    this.syncModelSelectors();
  }

  onModelChange() {
    this.selectedModel = this.modelSelect.value;
    saveChoice(this.selectedProvider, this.selectedModel);
  }

  updateChips() {
    for (const [id, chip] of this.chips) {
      const active = id === this.activeAction;
      chip.classList.toggle('active', active);
      chip.setAttribute('aria-pressed', String(active));
    }
  }

  onChipClick(actionId) {
    this.activeAction = actionId;
    this.updateChips();
    this.actionsMenu.open = false;
    const ctx = this.getContextInfo();
    const prompt = this.promptInput.value.trim();
    if (actionId === 'project-structure' && !prompt && !ctx.text.trim()) {
      this.promptInput.placeholder = 'Décrivez votre projet (ex : Carnet de recherche, Jeu 3D, Cours…)';
      this.promptInput.focus();
      return;
    }
    this.run(actionId);
  }

  async open(presetAction = '', customPrompt = '') {
    app.layout?.show?.('right', 'assistant');
    if (!this.el) return;
    this.captureSelection();
    this.updateContextBadge();
    await this.loadProviders();

    if (presetAction) {
      this.activeAction = presetAction;
      this.updateChips();
    }
    if (typeof customPrompt === 'string' && customPrompt.trim()) {
      this.promptInput.value = customPrompt;
    }

    const hasProviders = this.providers.length > 0;
    const ctx = this.getContextInfo();
    const hasPrompt = !!this.promptInput.value.trim();

    if (hasProviders && presetAction) {
      if (hasPrompt || (presetAction !== 'custom' && presetAction !== 'project-structure' && ctx.text.trim()) || (presetAction === 'project-structure' && ctx.text.trim())) {
        await this.run(presetAction);
        return;
      }
    }
    this.promptInput.focus();
  }

  async openForSelection(text) {
    const clean = String(text || '');
    const view = app.workspace?.activeView;
    if (clean.trim()) {
      this.selection = {
        path: view?.path || '',
        text: clean,
        source: 'external',
        start: null,
        end: null,
        contentSnapshot: view?.content || null,
      };
    }
    await this.open();
  }

  stop() {
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
    if (this.running) {
      const chat = this.chats.find((item) => item.id === this.runningChatId);
      const message = chat?.messages.find((item) => item.id === this.runningMessageId);
      if (message) message.streaming = false;
      this.running = false;
      this.currentRunId = '';
      this.runningChatId = '';
      this.runningMessageId = '';
      this.updateRunState();
      if (this.statusEl) this.statusEl.textContent = 'Génération arrêtée.';
      this.persistChats();
      this.renderResult();
    }
  }

  updateRunState() {
    if (!this.el) return;
    this.sendBtn.hidden = this.running;
    this.sendBtn.disabled = this.running;
    this.stopBtn.hidden = !this.running;
    for (const chip of this.chips.values()) chip.disabled = this.running;
    this.providerSelect.disabled = this.running;
    this.modelSelect.disabled = this.running;
    this.newChatBtn.disabled = false;
    this.el.classList.toggle('is-running', this.running);
  }

  async run(action = 'custom') {
    if (this.running) this.stop();
    if (!this.providers.length) {
      app.settings_ui?.open('design');
      return;
    }

    const prompt = this.promptInput.value.trim();
    const ctx = this.getContextInfo();
    if (action === 'custom' && !prompt && !ctx.text.trim()) {
      this.promptInput.focus();
      toast('Écrivez une instruction ou ouvrez une note.');
      return;
    }
    if (action !== 'custom' && action !== 'project-structure' && !prompt && !ctx.text.trim()) {
      toast('Ouvrez une note ou sélectionnez du texte pour cette action.');
      return;
    }

    this.activeAction = action;
    this.updateChips();
    const chat = this.activeChat;
    const history = boundedHistory(chat.messages);
    const visiblePrompt = prompt || (action === 'custom'
      ? (ctx.kind === 'selection' ? `Aide-moi avec cette sélection dans « ${ctx.title} ».` : `Aide-moi avec ${ctx.title ? `« ${ctx.title} »` : 'le document actif'}.`)
      : `${QUICK_ACTIONS.find((item) => item.id === action)?.label || 'Analyser'} · ${ctx.title || 'document actif'}`);
    const userMessage = { id: crypto.randomUUID(), role: 'user', text: visiblePrompt, action, context: ctx.badge };
    const assistantMessage = { id: crypto.randomUUID(), role: 'assistant', text: '', action, streaming: true };
    chat.messages.push(userMessage, assistantMessage);
    chat.messages = chat.messages.slice(-MAX_CHAT_MESSAGES);
    chat.updatedAt = Date.now();
    if (chat.title === 'Nouvelle conversation') chat.title = visiblePrompt.slice(0, 42) || 'Nouvelle conversation';
    this.runningChatId = chat.id;
    this.runningMessageId = assistantMessage.id;
    this.syncChatSelector();
    this.persistChats();
    this.promptInput.value = '';
    this.resizeComposer();
    this.running = true;
    const runId = crypto.randomUUID();
    this.currentRunId = runId;
    this.abortController = new AbortController();
    this.resultText = '';
    this.resultAction = action;
    this.resultPlan = null;
    this.showDiff = false;
    this.errorText = '';
    this.updateRunState();
    this.statusEl.textContent = 'Génération en cours…';
    this.renderResult();

    const contextPayload = ctx.text
      ? { path: ctx.path, title: ctx.title, kind: ctx.kind, text: ctx.text }
      : '';

    try {
      const response = await fetch('/api/ai/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Opale': '1' },
        signal: this.abortController.signal,
        body: JSON.stringify({
          runId,
          provider: this.selectedProvider,
          model: this.selectedModel,
          action,
          prompt,
          context: contextPayload,
          history,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (this.currentRunId !== runId) return;
      if (!response.ok) {
        throw new Error(data.error || `Erreur ${response.status}`);
      }
      assistantMessage.text = String(data.text || assistantMessage.text || '');
      assistantMessage.streaming = false;
      this.resultText = assistantMessage.text;
      this.resultPlan = data.plan || (action === 'project-structure' ? parsePlanFromText(this.resultText) : null);
      this.statusEl.textContent = `${this.resultText.length} caractères générés`;
    } catch (error) {
      if (this.currentRunId !== runId) return;
      assistantMessage.streaming = false;
      if (error.name === 'AbortError') {
        this.statusEl.textContent = 'Génération interrompue.';
      } else {
        this.errorText = error.message || String(error);
        this.statusEl.textContent = 'Échec de la génération.';
        reportError(error);
      }
    } finally {
      if (this.currentRunId === runId) {
        this.running = false;
        this.abortController = null;
        this.runningChatId = '';
        this.runningMessageId = '';
        chat.updatedAt = Date.now();
        this.persistChats();
        this.syncChatSelector();
        this.renderResult();
        this.updateRunState();
      }
    }
  }

  renderResult() {
    if (!this.resultBody) return;
    const chat = this.activeChat;
    const messages = chat?.messages || [];
    const wasNearBottom = this.resultBody.scrollHeight - this.resultBody.scrollTop - this.resultBody.clientHeight < 72;
    const latestAssistant = [...messages].reverse().find((message) => message.role === 'assistant' && message.text);
    this.resultText = latestAssistant?.text || '';
    this.resultAction = latestAssistant?.action || '';
    this.resultPlan = this.resultAction === 'project-structure' ? (this.resultPlan || parsePlanFromText(this.resultText)) : null;
    const canDiff = !this.running && !!this.resultText && this.resultAction !== 'project-structure' && !!this.getReplaceTargetText();
    this.resultMeta.hidden = !this.resultText;
    this.diffToggleBtn.hidden = !canDiff;
    this.diffToggleBtn.classList.toggle('active', this.showDiff);
    this.diffToggleBtn.textContent = this.showDiff ? 'Voir le rendu' : 'Aperçu Diff';

    const ctxPath = app.workspace?.activeView?.path || '';
    const children = messages.map((message) => {
      const isLatest = message === latestAssistant;
      const body = message.role === 'user'
        ? h('div.assistant-message-text', message.text)
        : isLatest && this.showDiff && canDiff
          ? h('div.assistant-diff', { role: 'region', 'aria-label': 'Aperçu des différences' },
              computeLineDiff(this.getReplaceTargetText(), message.text).map((row) => h(
                `div.assistant-diff-line.is-${row.kind}`,
                h('span.assistant-diff-sign', row.kind === 'add' ? '+' : row.kind === 'del' ? '−' : ' '),
                h('span.assistant-diff-text', row.text || ' '),
              )))
          : isLatest && this.resultAction === 'project-structure' && this.resultPlan && !this.running
            ? this.renderPlanPreview(this.resultPlan)
            : message.text
              ? h('div.assistant-markdown.markdown', { html: Markdown.render(message.text, store.renderContext(ctxPath)) })
              : message.streaming
                ? h('div.assistant-streaming', h('span.assistant-dot'), 'Réflexion en cours…')
                : null;
      return h(
        `article.assistant-message.is-${message.role}`,
        h('div.assistant-message-avatar', message.role === 'user' ? 'Vous' : h('span', { html: icon('sparkle', 13) })),
        h('div.assistant-message-main',
          h('div.assistant-message-label', message.role === 'user' ? 'Vous' : 'Assistant'),
          message.role === 'user' && message.context ? h('div.assistant-message-context', message.context) : null,
          body,
        ),
      );
    });

    if (!messages.length) {
      children.push(h('div.assistant-welcome',
        h('span.assistant-welcome-icon', { html: icon('sparkle', 20) }),
        h('strong', 'Comment puis-je vous aider ?'),
        h('span', 'Je peux travailler à partir du document actif et garder le fil de cette conversation.'),
      ));
    }
    if (this.errorText) children.push(h('div.assistant-error', this.errorText));
    this.resultBody.replaceChildren(...children);
    if (wasNearBottom || this.running && this.currentChatId === this.runningChatId) this.resultBody.scrollTop = this.resultBody.scrollHeight;

    this.updateFooter();
  }

  renderPlanPreview(plan) {
    const notes = Array.isArray(plan.notes) ? plan.notes : [];
    const board = plan.board && typeof plan.board === 'object' ? plan.board : null;
    const stickies = Array.isArray(board?.stickies) ? board.stickies : [];

    return h(
      'div.assistant-plan',
      h('div.assistant-plan-row', h('strong', 'Dossier : '), h('code', plan.folder || '(racine du coffre)')),
      h(
        'div.assistant-plan-section',
        h('div.assistant-plan-label', `Notes à créer (${notes.length})`),
        notes.length
          ? h(
              'ul.assistant-plan-list',
              notes.map((n) => h('li', h('span', { html: icon('file', 13) }), h('span', `${n.name || 'Sans titre'}.md`))),
            )
          : h('div.panel-empty', 'Aucune note.'),
      ),
      board
        ? h(
            'div.assistant-plan-section',
            h('div.assistant-plan-label', `Moodboard : ${board.name || 'Moodboard'}.canvas (${stickies.length} pense-bête${stickies.length > 1 ? 's' : ''})`),
            stickies.length
              ? h('ul.assistant-plan-list', stickies.slice(0, 8).map((s) => h('li', h('span', { html: icon('board-sticky', 13) }), h('span', String(s)))))
              : null,
          )
        : null,
      h(
        'details.assistant-plan-raw',
        h('summary', 'Voir le JSON brut'),
        h('pre.assistant-stream-text', this.resultText),
      ),
    );
  }

  getReplaceTargetText() {
    const view = app.workspace?.activeNote;
    if (!view || !view.loaded) return '';
    if (this.selection && this.selection.path === view.path && this.selection.text) {
      return this.selection.text;
    }
    return view.content || '';
  }

  updateFooter() {
    if (!this.footer) return;
    const ready = !this.running && !!this.resultText.trim();
    this.footer.hidden = !ready;
    if (!ready) return;

    const noteView = app.workspace?.activeNote;
    const canEditNote = !!(noteView && noteView.loaded && !noteView.project?.readOnly);
    const hasSelection = !!(this.selection && noteView && this.selection.path === noteView.path && this.selection.text);
    const isPlan = this.resultAction === 'project-structure' && !!this.resultPlan;
    const hasExactSelection = hasSelection && this.selection.contentSnapshot === noteView?.content &&
      typeof this.selection.start === 'number' && typeof this.selection.end === 'number';

    this.btnApplyStructure.hidden = !isPlan;
    this.btnInsert.hidden = isPlan;
    this.btnReplace.hidden = isPlan;
    this.btnCopy.hidden = isPlan;
    this.moreActions.hidden = isPlan;
    this.btnInsert.disabled = !canEditNote;
    this.btnReplace.disabled = !canEditNote;
    if (hasSelection && !hasExactSelection) this.btnReplace.disabled = true;
    this.btnReplace.textContent = hasSelection ? 'Remplacer la sélection' : 'Remplacer la note';
  }

  async snapshotBeforeReplace(view) {
    if (view?.dirty) {
      await view.flush();
    }
  }

  async insertIntoNote() {
    const view = app.workspace?.activeNote;
    if (!view || !view.loaded) return toast('Ouvrez une note pour y insérer la réponse.');
    if (view.project?.readOnly) return toast('Cette note est en lecture seule.', { kind: 'error' });
    try {
      if (view.mode === 'reading') view.setMode(view.editMode || 'live');
      view.insertText(this.resultText);
      await view.flush();
      toast('Réponse insérée dans la note.');
    } catch (error) {
      reportError(error);
    }
  }

  async replaceInNote() {
    const view = app.workspace?.activeNote;
    if (!view || !view.loaded) return toast('Ouvrez une note pour effectuer un remplacement.');
    if (view.project?.readOnly) return toast('Cette note est en lecture seule.', { kind: 'error' });

    const hasSelection = !!(this.selection && this.selection.path === view.path && this.selection.text);
    const label = hasSelection
      ? `Remplacer la sélection dans « ${Meta.stem(view.path)} » ?`
      : `Remplacer tout le contenu de « ${Meta.stem(view.path)} » ?`;
    const ok = await confirmDialog({
      title: 'Confirmer le remplacement',
      message: `${label} Une sauvegarde préalable sera effectuée et l’action reste annulable avec Ctrl+Z.`,
      confirm: 'Remplacer',
    });
    if (!ok) return;

    try {
      await this.snapshotBeforeReplace(view);

      if (hasSelection) {
        const selection = this.selection;
        if (selection.contentSnapshot !== view.content) {
          toast('La note a changé depuis la sélection. Sélectionnez à nouveau le texte avant de le remplacer.', { kind: 'error' });
          return;
        }
        const { start, end, text, source } = selection;
        if (typeof start !== 'number' || typeof end !== 'number' || end < start) {
          toast('Cette sélection ne possède plus de plage exacte. Sélectionnez à nouveau le texte.', { kind: 'error' });
          return;
        }
        if (source === 'source' || source === 'live') {
          if (start < 0 || end > view.content.length || (source === 'source' && view.content.slice(start, end) !== text)) {
            toast('La plage de sélection a changé. Sélectionnez à nouveau le texte.', { kind: 'error' });
            return;
          }
          const current = view.content;
          view.active = null;
          view.setContent(current.slice(0, start) + this.resultText + current.slice(end), { step: true });
          view.render();
        } else if (source === 'visual') {
          view.setMode('rich');
          const range = view.rich?.rangeAt(start, end);
          if (!range || range.toString() !== text) {
            toast('La sélection visuelle a changé. Sélectionnez à nouveau le texte.', { kind: 'error' });
            return;
          }
          view.rich.selectOffsets(start, end);
          view.insertText(this.resultText);
        } else {
          toast('Cette sélection ne peut pas être remplacée avec précision. Sélectionnez le texte directement dans la note.', { kind: 'error' });
          return;
        }
      } else {
        view.active = null;
        view.setContent(this.resultText, { step: true });
        view.render();
      }

      await view.flush({ reason: 'ai' });
      this.selection = null;
      this.updateContextBadge();
      this.updateFooter();
      toast(hasSelection ? 'Sélection remplacée.' : 'Note remplacée.');
    } catch (error) {
      reportError(error);
    }
  }

  async createNewNote() {
    if (!this.resultText) return;
    const defaultTitle = `Note IA — ${Meta.formatDate ? Meta.formatDate(new Date(), 'YYYY-MM-DD') : new Date().toISOString().slice(0, 10)}`;
    const title = await promptText({
      title: 'Créer une nouvelle note',
      label: 'Nom de la note',
      value: defaultTitle,
      confirm: 'Créer',
    });
    if (!title) return;
    try {
      const activePath = app.workspace?.activeView?.path || '';
      const created = await api('/api/note', {
        method: 'POST',
        body: { name: title, content: this.resultText, source: activePath },
      });
      await app.workspace?.waitFor?.(created.path);
      app.workspace?.openPath?.(created.path, { newTab: true });
      toast(`Note « ${Meta.stem(created.path)} » créée.`);
    } catch (error) {
      reportError(error);
    }
  }

  async copyResult() {
    if (!this.resultText) return;
    try {
      await navigator.clipboard.writeText(this.resultText);
      toast('Réponse copiée dans le presse-papiers.');
    } catch (error) {
      reportError(error);
    }
  }

  async applyStructure() {
    const plan = this.resultPlan || parsePlanFromText(this.resultText);
    if (!plan) return toast('Le plan JSON généré est invalide.', { kind: 'error' });

    const notesCount = Array.isArray(plan.notes) ? plan.notes.length : 0;
    const boardLabel = plan.board ? ` et le moodboard « ${plan.board.name || 'Moodboard'} »` : '';
    const ok = await confirmDialog({
      title: 'Créer la structure dans le coffre',
      message: `Créer ${plan.folder ? `le dossier « ${plan.folder} », ` : ''}${notesCount} note${notesCount > 1 ? 's' : ''}${boardLabel} ?`,
      confirm: 'Créer',
    });
    if (!ok) return;

    try {
      const created = await api('/api/ai/apply-structure', {
        method: 'POST',
        body: plan,
      });
      const first = created.notes?.[0] || created.board;
      if (first) {
        await app.workspace?.waitFor?.(first);
        app.workspace?.openPath?.(first, { newTab: true });
      }
      toast('Structure créée dans le coffre.');
    } catch (error) {
      reportError(error);
    }
  }
}

const panel = new AssistantPanel();

export const assistantUi = {
  init(container) {
    panel.init(container);
  },
  open(presetAction, customPrompt) {
    return panel.open(presetAction, customPrompt);
  },
  openForSelection(text) {
    return panel.openForSelection(text);
  },
  stop() {
    panel.stop();
  },
};

export function registerPaletteProvider(commands) {
  if (!commands) return;
  if (typeof commands.register === 'function') {
    commands.register('assistant:open', 'Assistant IA : ouvrir le panneau', () => assistantUi.open());
    for (const action of QUICK_ACTIONS) {
      commands.register(`assistant:${action.id}`, `Assistant IA : ${action.label}`, () => assistantUi.open(action.id));
    }
  }
  if (typeof commands.registerProvider !== 'function') return;
  commands.registerProvider({
    id: 'assistant',
    prefix: ':',
    label: 'IA',
    icon: 'sparkle',
    priority: 50,
    search(query = '') {
      const needle = String(query || '').trim();
      const items = QUICK_ACTIONS.map((action) => ({
        action,
        match: fuzzy(needle, `${action.label} ${action.detail}`),
      }))
        .filter((entry) => entry.match)
        .sort((a, b) => b.match.score - a.match.score)
        .map((entry) => ({
          label: `${entry.action.label}`,
          detail: entry.action.detail,
          ranges: entry.match.ranges,
          run: () => assistantUi.open(entry.action.id),
        }));

      if (needle) {
        items.unshift({
          label: `Demander à l’IA : « ${needle} »`,
          detail: 'Instruction libre sur le contexte actif',
          hint: 'Entrée',
          run: () => assistantUi.open('custom', needle),
        });
      } else {
        items.push({
          label: 'Ouvrir l’Assistant IA',
          detail: 'Panneau latéral droit',
          run: () => assistantUi.open(),
        });
      }
      return items;
    },
  });
}

app.assistantUi = assistantUi;
app.assistant = assistantUi;
