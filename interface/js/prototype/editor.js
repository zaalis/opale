import { app, h, Meta, openModal, showMenu, toast } from '../core.js';
const Board = window.OpaleBoard;

// A frame owns the objects whose centres lie inside it. This keeps the .op
// representation compatible with the board model and its undo/save machinery.
export function within(frame, item) {
  const x = item.x + item.w / 2, y = item.y + item.h / 2;
  return item.id !== frame.id && item.kind !== 'frame' && item.kind !== 'connector' && x >= frame.x && y >= frame.y && x <= frame.x + frame.w && y <= frame.y + frame.h;
}
export function installPrototype(view) {
  if (view.prototype) return;
  const controller = new PrototypeController(view); view.prototype = controller;
}
class PrototypeController {
  constructor(view) {
    this.view = view;
    this.panel = h('aside.op-panel.board-ui', { 'aria-label': 'Création de maquette' });
    this.controls = h('div.op-controls');
    this.panel.append(h('strong', 'Opal Design'), h('button.design-mode-switch', { type: 'button', onClick: event => {
      const r = event.currentTarget.getBoundingClientRect();
      showMenu(r.left, r.bottom, [{ label: 'Création de maquette · actuel', disabled: true }, { label: 'Retour à l’atelier à nœuds', run: () => app.workspace.back() }]);
    } }, 'Création de maquette ▾'), h('p', 'Créez vos écrans, puis reliez leurs éléments.'),
    h('button.btn', { type: 'button', disabled: view.readOnly, onClick: () => this.addFrame() }, '+ Ajouter un écran'),
    h('button.btn.primary', { type: 'button', onClick: () => this.play() }, '▶ Aperçu du prototype'), this.controls);
    view.stage.append(this.panel); view.el.classList.add('is-prototype');
    this.oldSelect = view.select; const self = this;
    view.select = function (...args) { const result = self.oldSelect.apply(this, args); self.update(); return result; };
    this.update();
  }
  frames() { return this.view.doc.elements.filter(el => el.kind === 'frame'); }
  addFrame() {
    const view = this.view, p = view.viewCenter();
    const frame = Board.create('frame', { x: Math.round(p.x - 400), y: Math.round(p.y - 225), w: 800, h: 450, data: { title: `Écran ${this.frames().length + 1}` }, style: { fill: '#ffffff', stroke: '#d1d5db' } });
    const lastFrame = view.doc.elements.reduce((last, item, index) => item.kind === 'frame' ? index : last, -1);
    view.change(() => view.add(frame, lastFrame + 1)); view.select([frame.id]);
  }
  update() {
    const view = this.view, el = view.selected.length === 1 ? view.selected[0] : null;
    this.controls.replaceChildren(h('div.op-divider'), h('strong', 'Interaction au clic'));
    if (!el || el.kind === 'frame' || el.kind === 'connector') { this.controls.append(h('p', 'Sélectionnez un élément placé dans un écran pour choisir sa destination.')); return; }
    const select = h('select.text-input', { 'aria-label': 'Destination de l’interaction', disabled: view.readOnly });
    select.append(h('option', { value: '' }, 'Aucune interaction'));
    for (const frame of this.frames()) select.append(h('option', { value: frame.id }, frame.data.title || 'Écran'));
    select.value = el.data.opTarget || '';
    select.addEventListener('change', () => view.mutate(el, d => { if (select.value) d.opTarget = select.value; else delete d.opTarget; }));
    this.controls.append(h('label', 'Destination', select), h('p', 'Au clic, ouvrir l’écran choisi dans l’aperçu.'));
  }
  play() {
    const frames = this.frames(); if (!frames.length) return toast('Ajoutez un écran avant de lancer l’aperçu.', { kind: 'error' });
    const view = this.view, history = [], body = h('div.op-player'); let current = frames[0];
    const title = h('span.op-player-title'); const viewport = h('div.op-player-viewport');
    const render = () => {
      title.textContent = current.data.title || 'Écran'; viewport.replaceChildren();
      const stage = h('div.op-player-screen', { style: { width: `${current.w}px`, height: `${current.h}px`, background: current.style.fill || '#fff' } });
      for (const el of view.doc.elements.filter(item => within(current, item))) {
        const original = view.nodes.get(el.id); if (!original) continue;
        const node = original.cloneNode(true); node.classList.remove('is-selected');
        Object.assign(node.style, { transform: `translate(${el.x-current.x}px, ${el.y-current.y}px)${el.rotation ? ` rotate(${el.rotation}deg)` : ''}`, zIndex: 'auto' });
        node.querySelectorAll('[contenteditable],button,input,textarea,select,a').forEach(child => { child.tabIndex = -1; child.removeAttribute('contenteditable'); });
        node.style.pointerEvents = 'none'; stage.append(node);
        const destination = frames.find(frame => frame.id === el.data.opTarget);
        if (destination) {
          const hotspot = h('button.op-hotspot', { type: 'button', 'aria-label': `Ouvrir ${destination.data.title || 'écran'}`, style: { left: `${el.x-current.x}px`, top: `${el.y-current.y}px`, width: `${el.w}px`, height: `${el.h}px` }, onClick: () => { history.push(current); current = destination; render(); } });
          stage.append(hotspot);
        }
      }
      viewport.append(stage);
      requestAnimationFrame(() => { const scale = Math.min(1, (viewport.clientWidth - 32) / current.w, (viewport.clientHeight - 32) / current.h); stage.style.transform = `scale(${Math.max(.05, scale)})`; });
    };
    body.append(h('div.op-player-bar', h('button.btn', { type: 'button', onClick: () => { if (history.length) { current = history.pop(); render(); } } }, '← Retour'), title, h('button.btn', { type: 'button', onClick: () => { current = frames[0]; history.length = 0; render(); } }, 'Recommencer')), viewport);
    const modal = openModal({ title: 'Aperçu du prototype', body, className: 'op-player-modal' }); render();
  }
  destroy() { this.view.select = this.oldSelect; this.panel.remove(); this.view.el.classList.remove('is-prototype'); }
}
