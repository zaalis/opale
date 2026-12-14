// Opale — Embedded Web Pane view (WebView2 child panel when native, iframe/card fallback in browser).
import { app, h, icon, iconButton, toast } from './core.js';
import { ensureWorkspaceStyles, uiIcon } from './widgets/registry.js';

const SHORTCUTS = [
  { label: 'Google Docs', url: 'https://docs.google.com' },
  { label: 'Figma', url: 'https://www.figma.com' },
  { label: 'Miro', url: 'https://miro.com' },
  { label: 'GitHub', url: 'https://github.com' },
];

let activeNativeOwner = null;

export function normalizeWebUrl(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  const candidate = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsed;
  try { parsed = new URL(candidate); } catch { return ''; }
  if (parsed.protocol !== 'https:') return '';
  if (parsed.username || parsed.password) return '';
  return parsed.href;
}

export class WebPaneView {
  constructor(url = 'https://www.figma.com', title = '', options = {}) {
    ensureWorkspaceStyles();
    this.type = 'web';
    this.url = normalizeWebUrl(url);
    this.title = title || '';
    this.options = options;
    this.nativeOpen = false;
    this.visible = false;
    this.destroyed = false;
    this.history = [this.url];
    this.historyIndex = 0;
    this.build();
  }

  build() {
    this.backBtn = iconButton('back', 'Page précédente', () => this.go(-1));
    this.forwardBtn = iconButton('forward', 'Page suivante', () => this.go(1));
    this.reloadBtn = iconButton('refresh', 'Recharger la page', () => this.reload());
    this.urlInput = h('input.text-input.small.web-pane-url', {
      type: 'url',
      value: this.url,
      placeholder: 'https://…',
      spellcheck: false,
      'aria-label': 'Adresse web HTTPS',
    });
    this.goBtn = h('button.btn.small.primary', {
      type: 'button',
      onClick: () => this.navigate(this.urlInput.value),
    }, 'Aller');
    this.externalBtn = h('button.btn.small', {
      type: 'button',
      title: 'Ouvrir dans le navigateur système',
      onClick: () => this.openExternal(),
    }, h('span', { html: icon('external', 14) }), 'Navigateur');

    const shortcuts = h('div.web-pane-shortcuts', ...SHORTCUTS.map((item) =>
      h('button.w-pill', {
        type: 'button',
        title: item.url,
        onClick: () => this.navigate(item.url, item.label),
      }, item.label)
    ));

    this.bar = h('div.web-pane-bar',
      h('div.web-pane-nav', this.backBtn, this.forwardBtn, this.reloadBtn),
      this.urlInput,
      this.goBtn,
      shortcuts,
      this.externalBtn);

    this.stage = h('div.web-pane-stage');
    this.el = h('div.view.web-pane-view', this.bar, this.stage);

    this.urlInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        this.navigate(this.urlInput.value);
      }
    });

    this.resizeObserver = new ResizeObserver(() => this.syncBounds());
    this.resizeObserver.observe(this.stage);
    this.renderStage();
    this.updateNavButtons();
  }

  hasNativePanel() {
    return !!(app.nativeBridge?.isNative && app.nativeBridge?.capabilities?.webPanel && app.nativeBridge?.webPanel);
  }

  updateNavButtons() {
    const native = this.hasNativePanel();
    this.backBtn.disabled = !native && this.historyIndex <= 0;
    this.forwardBtn.disabled = !native && this.historyIndex >= this.history.length - 1;
  }

  updateHeader() {
    this.updateNavButtons();
  }

  navigate(rawUrl, nextTitle = '') {
    const clean = normalizeWebUrl(rawUrl);
    if (!clean) {
      toast('Seules les adresses HTTPS valides sont autorisées.', { kind: 'error' });
      this.urlInput.value = this.url;
      return;
    }
    this.url = clean;
    this.title = nextTitle || new URL(clean).hostname.replace(/^www\./, '');
    this.urlInput.value = clean;
    if (this.history[this.historyIndex] !== clean) {
      this.history.splice(this.historyIndex + 1);
      this.history.push(clean);
      this.historyIndex = this.history.length - 1;
    }
    this.updateNavButtons();
    if (this.hasNativePanel() && this.visible && activeNativeOwner === this) {
      app.nativeBridge.webPanel.navigate?.(clean).catch?.(() => {});
    } else {
      this.renderStage();
    }
    app.workspace?.renderTabs?.();
    app.workspace?.persist?.();
  }

  go(step) {
    if (this.hasNativePanel() && activeNativeOwner === this) {
      app.nativeBridge.webPanel.action?.(step < 0 ? 'back' : 'forward').catch?.(() => {});
      return;
    }
    const next = this.historyIndex + step;
    if (next < 0 || next >= this.history.length) return;
    this.historyIndex = next;
    this.url = this.history[next];
    this.urlInput.value = this.url;
    this.updateNavButtons();
    this.renderStage();
  }

  reload() {
    if (this.hasNativePanel() && activeNativeOwner === this) {
      app.nativeBridge.webPanel.action?.('reload').catch?.(() => {});
      return;
    }
    this.renderStage();
  }

  openExternal() {
    if (!this.url) return;
    if (app.nativeBridge?.shellOpen) {
      app.nativeBridge.shellOpen(this.url).catch(() => window.open(this.url, '_blank', 'noopener,noreferrer'));
    } else {
      window.open(this.url, '_blank', 'noopener,noreferrer');
    }
  }

  renderStage() {
    if (!this.url) {
      this.stage.replaceChildren(h('div.web-pane-fallback',
        h('span.web-pane-fallback-text', 'Cette adresse ne peut pas être ouverte dans un volet. Utilisez une adresse HTTPS.'),
        h('button.btn.small.primary', { type: 'button', onClick: () => this.urlInput.focus() }, 'Saisir une adresse HTTPS')));
      return;
    }
    if (this.hasNativePanel()) {
      this.stage.replaceChildren(
        h('div.web-pane-native-placeholder',
          h('div', { html: uiIcon('globe', 26) }),
          h('p', `Volet Web natif : ${this.url}`),
          h('button.btn.small', { type: 'button', onClick: () => this.openExternal() }, 'Ouvrir dans le navigateur'))
      );
      return;
    }

    const frame = h('iframe.web-pane-frame', {
      src: this.url,
      title: this.title || this.url,
      sandbox: 'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox',
      referrerpolicy: 'no-referrer',
    });

    const fallback = h('div.web-pane-fallback',
      h('span.web-pane-fallback-text', 'Si le site bloque l’intégration dans un cadre, ouvrez-le directement :'),
      h('button.btn.small.primary', { type: 'button', onClick: () => this.openExternal() },
        h('span', { html: icon('external', 13) }),
        `Ouvrir ${this.title || new URL(this.url).hostname}`));

    this.stage.replaceChildren(frame, fallback);
  }

  syncBounds() {
    if (this.destroyed || !this.url || !this.visible || !this.hasNativePanel()) return;
    const rect = this.stage.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;
    const bounds = {
      x: Math.round(rect.left),
      y: Math.round(rect.top),
      w: Math.round(rect.width),
      h: Math.round(rect.height),
    };
    activeNativeOwner = this;
    if (!this.nativeOpen) {
      this.nativeOpen = true;
      app.nativeBridge.webPanel.open?.(this.url, bounds).catch?.(() => {});
    } else {
      app.nativeBridge.webPanel.bounds?.(bounds).catch?.(() => {});
    }
  }

  onShow() {
    this.visible = true;
    this.updateNavButtons();
    if (this.hasNativePanel()) {
      if (activeNativeOwner && activeNativeOwner !== this) {
        activeNativeOwner.nativeOpen = false;
      }
      requestAnimationFrame(() => this.syncBounds());
    }
  }

  onHide() {
    this.visible = false;
    if (this.nativeOpen && this.hasNativePanel()) {
      this.nativeOpen = false;
      if (activeNativeOwner === this) {
        activeNativeOwner = null;
        app.nativeBridge.webPanel.close?.().catch?.(() => {});
      }
    }
  }

  destroy() {
    this.destroyed = true;
    this.onHide();
    this.resizeObserver?.disconnect();
  }
}
