// Opale on a phone or tablet (opened through the network). Nothing here runs
// in the window on the computer itself.
export const isRemote = !['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname);

const LONG_PRESS_MS = 550;

// Over plain http the browser withholds a few features the interface uses.
function fillMissingFeatures() {
  if (!crypto.randomUUID) {
    crypto.randomUUID = () => {
      const b = crypto.getRandomValues(new Uint8Array(16));
      b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
      const x = [...b].map((v) => v.toString(16).padStart(2, '0')).join('');
      return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
    };
  }
  if (!navigator.clipboard) {
    Object.defineProperty(navigator, 'clipboard', { value: {
      async writeText(text) {
        const area = document.createElement('textarea');
        area.value = text; area.style.position = 'fixed'; area.style.opacity = '0';
        document.body.append(area); area.select();
        const done = document.execCommand('copy');
        area.remove();
        if (!done) throw new Error('Copie impossible sur cet appareil.');
      },
      async readText() { throw new Error('Utilisez « Coller » du clavier.'); },
    } });
  }
}

// A long press stands for the right click (Safari on iPhone sends none).
function installLongPress() {
  let timer = 0; let start = null; let swallow = false;
  const cancel = () => { clearTimeout(timer); timer = 0; };
  document.addEventListener('touchstart', (event) => {
    cancel(); swallow = false;
    const target = event.target.closest?.('.tree, .tabs');
    if (!target || event.touches.length !== 1) return;
    const touch = event.touches[0];
    start = { x: touch.clientX, y: touch.clientY };
    const element = event.target;
    timer = setTimeout(() => {
      swallow = true;
      element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: start.x, clientY: start.y }));
    }, LONG_PRESS_MS);
  }, { passive: true });
  document.addEventListener('touchmove', (event) => {
    const touch = event.touches[0];
    if (timer && Math.hypot(touch.clientX - start.x, touch.clientY - start.y) > 10) cancel();
  }, { passive: true });
  document.addEventListener('touchend', (event) => { cancel(); if (swallow) event.preventDefault(); }, { passive: false });
  document.addEventListener('touchcancel', cancel);
  // Android sends its own contextmenu: do not open the menu twice.
  document.addEventListener('contextmenu', (event) => { if (event.isTrusted) cancel(); }, true);
}

// Two fingers zoom a moodboard or the graph; one finger moves the graph.
function installCanvasTouch() {
  let pinch = 0; let single = null;
  const middle = ([a, b]) => ({ clientX: (a.clientX + b.clientX) / 2, clientY: (a.clientY + b.clientY) / 2, span: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) });
  const mouse = (target, type, touch) => target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: touch.clientX, clientY: touch.clientY }));
  const pointers = new Set();
  document.addEventListener('pointerdown', (event) => { if (event.pointerType === 'touch') pointers.add(event.pointerId); }, true);
  for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, (event) => pointers.delete(event.pointerId), true);

  document.addEventListener('touchstart', (event) => {
    const canvas = event.target.closest?.('.graph-canvas');
    const surface = canvas || event.target.closest?.('.board-stage');
    if (!surface) return;
    if (event.touches.length === 2) {
      // Stop whatever the first finger had started (drawing, moving).
      if (single) { mouse(window, 'mouseup', { clientX: -1e4, clientY: -1e4 }); single = null; }
      for (const id of [...pointers]) surface.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: id, pointerType: 'touch' }));
      pinch = middle(event.touches).span;
    } else if (canvas && event.touches.length === 1) {
      event.preventDefault();
      single = { canvas, last: event.touches[0] };
      mouse(canvas, 'mousedown', event.touches[0]);
    }
  }, { passive: false, capture: true });
  document.addEventListener('touchmove', (event) => {
    const surface = event.target.closest?.('.graph-canvas, .board-stage');
    if (!surface) return;
    if (pinch && event.touches.length === 2) {
      event.preventDefault();
      const now = middle(event.touches);
      // The board zooms 1 % per wheel unit with Ctrl, the graph 0.15 %.
      const speed = surface.matches('.graph-canvas') ? 0.0015 : 0.01;
      surface.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, clientX: now.clientX, clientY: now.clientY, deltaY: -Math.log(now.span / pinch) / speed }));
      pinch = now.span;
    } else if (single) {
      event.preventDefault();
      single.last = event.touches[0];
      mouse(window, 'mousemove', single.last);
    }
  }, { passive: false, capture: true });
  const end = (event) => {
    if (event.touches.length < 2) pinch = 0;
    if (single && !event.touches.length) { event.preventDefault(); mouse(window, 'mouseup', single.last); single = null; }
  };
  document.addEventListener('touchend', end, { passive: false, capture: true });
  document.addEventListener('touchcancel', end, { passive: false, capture: true });
}

if (isRemote) {
  document.documentElement.classList.add('is-remote');
  fillMissingFeatures();
  installLongPress();
  installCanvasTouch();
}
