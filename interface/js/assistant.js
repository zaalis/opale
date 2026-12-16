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
  showMenu,
  toast,
} from './core.js';
import { bindNoteInteractions, decorate } from './renderer.js';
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
      const error = String(message.error || '').slice(0, 500);
      if (!text && !(message.role === 'assistant' && (message.streaming || message.stopped || error))) return [];
      return [{
        id: String(message.id || crypto.randomUUID()),
        role: message.role,
        text,
        action: String(message.action || ''),
        context: String(message.context || '').slice(0, 120),
        prompt: String(message.prompt || '').slice(0, MAX_CHAT_MESSAGE_CHARS),
        error,
        stopped: !!message.stopped,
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
    const saved = normalizeChats(raw ? JSON.parse(raw) : null);
    // A reply still "streaming" on disk belongs to a session that was closed.
    for (const message of saved.chats.flatMap((chat) => chat.messages)) {
      if (!message.streaming) continue;
      message.streaming = false;
      message.stopped = !message.text;
    }
    return saved;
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
  for (const message of messages.slice(-MAX_HISTORY_MESSAGES).reverse()) {
    if (!message || !['user', 'assistant'].includes(message.role) || !String(message.text || '').trim()) continue;
    const left = MAX_HISTORY_CHARS - total;
    if (left <= 0) break;
    const text = String(message.text).slice(0, Math.min(MAX_CHAT_MESSAGE_CHARS, left));
    history.unshift({ role: message.role, text });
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
    this.loadingProviders = false;
    this.selectedProvider = '';
    this.selectedModel = '';
    this.pendingAction = '';
    this.selection = null;
    this.running = false;
    this.currentRunId = '';
    this.abortController = null;
    this.diffId = '';
    this.streamTimer = 0;
    this.streamNode = null;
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

  get runningMessage() {
    const chat = this.chats.find((item) => item.id === this.runningChatId);
    return chat?.messages.find((item) => item.id === this.runningMessageId) || null;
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

    const refreshContext = (view) => {
      if (view && view !== app.workspace?.activeView) return;
      this.updateContext();
      this.updateMessageActions();
    };

    this.unsubs.push(
      bus.on('active-view', (view) => {
        if (!view || view.path !== this.selection?.path) this.selection = null;
        this.captureSelection();
        refreshContext();
      }),
      bus.on('note-content', () => refreshContext()),
      bus.on('note-rendered', refreshContext),
      bus.on('note-saved', refreshContext),
      bus.on('design-connections', () => {
        this.loadProviders();
      }),
      bus.on('ai-progress', (event) => {
        if (!event || !this.running || event.runId !== this.currentRunId) return;
        if (typeof event.delta !== 'string' || !event.delta) return;
        const message = this.runningMessage;
        if (!message) return;
        message.text += event.delta;
        this.queueStreamRender();
      }),
    );

    this.captureSelection();
    this.updateContext();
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
    this.titleText = h('span.assistant-title-text', 'Nouvelle conversation');
    this.titleBtn = h('button.assistant-title-btn', {
      type: 'button',
      title: 'Conversations',
      'aria-haspopup': 'menu',
      onClick: () => this.openChatMenu(),
    }, this.titleText, h('span.assistant-caret', { html: icon('chevron-down', 13) }));
    this.newChatBtn = iconButton('compose', 'Nouvelle conversation', () => this.newChat());
    this.settingsBtn = iconButton('settings', 'Configurer les modèles (Opal Design)', () => app.settings_ui?.open('design'));
    const header = h('div.assistant-header', this.titleBtn, h('div.assistant-header-actions', this.newChatBtn, this.settingsBtn));

    this.emptyState = h(
      'div.assistant-empty',
      { hidden: true },
      h('div.assistant-logo', { html: icon('sparkle', 22) }),
      h('h3', 'Aucune IA texte configurée'),
      h('p', 'Connectez un fournisseur (OpenAI, Anthropic, Gemini, Mistral) ou utilisez un serveur local Ollama via Opal Design.'),
      h('button.btn.primary.small', { type: 'button', onClick: () => app.settings_ui?.open('design') }, 'Configurer une IA'),
    );

    this.thread = h('div.assistant-thread', { onScroll: () => this.updateScrollButton() });
    bindNoteInteractions(this.thread, {
      get path() { return app.workspace?.activeView?.path || ''; },
      toggleTask() {},
    });
    this.scrollBtn = h('button.assistant-scroll-down', {
      type: 'button',
      hidden: true,
      title: 'Aller au dernier message',
      'aria-label': 'Aller au dernier message',
      html: icon('arrow-down', 15),
      onClick: () => { this.thread.scrollTo({ top: this.thread.scrollHeight, behavior: 'smooth' }); },
    });

    this.contextRow = h('div.assistant-context');
    this.promptInput = h('textarea.assistant-prompt', {
      rows: 1,
      placeholder: 'Envoyez un message…',
      'aria-label': 'Message pour l’assistant IA',
      onInput: () => this.resizeComposer(),
      onKeydown: (event) => {
        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
          event.preventDefault();
          this.send();
        }
      },
    });
    this.toolsBtn = h('button.assistant-tool', {
      type: 'button',
      title: 'Actions rapides',
      'aria-label': 'Actions rapides',
      'aria-haspopup': 'menu',
      html: icon('plus', 17),
      onClick: () => this.openToolsMenu(),
    });
    this.modelText = h('span.assistant-model-name', 'Modèle');
    this.modelBtn = h('button.assistant-model', {
      type: 'button',
      title: 'Choisir le modèle',
      'aria-haspopup': 'menu',
      onClick: () => this.openModelMenu(),
    }, this.modelText, h('span.assistant-caret', { html: icon('chevron-down', 12) }));
    this.sendBtn = h('button.assistant-send', {
      type: 'button',
      title: 'Envoyer (Entrée)',
      'aria-label': 'Envoyer',
      html: icon('arrow-up', 16),
      onClick: () => this.send(),
    });
    this.stopBtn = h('button.assistant-send.is-stop', {
      type: 'button',
      hidden: true,
      title: 'Arrêter la génération',
      'aria-label': 'Arrêter la génération',
      html: icon('stop', 16),
      onClick: () => this.stop(),
    });
    this.composer = h(
      'div.assistant-composer',
      { onClick: (event) => { if (event.target === this.composer) this.promptInput.focus(); } },
      this.contextRow,
      this.promptInput,
      h('div.assistant-composer-bar', this.toolsBtn, this.modelBtn, h('span.assistant-composer-gap'), this.stopBtn, this.sendBtn),
    );

    this.bodyWrap = h(
      'div.assistant-workspace',
      h('div.assistant-thread-wrap', this.thread, this.scrollBtn),
      this.composer,
      h('div.assistant-footnote', 'L’IA peut se tromper. Vérifiez les réponses importantes.'),
    );
    this.el = h('div.assistant-panel', header, this.emptyState, this.bodyWrap);
    this.container.replaceChildren(this.el);
    this.renderThread({ toBottom: true });
    this.updateContext();
  }

  resizeComposer() {
    if (!this.promptInput) return;
    this.promptInput.style.height = 'auto';
    this.promptInput.style.height = `${Math.min(this.promptInput.scrollHeight, 160)}px`;
    this.updateRunState();
  }

  // Opens a menu above (composer) or below (header) its button.
  openMenuFor(button, items, above = false) {
    const rect = button.getBoundingClientRect();
    const menu = showMenu(rect.left, rect.bottom + 6, items, button);
    if (!menu) return;
    menu.classList.add('assistant-menu');
    const top = above ? rect.top - menu.offsetHeight - 6 : rect.bottom + 6;
    menu.style.top = `${Math.max(6, Math.min(top, window.innerHeight - menu.offsetHeight - 6))}px`;
    menu.style.left = `${Math.max(6, Math.min(rect.left, window.innerWidth - menu.offsetWidth - 6))}px`;
  }

  openChatMenu() {
    this.openMenuFor(this.titleBtn, [
      { heading: 'Conversations' },
      ...this.chats.map((chat) => ({
        label: chat.title || 'Conversation',
        checked: chat.id === this.currentChatId,
        run: () => this.selectChat(chat.id),
      })),
      'separator',
      { label: 'Nouvelle conversation', icon: 'compose', run: () => this.newChat() },
      { label: 'Supprimer cette conversation', icon: 'trash', danger: true, disabled: !this.activeChat?.messages.length, run: () => this.deleteChat() },
    ]);
  }

  openModelMenu() {
    const items = [];
    for (const provider of this.providers) {
      items.push({ heading: provider.label || provider.id });
      for (const model of provider.models || []) {
        items.push({
          label: model.label || model.id,
          checked: provider.id === this.selectedProvider && model.id === this.selectedModel,
          run: () => this.chooseModel(provider.id, model.id),
        });
      }
    }
    items.push('separator',
      { label: 'Actualiser les modèles', icon: 'refresh', run: () => this.loadProviders() },
      { label: 'Configurer les fournisseurs', icon: 'settings', run: () => app.settings_ui?.open('design') });
    this.openMenuFor(this.modelBtn, items, true);
  }

  openToolsMenu() {
    this.openMenuFor(this.toolsBtn, [
      { heading: 'Actions rapides' },
      ...QUICK_ACTIONS.map((action) => ({
        label: action.label,
        icon: action.icon,
        disabled: this.running,
        run: () => this.onQuickAction(action.id),
      })),
    ], true);
  }

  newChat() {
    if (this.running) this.stop();
    // Never stack up blank conversations.
    let chat = this.chats.find((item) => !item.messages.length);
    if (!chat) {
      chat = makeChat();
      this.chats.unshift(chat);
      this.chats = this.chats.slice(0, MAX_SAVED_CHATS);
    }
    this.currentChatId = chat.id;
    this.diffId = '';
    this.pendingAction = '';
    this.promptInput.value = '';
    this.resizeComposer();
    this.persistChats();
    this.updateContext();
    this.renderThread({ toBottom: true });
    this.promptInput.focus();
  }

  selectChat(id) {
    if (!this.chats.some((chat) => chat.id === id) || id === this.currentChatId) return;
    if (this.running) this.stop();
    this.currentChatId = id;
    this.diffId = '';
    this.persistChats();
    this.renderThread({ toBottom: true });
  }

  async deleteChat() {
    const chat = this.activeChat;
    if (!chat) return;
    const ok = await confirmDialog({
      title: 'Supprimer la conversation',
      message: `Supprimer « ${chat.title || 'Conversation'} » ? Cette action est définitive.`,
      confirm: 'Supprimer',
      danger: true,
    });
    if (!ok) return;
    if (this.runningChatId === chat.id) this.stop();
    this.chats = this.chats.filter((item) => item.id !== chat.id);
    if (!this.chats.length) this.chats.push(makeChat());
    this.currentChatId = this.chats[0].id;
    this.diffId = '';
    this.persistChats();
    this.renderThread({ toBottom: true });
  }

  captureSelection() {
    const view = app.workspace?.activeView;
    if (!view || view.type !== 'note') return;
    const hit = readViewSelection(view);
    if (hit) {
      this.selection = hit;
      this.updateContext();
      this.updateMessageActions();
      return;
    }
    // Si le focus est toujours dans la vue note et que la sélection est vide, on efface.
    const activeEl = document.activeElement;
    if (view.el && activeEl && view.el.contains(activeEl) && this.selection) {
      this.selection = null;
      this.updateContext();
      this.updateMessageActions();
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
        badge: `${name}${words ? ` · ${words} mot${words > 1 ? 's' : ''}` : ''}`,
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
        badge: `${name}${count ? ` · ${count} élément${count > 1 ? 's' : ''}` : ''}`,
        title: name,
        path: view.path || '',
        text: extractBoardContext(view),
      };
    }
    return { kind: 'none', badge: '', title: '', path: '', text: '' };
  }

  // Chips above the message box: what will be sent along with the message.
  updateContext() {
    if (!this.contextRow) return;
    const info = this.getContextInfo();
    const chips = [];
    const chip = (kind, iconName, label, title, onRemove) => h(`span.assistant-chip.is-${kind}`, { title },
      h('span.assistant-chip-icon', { html: icon(iconName, 13) }),
      h('span.assistant-chip-label', label),
      onRemove ? iconButton('x', 'Retirer', onRemove, '.assistant-chip-remove') : null);
    if (this.pendingAction) {
      const action = QUICK_ACTIONS.find((item) => item.id === this.pendingAction);
      chips.push(chip('action', action?.icon || 'sparkle', action?.label || this.pendingAction, action?.detail || '', () => this.setPendingAction('')));
    }
    if (info.kind !== 'none') {
      const iconName = info.kind === 'board' ? 'layers' : info.kind === 'selection' ? 'outline' : 'file';
      chips.push(chip(info.kind, iconName, info.badge, info.path || info.badge, info.kind === 'selection'
        ? () => { this.selection = null; this.updateContext(); this.updateMessageActions(); }
        : null));
    }
    this.contextRow.replaceChildren(...chips);
    this.contextRow.hidden = !chips.length;
  }

  setPendingAction(id) {
    this.pendingAction = id;
    this.promptInput.placeholder = id === 'project-structure'
      ? 'Décrivez votre projet (carnet de recherche, jeu, cours…)'
      : 'Envoyez un message…';
    this.updateContext();
    this.updateRunState();
    this.promptInput.focus();
  }

  async loadProviders() {
    if (this.loadingProviders) return;
    if (isRemote) {
      this.remoteDisabled = true;
      this.providers = [];
      this.syncModels();
      return;
    }
    this.loadingProviders = true;
    try {
      const data = await api('/api/ai/providers');
      this.remoteDisabled = false;
      this.providers = Array.isArray(data?.configured) ? data.configured : [];
      this.loadError = '';
    } catch (error) {
      this.providers = [];
      if (error?.status === 403 || error?.code === 'web-disabled') this.remoteDisabled = true;
      else this.loadError = error.message || 'Erreur de chargement des modèles.';
    } finally {
      this.loadingProviders = false;
    }
    this.syncModels();
  }

  syncModels() {
    if (!this.el) return;
    const hasProviders = this.providers.length > 0;
    this.emptyState.hidden = hasProviders;
    this.bodyWrap.hidden = !hasProviders;
    const title = this.emptyState.querySelector('h3');
    const desc = this.emptyState.querySelector('p');
    const btn = this.emptyState.querySelector('button');
    if (this.remoteDisabled) {
      title.textContent = 'Assistant IA indisponible à distance';
      desc.textContent = 'L’assistant IA est accessible uniquement depuis l’application Opale sur l’ordinateur.';
      btn.hidden = true;
    } else if (this.loadError && !hasProviders) {
      desc.textContent = this.loadError;
    }
    if (!hasProviders) return;

    const saved = loadSavedChoice();
    const wantedProvider = this.selectedProvider || saved.provider;
    const provider = this.providers.find((p) => p.id === wantedProvider) || this.providers[0];
    const models = Array.isArray(provider.models) ? provider.models : [];
    const wantedModel = this.selectedModel || saved.model;
    const model = models.find((m) => m.id === wantedModel) || models[0];
    this.chooseModel(provider.id, model ? model.id : '');
  }

  chooseModel(providerId, modelId) {
    this.selectedProvider = providerId;
    this.selectedModel = modelId;
    const provider = this.providers.find((p) => p.id === providerId);
    const model = provider?.models?.find((m) => m.id === modelId);
    this.modelText.textContent = model?.label || model?.id || 'Modèle';
    this.modelBtn.title = provider ? `${provider.label || provider.id} · ${this.modelText.textContent}` : 'Choisir le modèle';
    saveChoice(providerId, modelId);
  }

  onQuickAction(actionId) {
    const ctx = this.getContextInfo();
    const prompt = this.promptInput.value.trim();
    if (actionId === 'project-structure' && !prompt && !ctx.text.trim()) {
      this.setPendingAction(actionId);
      return;
    }
    this.run(actionId);
  }

  async open(presetAction = '', customPrompt = '') {
    app.layout?.show?.('right', 'assistant');
    if (!this.el) return;
    this.captureSelection();
    this.updateContext();
    await this.loadProviders();

    if (typeof customPrompt === 'string' && customPrompt.trim()) {
      this.promptInput.value = customPrompt;
      this.resizeComposer();
    }

    if (this.providers.length && presetAction) {
      const hasContext = !!this.getContextInfo().text.trim();
      if (this.promptInput.value.trim() || (presetAction !== 'custom' && hasContext)) {
        await this.run(presetAction);
        return;
      }
      if (presetAction === 'project-structure') this.setPendingAction(presetAction);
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
    if (!this.running) return;
    const message = this.runningMessage;
    if (message) {
      message.streaming = false;
      message.stopped = !message.text;
    }
    this.running = false;
    this.currentRunId = '';
    this.runningChatId = '';
    this.runningMessageId = '';
    this.persistChats();
    this.renderThread();
    this.updateRunState();
  }

  updateRunState() {
    if (!this.el) return;
    this.sendBtn.hidden = this.running;
    this.sendBtn.disabled = !this.promptInput.value.trim() && !this.pendingAction;
    this.stopBtn.hidden = !this.running;
    this.modelBtn.disabled = this.running;
    this.el.classList.toggle('is-running', this.running);
  }

  // The message box's own button: never does anything on an empty box.
  send() {
    if (this.running) return;
    if (!this.promptInput.value.trim() && !this.pendingAction) return;
    this.run(this.pendingAction || 'custom');
  }

  async run(action = 'custom', { prompt: given = null } = {}) {
    if (this.running) this.stop();
    if (!this.providers.length) {
      app.settings_ui?.open('design');
      return;
    }

    const prompt = (given === null ? this.promptInput.value : given).trim();
    const ctx = this.getContextInfo();
    if (action === 'custom' && !prompt && !ctx.text.trim()) {
      this.promptInput.focus();
      toast('Écrivez une instruction ou ouvrez une note.');
      return;
    }
    if (action !== 'custom' && !prompt && !ctx.text.trim()) {
      if (action === 'project-structure') this.setPendingAction(action);
      else toast('Ouvrez une note ou sélectionnez du texte pour cette action.');
      return;
    }

    const chat = this.activeChat;
    const history = boundedHistory(chat.messages);
    const label = QUICK_ACTIONS.find((item) => item.id === action)?.label;
    const visiblePrompt = label
      ? (prompt ? `${label} : ${prompt}` : `${label} · ${ctx.title || 'document actif'}`)
      : prompt || (ctx.kind === 'selection' ? `Aide-moi avec cette sélection dans « ${ctx.title} ».` : `Aide-moi avec ${ctx.title ? `« ${ctx.title} »` : 'le document actif'}.`);
    const userMessage = { id: crypto.randomUUID(), role: 'user', text: visiblePrompt, prompt, action, context: ctx.badge };
    const assistantMessage = { id: crypto.randomUUID(), role: 'assistant', text: '', action, streaming: true };
    if (!chat.messages.length) chat.title = visiblePrompt.slice(0, 42) || 'Nouvelle conversation';
    chat.messages.push(userMessage, assistantMessage);
    chat.messages = chat.messages.slice(-MAX_CHAT_MESSAGES);
    chat.updatedAt = Date.now();
    this.runningChatId = chat.id;
    this.runningMessageId = assistantMessage.id;
    this.persistChats();
    if (given === null) this.promptInput.value = '';
    this.running = true;
    this.diffId = '';
    if (this.pendingAction) this.setPendingAction('');
    this.resizeComposer();
    const runId = crypto.randomUUID();
    this.currentRunId = runId;
    this.abortController = new AbortController();
    this.renderThread({ toBottom: true });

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
      if (!response.ok) throw new Error(data.error || `Erreur ${response.status}`);
      assistantMessage.text = String(data.text || assistantMessage.text || '');
      if (data.plan) assistantMessage.plan = data.plan;
      if (!assistantMessage.text) assistantMessage.error = 'Le modèle n’a renvoyé aucune réponse.';
    } catch (error) {
      if (this.currentRunId !== runId) return;
      if (error.name !== 'AbortError') {
        console.error(error);
        assistantMessage.error = error.message || String(error);
      }
    } finally {
      if (this.currentRunId === runId) {
        assistantMessage.streaming = false;
        this.running = false;
        this.abortController = null;
        this.runningChatId = '';
        this.runningMessageId = '';
        chat.updatedAt = Date.now();
        this.persistChats();
        this.renderThread();
        this.updateRunState();
      }
    }
  }

  // Ask the last question again, replacing its answer.
  regenerate() {
    const messages = this.activeChat?.messages || [];
    const answer = messages[messages.length - 1];
    const question = messages[messages.length - 2];
    if (this.running || answer?.role !== 'assistant' || question?.role !== 'user') return;
    // Conversations saved by an earlier version kept only the visible text.
    const prompt = question.prompt || (question.action === 'custom' ? question.text : '');
    if (!prompt && !this.getContextInfo().text.trim()) return toast('Ouvrez le document d’origine pour régénérer cette réponse.');
    messages.splice(-2, 2);
    this.run(question.action || 'custom', { prompt });
  }

  isNearBottom() {
    return this.thread.scrollHeight - this.thread.scrollTop - this.thread.clientHeight < 72;
  }

  updateScrollButton() {
    this.scrollBtn.hidden = this.isNearBottom();
  }

  // Streaming repaints only the reply being written, at most ~12 times a second.
  queueStreamRender() {
    if (this.streamTimer) return;
    this.streamTimer = setTimeout(() => {
      this.streamTimer = 0;
      const message = this.runningMessage;
      if (!message || !this.streamNode?.isConnected || this.currentChatId !== this.runningChatId) return;
      const stick = this.isNearBottom();
      this.streamNode.replaceChildren(this.renderMarkdown(message.text));
      if (stick) this.thread.scrollTop = this.thread.scrollHeight;
      this.updateScrollButton();
    }, 80);
  }

  renderMarkdown(text) {
    const node = h('div.assistant-markdown.markdown', { html: Markdown.render(text, store.renderContext(app.workspace?.activeView?.path || '')) });
    decorate(node);
    return node;
  }

  renderThread({ toBottom = false } = {}) {
    if (!this.thread) return;
    const chat = this.activeChat;
    const messages = chat?.messages || [];
    const stick = toBottom || this.isNearBottom();
    const latest = messages[messages.length - 1];
    this.streamNode = null;
    this.titleText.textContent = messages.length ? chat.title || 'Conversation' : 'Nouvelle conversation';
    this.thread.classList.toggle('is-empty', !messages.length);
    this.thread.replaceChildren(...(messages.length
      ? messages.map((message) => message.role === 'user' ? this.renderQuestion(message) : this.renderAnswer(message, message === latest))
      : [this.renderWelcome()]));
    this.updateMessageActions();
    if (stick) this.thread.scrollTop = messages.length ? this.thread.scrollHeight : 0;
    this.updateScrollButton();
  }

  renderWelcome() {
    return h('div.assistant-welcome',
      h('div.assistant-logo', { html: icon('sparkle', 22) }),
      h('h3', 'Comment puis-je vous aider ?'),
      h('p', 'Posez une question sur le document ouvert, ou partez d’une suggestion.'),
      h('div.assistant-suggestions', QUICK_ACTIONS.map((action) => h('button.assistant-suggestion', {
        type: 'button',
        title: action.detail,
        onClick: () => this.onQuickAction(action.id),
      }, h('span.assistant-suggestion-icon', { html: icon(action.icon, 15) }), h('strong', action.label), h('span', action.detail)))),
    );
  }

  renderQuestion(message) {
    return h('article.assistant-message.is-user',
      message.context ? h('div.assistant-message-context', message.context) : null,
      h('div.assistant-bubble', message.text));
  }

  renderAnswer(message, isLatest) {
    const writing = this.running && message.id === this.runningMessageId;
    const isPlan = message.action === 'project-structure';
    const plan = isPlan && !writing ? message.plan || parsePlanFromText(message.text) : null;
    const showDiff = !writing && this.diffId === message.id && !plan;
    const body = h('div.assistant-answer');

    if (writing) {
      this.streamNode = body;
      body.append(message.text ? this.renderMarkdown(message.text) : h('div.assistant-typing', { 'aria-label': 'Réflexion en cours' }, h('i'), h('i'), h('i')));
    } else if (showDiff) {
      body.append(h('div.assistant-diff', { role: 'region', 'aria-label': 'Aperçu des différences' },
        computeLineDiff(this.getReplaceTargetText(), message.text).map((row) => h(
          `div.assistant-diff-line.is-${row.kind}`,
          h('span.assistant-diff-sign', row.kind === 'add' ? '+' : row.kind === 'del' ? '−' : ' '),
          h('span.assistant-diff-text', row.text || ' '),
        ))));
    } else if (plan) {
      body.append(this.renderPlanPreview(plan, message));
    } else if (message.text) {
      body.append(this.renderMarkdown(message.text));
    }

    if (message.error) body.append(h('div.assistant-error', message.error));
    if (message.stopped && !message.text) body.append(h('div.assistant-muted', 'Réponse interrompue.'));

    return h(`article.assistant-message.is-assistant${isLatest ? '.is-latest' : ''}${writing ? '.is-writing' : ''}`,
      body,
      writing ? null : this.renderActions(message, { isLatest, plan }));
  }

  renderActions(message, { isLatest, plan }) {
    const button = (iconName, label, run, needsNote = '') => {
      const el = iconButton(iconName, label, () => run(el), '.assistant-action');
      if (needsNote) el.dataset.needs = needsNote;
      return el;
    };
    const items = [];
    if (plan) {
      items.push(h('button.btn.primary.small', { type: 'button', onClick: () => this.applyStructure(plan) }, 'Créer dans le coffre'));
    }
    if (message.text) {
      items.push(button('copy', 'Copier', (el) => this.copyText(message.text, el)));
      if (!plan) {
        items.push(
          button('plus-square', 'Insérer dans la note', () => this.insertIntoNote(message.text), 'insert'),
          button('replace', 'Remplacer la note', () => this.replaceInNote(message.text), 'replace'),
          button('file-plus', 'Créer une nouvelle note', () => this.createNewNote(message.text)),
        );
        if (isLatest) {
          const diff = button('diff', this.diffId === message.id ? 'Voir la réponse' : 'Comparer avec la note', () => {
            this.diffId = this.diffId === message.id ? '' : message.id;
            this.renderThread();
          }, 'diff');
          diff.classList.toggle('active', this.diffId === message.id);
          items.push(diff);
        }
      }
    }
    if (isLatest) items.push(button('refresh', 'Régénérer la réponse', () => this.regenerate()));
    return h('div.assistant-actions', items);
  }

  // Note actions follow the note that is open, without repainting the thread.
  updateMessageActions() {
    if (!this.thread) return;
    const noteView = app.workspace?.activeNote;
    const loaded = !!(noteView && noteView.loaded);
    const canEdit = loaded && !noteView.project?.readOnly;
    const hasSelection = !!(this.selection && noteView && this.selection.path === noteView.path && this.selection.text);
    const exact = hasSelection && this.selection.contentSnapshot === noteView?.content &&
      typeof this.selection.start === 'number' && typeof this.selection.end === 'number';
    for (const el of this.thread.querySelectorAll('[data-needs]')) {
      const need = el.dataset.needs;
      el.hidden = need === 'diff' ? !loaded : !canEdit;
      if (need === 'replace') {
        el.disabled = hasSelection && !exact;
        el.title = hasSelection ? 'Remplacer la sélection' : 'Remplacer la note';
        el.setAttribute('aria-label', el.title);
      }
    }
  }

  renderPlanPreview(plan, message) {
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
        h('pre.assistant-stream-text', message.text),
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

  async snapshotBeforeReplace(view) {
    if (view?.dirty) {
      await view.flush();
    }
  }

  async insertIntoNote(answer) {
    const view = app.workspace?.activeNote;
    if (!view || !view.loaded) return toast('Ouvrez une note pour y insérer la réponse.');
    if (view.project?.readOnly) return toast('Cette note est en lecture seule.', { kind: 'error' });
    try {
      if (view.mode === 'reading') view.setMode(view.editMode || 'live');
      view.insertText(answer);
      await view.flush();
      toast('Réponse insérée dans la note.');
    } catch (error) {
      reportError(error);
    }
  }

  async replaceInNote(answer) {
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
          view.setContent(current.slice(0, start) + answer + current.slice(end), { step: true });
          view.render();
        } else if (source === 'visual') {
          view.setMode('rich');
          const range = view.rich?.rangeAt(start, end);
          if (!range || range.toString() !== text) {
            toast('La sélection visuelle a changé. Sélectionnez à nouveau le texte.', { kind: 'error' });
            return;
          }
          view.rich.selectOffsets(start, end);
          view.insertText(answer);
        } else {
          toast('Cette sélection ne peut pas être remplacée avec précision. Sélectionnez le texte directement dans la note.', { kind: 'error' });
          return;
        }
      } else {
        view.active = null;
        view.setContent(answer, { step: true });
        view.render();
      }

      await view.flush({ reason: 'ai' });
      this.selection = null;
      this.updateContext();
      this.updateMessageActions();
      toast(hasSelection ? 'Sélection remplacée.' : 'Note remplacée.');
    } catch (error) {
      reportError(error);
    }
  }

  async createNewNote(answer) {
    if (!answer) return;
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
        body: { name: title, content: answer, source: activePath },
      });
      await app.workspace?.waitFor?.(created.path);
      app.workspace?.openPath?.(created.path, { newTab: true });
      toast(`Note « ${Meta.stem(created.path)} » créée.`);
    } catch (error) {
      reportError(error);
    }
  }

  async copyText(answer, button) {
    try {
      await navigator.clipboard.writeText(answer);
      button.innerHTML = icon('check');
      setTimeout(() => { button.innerHTML = icon('copy'); }, 1400);
    } catch (error) {
      reportError(error);
    }
  }

  async applyStructure(plan) {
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
