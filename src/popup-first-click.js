// Install before the browser paints the buttons. The module can take longer
// to load when the toolbar opens for the first time.
(() => {
  let pending;
  let openingGroups = false;
  // This path must work even if the deferred module or its imports never finish.
  // The worker resolves the focused normal window when no window id is supplied.
  async function openGroups(button) {
    if (openingGroups) return;
    openingGroups = true;
    const label = button.querySelector("span").textContent;
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    button.querySelector("span").textContent = '여는 중…';
    try {
      const request = { action: 'openManager', data: { view: 'groups' } };
      const result = await chrome.runtime.sendMessage(request).catch(async error => {
        // Only retry when no receiver existed. A lost reply may mean it already opened.
        if (!/Receiving end does not exist/i.test(error.message)) throw error;
        await new Promise(resolve => setTimeout(resolve, 100));
        return chrome.runtime.sendMessage(request);
      });
      if (!result?.ok) throw new Error(result?.error || '서랍을 열 수 없습니다.');
      window.close();
    } catch (error) {
      const toast = document.querySelector('#toast');
      if (toast) {
        toast.textContent = error.message;
        toast.className = 'toast visible error';
        setTimeout(() => { toast.className = 'toast'; }, 6000);
      }
    } finally {
      openingGroups = false;
      button.querySelector("span").textContent = label;
      button.disabled = false;
      button.removeAttribute('aria-busy');
    }
  }
  document.addEventListener('click', event => {
    const button = event.target.closest?.('#manage');
    if (!button || chrome.extension.inIncognitoContext || button.hidden || button.disabled) return;
    event.stopImmediatePropagation();
    if (pending) pending.removeAttribute('aria-busy');
    pending = null;
    void openGroups(button);
  }, true);
  const selector = '[data-popup-action], #tab-overview button, #copy';
  function remember(event) {
    const button = event.target.closest?.(selector);
    if (!button || button.disabled || button.hidden) return;
    if (button.hasAttribute('data-normal-only') && chrome.extension.inIncognitoContext) return;
    event.stopImmediatePropagation();
    if (pending && pending !== button) pending.removeAttribute('aria-busy');
    pending = button;
    button.setAttribute('aria-busy', 'true');
  }
  document.addEventListener('click', remember, true);
  document.addEventListener('drawer-popup-ready', () => {
    document.removeEventListener('click', remember, true);
    const button = pending;
    pending = null;
    if (!button) return;
    button.removeAttribute('aria-busy');
    if (button.isConnected !== false && !button.hidden && !button.disabled) button.click();
  }, { once: true });
})();
