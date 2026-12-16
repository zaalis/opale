// Opale — « Connecter un appareil » : the phone button and its small window.
import { api, app, bus, h, icon, iconButton, openModal, reportError, toast } from './core.js';

const IDLE_TITLE = 'Connecter un téléphone ou une tablette';

export function installPhone(ribbon) {
  let state = { active: false, devices: 0 };
  let modal = null;
  let chosen = 0;
  let content = null;

  const button = iconButton('phone', IDLE_TITLE, () => open().catch(reportError), '.ribbon-phone');
  button.hidden = true;
  ribbon.insertBefore(button, ribbon.querySelector('.ribbon-agent'));

  function paintButton() {
    button.classList.toggle('on', state.active);
    const title = !state.active ? IDLE_TITLE
      : state.devices ? `${state.devices} appareil${state.devices > 1 ? 's connectés' : ' connecté'} à ce coffre`
        : 'Partage activé : en attente d’un appareil';
    button.title = title;
    button.setAttribute('aria-label', title);
  }

  function update(next) {
    state = next;
    paintButton();
  }

  function inactiveView() {
    const start = h('button.btn.primary.phone-main', { type: 'button', onClick: async () => {
      start.disabled = true;
      try { chosen = 0; update(await api('/api/phone/start', { method: 'POST', body: {} })); render(); }
      catch (error) { start.disabled = false; reportError(error); }
    } }, 'Connecter un appareil');
    return h('div.phone-panel',
      h('div.phone-hero', { html: icon('phone', 40) }),
      h('p', 'Ouvrez ce coffre sur votre téléphone ou votre tablette en scannant un QR code.'),
      h('p.phone-hint', 'L’appareil doit être sur le même Wi-Fi que cet ordinateur.'),
      start);
  }

  function activeView() {
    const links = state.links || [];
    const link = links[chosen] || links[0];
    const stop = h('button.btn.danger.phone-main', { type: 'button', onClick: async () => {
      stop.disabled = true;
      try { update(await api('/api/phone/stop', { method: 'POST', body: {} })); toast('Partage arrêté. Les appareils sont déconnectés.'); render(); }
      catch (error) { stop.disabled = false; reportError(error); }
    } }, 'Arrêter le partage');
    if (!link) return h('div.phone-panel', h('p', 'Cet ordinateur n’est plus connecté à un réseau.'), stop);

    const field = h('input.text-input.phone-url', { type: 'text', value: link.url, readOnly: true, 'aria-label': 'Lien de connexion', onFocus: () => field.select() });
    const copy = h('button.btn', { type: 'button', onClick: () => navigator.clipboard.writeText(link.url).then(() => toast('Lien copié'), () => { field.focus(); toast('Copiez le lien avec Ctrl+C.'); }) }, 'Copier');
    const choice = links.length > 1
      ? h('select.phone-network', { 'aria-label': 'Réseau à utiliser', onChange: (event) => { chosen = Number(event.target.value); render(); } },
        links.map((item, index) => h('option', { value: String(index), selected: item === link }, item.label)))
      : null;
    const status = h(`p.phone-status${state.devices ? '.on' : ''}`, { role: 'status' }, h('span.dot'),
      state.devices ? `${state.devices} appareil${state.devices > 1 ? 's connectés' : ' connecté'}` : 'En attente d’un appareil…');
    return h('div.phone-panel',
      h('p', 'Scannez ce code avec l’appareil photo.'),
      h('div.phone-link', field, copy),
      h('div.phone-qr', { html: link.svg }),
      choice,
      status,
      h('p.phone-hint', 'Toute personne qui a ce lien peut lire et modifier vos notes. Le partage reste actif jusqu’à ce que vous l’arrêtiez ou fermiez Opale.'),
      stop);
  }

  function render() {
    if (!modal) return;
    content.replaceChildren(state.active ? activeView() : inactiveView());
    content.querySelector('.phone-main:not(.danger)')?.focus({ preventScroll: true });
  }

  async function refresh() {
    update(await api('/api/phone'));
    render();
  }

  async function open() {
    if (modal) return;
    update(await api('/api/phone'));
    content = h('div');
    modal = openModal({ title: 'Appareils', className: 'modal-small modal-phone', body: content, onClose: () => { modal = null; } });
    render();
  }

  bus.on('phone', (summary) => {
    const changed = summary.active !== state.active || summary.devices !== state.devices;
    update({ ...state, ...summary });
    if (changed && modal) refresh().catch(reportError);
  });
  app.openPhone = open;

  // Only the computer may manage sharing: a connected device gets a refusal
  // here and never sees the button.
  api('/api/phone').then((first) => { button.hidden = false; update(first); }).catch(() => {});
}
