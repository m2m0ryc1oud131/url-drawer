// Runs in the page's isolated world. Bounded work, with the user's scroll restored.
export async function prepareImages(expectedUrl) {
  if (location.href !== expectedUrl) return;
  const ready = image => image.complete && image.naturalWidth > 0 &&
    !(image.currentSrc.startsWith('data:') && image.naturalWidth <= 1 && image.naturalHeight <= 1 &&
      image.matches('[data-src],[data-srcset],[data-original],[data-lazy-src]'));
  const candidates = () => Array.prototype.slice.call(document.images, 0, 2000);
  const deferred = image => image.matches('[loading=lazy],[data-src],[data-srcset],[data-original],[data-lazy-src]') ||
    image.closest('picture')?.querySelector('source[data-srcset]');
  if (!candidates().some(image => !ready(image) && deferred(image))) return { url: location.href };
  const x = scrollX, y = scrollY, deadline = Date.now() + 4500;
  const lastRevealed = new WeakMap();
  const reveal = () => {
    const images = document.images;
    for (let i = 0; i < Math.min(images.length, 2000); i++) {
      const image = images[i];
      if (image.loading === 'lazy') image.loading = 'eager';
      if (ready(image)) continue;
      const lazy = image.getAttribute('data-src') || image.getAttribute('data-original') || image.getAttribute('data-lazy-src');
      const srcset = image.getAttribute('data-srcset');
      const previous = lastRevealed.get(image);
      if (!previous || previous.lazy !== lazy || previous.srcset !== srcset) {
        if (srcset && image.getAttribute('srcset') !== srcset) image.setAttribute('srcset', srcset);
        if (lazy && image.getAttribute('src') !== lazy) image.setAttribute('src', lazy);
        lastRevealed.set(image, { lazy, srcset });
      }
      for (const source of image.closest('picture')?.querySelectorAll('source[data-srcset]') || []) {
        const value = source.getAttribute('data-srcset');
        if (source.srcset !== value) source.srcset = value;
      }
    }
  };
  try {
    reveal();
    for (let step = 0; step < 12 && Date.now() < deadline; step++) {
      if (!candidates().some(image => !ready(image) && deferred(image))) break;
      if (document.documentElement.scrollHeight <= innerHeight) break;
      const top = Math.min(step * Math.max(400, innerHeight - 80), 20000);
      if (top === scrollY && step === 0) continue;
      window.scrollTo({ top, behavior: 'instant' });
      await new Promise(resolve => setTimeout(resolve, 100)); reveal();
      if (scrollY + innerHeight >= document.documentElement.scrollHeight) break;
    }
    const pending = Array.prototype.slice.call(document.images, 0, 2000).filter(image => !image.complete);
    if (pending.length) {
      let timer;
      try {
        await Promise.race([
          Promise.allSettled(pending.map(image => image.decode())),
          new Promise(resolve => { timer = setTimeout(resolve, Math.max(0, Math.min(1800, deadline - Date.now()))); })
        ]);
      } finally { clearTimeout(timer); }
    }
  } finally { window.scrollTo({ left: x, top: y, behavior: 'instant' }); }
  return { url: location.href };
}

// A page-origin retry carries the page's normal Referer and same-origin session.
// Cross-origin CORS/DRM restrictions remain enforced; never returns unlimited bodies.
export async function readPageImage(url, expectedUrl, allowNetwork = true) {
  if (location.href !== expectedUrl) return;
  const parsed = new URL(url, location.href);
  if (allowNetwork && ['http:', 'https:'].includes(parsed.protocol)) {
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 5000);
    try {
      const response = await fetch(parsed.href, { credentials: parsed.protocol === 'https:' ? 'same-origin' : 'omit', redirect: 'error', signal: controller.signal });
      const type = (response.headers.get('content-type') || '').split(';')[0];
      if (!response.ok || response.status === 206 || !type.startsWith('image/')) throw new Error('페이지 문맥에서도 이미지 원본을 읽지 못했습니다.');
      const reader = response.body.getReader(), chunks = [];
      let length = 0;
      try {
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          length += chunk.value.byteLength;
          if (length > 2 * 1024 ** 2) throw new Error('페이지 이미지 재시도 2MB 상한');
          chunks.push(chunk.value);
        }
      } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
      if (!length) throw new Error('빈 이미지 응답');
      const data = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(new Blob(chunks, { type }));
      });
      return { url: location.href, data, kind: 'original' };
    } catch { /* If the original cannot be read, try the image already on the page. */ }
    finally { clearTimeout(timer); }
  }
  if (location.href !== expectedUrl) return;
  const images = document.images;
  for (let i = 0; i < Math.min(images.length, 2000); i++) {
    const image = images[i];
    if ((image.currentSrc || image.src) !== parsed.href || !image.complete || !image.naturalWidth || image.naturalWidth * image.naturalHeight > 4000000) continue;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      canvas.getContext('2d').drawImage(image, 0, 0);
      const data = canvas.toDataURL('image/png');
      if (data.length <= 2 * 1024 ** 2) return { url: location.href, data, kind: 'pixels' };
    } catch { /* The browser can block pixel access for cross-origin images. */ }
    break;
  }
}
