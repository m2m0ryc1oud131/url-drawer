// Classic script so the listener exists before the deferred module and the first paint.
(() => {
  let pending;
  const selector = 'button[data-view], #save-current-group, #save-all-folder, #copy-all, #checkpoint, #add-folder';
  function remember(event) {
    const button = event.target.closest?.(selector);
    if (!button || button.disabled || button.hidden) return;
    event.stopImmediatePropagation();
    if (pending && pending !== button) pending.removeAttribute('aria-busy');
    pending = button;
    button.setAttribute('aria-busy', 'true');
  }
  document.addEventListener('click', remember, true);
  document.addEventListener('drawer-manager-ready', () => {
    document.removeEventListener('click', remember, true);
    const button = pending;
    pending = null;
    if (!button) return;
    button.removeAttribute('aria-busy');
    if (button.isConnected !== false && !button.hidden && !button.disabled) button.click();
  }, { once: true });
})();
