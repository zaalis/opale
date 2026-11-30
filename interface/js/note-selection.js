// Chromium limits native mouse selection to the editing host where the drag
// began. Bridge only drags that cross from the filename into the note or back.
export function bindPageSelection(view) {
  const { sizer, titleEl, body, scroller } = view;
  const region = node => titleEl.contains(node) ? titleEl : body.contains(node) ? body : null;
  const caret = event => {
    const point = document.caretRangeFromPoint(event.clientX, event.clientY);
    return point && region(point.startContainer) ? point : null;
  };
  let drag, paused;
  function resumeEditing() {
    if (!paused) return;
    for (const [host, value] of paused) {
      if (!host.hasAttribute('contenteditable')) host.setAttribute('contenteditable', value);
    }
    paused = null;
  }
  function select(start, end) {
    getSelection().setBaseAndExtent(start.startContainer, start.startOffset, end.startContainer, end.startOffset);
  }
  function onSelection() {
    if (!paused || drag?.crossed) return;
    const selection = getSelection();
    const from = region(selection.anchorNode), to = region(selection.focusNode);
    if (!from || !to || from === to) resumeEditing();
  }
  document.addEventListener('selectionchange', onSelection);
  sizer.addEventListener('mousedown', event => {
    if (paused) getSelection().removeAllRanges();
    resumeEditing();
    drag = null;
    if (event.button !== 0 || event.detail !== 1 || event.shiftKey || event.target.closest('textarea, input, button')) return;
    const point = caret(event);
    if (point) drag = { point, region: region(point.startContainer), crossed: false };
  });
  sizer.addEventListener('mousemove', event => {
    if (!drag || !(event.buttons & 1)) return;
    const point = caret(event);
    if (!point || (!drag.crossed && drag.region === region(point.startContainer))) return;
    event.preventDefault();
    if (!drag.crossed) {
      drag.crossed = true;
      // A Range can cross editing hosts, but Chromium clips its painted
      // highlight and clipboard text to the first host. Pause those hosts
      // during this read-only selection and restore them with the next caret.
      scroller.focus({ preventScroll:true });
      paused = [titleEl, view.rich?.el].filter(host => host?.hasAttribute('contenteditable') && host.isContentEditable)
        .map(host => [host, host.getAttribute('contenteditable')]);
      for (const [host] of paused) host.removeAttribute('contenteditable');
    }
    drag.end = point;
    select(drag.point, point);
  });
  const finish = () => {
    if (drag?.crossed) {
      select(drag.point, drag.end);
    }
    drag = null;
    onSelection();
  };
  window.addEventListener('mouseup', finish);
  sizer.addEventListener('dragstart', event => { if (drag?.crossed) event.preventDefault(); });
  scroller.addEventListener('keydown', event => {
    if (paused && event.key === 'Escape') {
      getSelection().removeAllRanges();
      resumeEditing();
    }
  });
  return () => {
    resumeEditing();
    document.removeEventListener('selectionchange', onSelection);
    window.removeEventListener('mouseup', finish);
  };
}
