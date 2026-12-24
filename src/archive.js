import { bytes, urlInfo } from './core.js';
import { ZipWriter } from './zip.js';
import { cssReferences, rewriteCss } from './archive-css.js';
import { archiveNodes, inlineStyleText } from './archive-dom.js';

export const ARCHIVE_LIMITS = Object.freeze({ html: 4 * 1024 ** 2, report: 4 * 1024 ** 2, css: 2 * 1024 ** 2, resources: 2000, asset: 32 * 1024 ** 2, media: 512 * 1024 ** 2, total: 2 * 1024 ** 3, mhtml: 32 * 1024 ** 2 });
const imageExtensions = new Map(Object.entries({
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/avif': 'avif',
  'image/gif': 'gif', 'image/svg+xml': 'svg', 'image/bmp': 'bmp', 'image/x-icon': 'ico',
  'image/vnd.microsoft.icon': 'ico', 'image/apng': 'apng', 'image/tiff': 'tiff'
}));
export function hostPattern(url) { const parsed = new URL(urlInfo(url).url); return `${parsed.protocol}//${parsed.hostname}/*`; }
export const ALL_SITE_ORIGINS = Object.freeze(['http://*/*', 'https://*/*']);
const memoMarker = '<!-- url-drawer:memo -->\n';
export function archiveMemoMarkdown({ title, url, memo, createdAt }) {
  const heading = String(title || '보관').replace(/[\r\n]+/g, ' ').trim() || '보관';
  const body = String(memo || '').replace(/\r\n/g, '\n');
  const date = new Date(createdAt);
  const created = Number.isFinite(date.getTime()) ? `created: "${date.toISOString()}"\n` : '';
  return `---\ntitle: ${JSON.stringify(heading)}\nsource: ${JSON.stringify(url)}\n${created}---\n\n# ${heading}\n\n[오프라인 페이지](./index.html)\n\n${memoMarker}${body}${body && !body.endsWith('\n') ? '\n' : ''}`;
}
export function archiveMemoBody(markdown) {
  const normalized = markdown.replace(/\r\n/g, '\n');
  const marker = normalized.indexOf(memoMarker);
  if (marker !== -1 && normalized.startsWith('---\n')) return normalized.slice(marker + memoMarker.length).replace(/\n$/, '');
  const legacy = /^# [^\n]*\n\n- 주소: https?:\/\/[^\n]+\n\n/u.exec(normalized);
  return legacy ? normalized.slice(legacy[0].length).replace(/\n$/, '') : normalized;
}
function trimTrailing(text, chars) {
  let end = text.length;
  while (end > 0 && chars.includes(text[end - 1])) end--;
  return text.slice(0, end);
}
export function archiveName(title) { return `${trimTrailing(String(title || 'page').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_'), '. ').slice(0, 70) || 'page'}-${new Date().toLocaleDateString('sv-SE')}.zip`; }
export function linkedMediaKind(url) {
  let pathname; try { const parsed = new URL(url); if (!['http:', 'https:'].includes(parsed.protocol)) return null; pathname = parsed.pathname; } catch { return null; }
  if (/\.(mp3|m4a|aac|wav|ogg|oga|flac|opus)$/i.test(pathname)) return 'audio';
  if (/\.(mp4|webm|ogv|mov|m4v)$/i.test(pathname)) return 'video';
  return null;
}

// This function runs once in the selected page's isolated scripting world. It has no external dependencies.
export function capturePage() {
  const original = [...document.querySelectorAll('*')];
  if (original.length > 30000) throw new Error('DOM 요소가 30,000개를 초과합니다. 필요한 부분만 표시한 뒤 저장하세요.');
  const clone = document.documentElement.cloneNode(true), warnings = [], media = [], imageCopies = [], styleCopies = [];
  const copied = [clone, ...clone.querySelectorAll('*')], transientImages = new Set(), scopes = [clone], seenSheets = new Set(), shadowTemplates = new Set();
  let pendingImages = 0, skippedRoots = 0, copyBytes = 0, styleBytes = 0;
  const sheetText = rules => Array.from(rules, rule => rule.cssText).join('\n');
  const appendAdoptedStyles = (sheets, destination) => {
    for (const sheet of sheets || []) {
      if (sheet.disabled) continue;
      const style = document.createElement('style');
      if (sheet.media?.mediaText) style.media = sheet.media.mediaText;
      style.textContent = sheetText(sheet.cssRules).replace(/<(?=\/style\b)/gi, '\\3c ');
      destination.append(style);
    }
  };
  const copySheet = sheet => {
    if (!sheet?.href || seenSheets.has(sheet) || seenSheets.size >= 100) return;
    seenSheets.add(sheet);
    try {
      const rules = sheet.cssRules, text = sheetText(rules), size = new TextEncoder().encode(text).byteLength;
      if (size > 2 * 1024 ** 2 || styleBytes + size > 4 * 1024 ** 2) return;
      const href = new URL(sheet.href); href.hash = '';
      styleCopies.push({ url: href.href, base: sheet.href, text, size });
      styleBytes += size;
      for (const rule of rules) if (rule.styleSheet) copySheet(rule.styleSheet);
    } catch { /* Cross-origin rules can fall back to a permitted file request. */ }
  };
  for (let i = 0; i < original.length; i++) {
    const src = original[i], dest = copied[i]; if (!dest) continue;
    if (src.shadowRoot) {
      const root = src.shadowRoot, elements = root.querySelectorAll('*');
      if (original.length + elements.length > 30000) skippedRoots++;
      else {
        const template = document.createElement('template');
        template.setAttribute('shadowrootmode', 'open');
        for (const child of root.childNodes) template.content.append(child.cloneNode(true));
        original.push(...elements); copied.push(...template.content.querySelectorAll('*'));
        appendAdoptedStyles(root.adoptedStyleSheets, template.content);
        scopes.push(template.content); shadowTemplates.add(template); dest.prepend(template);
      }
    }
    if (src.sheet?.disabled) dest.remove();
    else if (src.tagName === 'LINK' && src.relList.contains('stylesheet')) copySheet(src.sheet);
    else if (src.tagName === 'STYLE' && src.sheet) {
      try {
        dest.textContent = sheetText(src.sheet.cssRules).replace(/<(?=\/style\b)/gi, '\\3c ');
        for (const rule of src.sheet.cssRules) if (rule.styleSheet) copySheet(rule.styleSheet);
      } catch { /* Keep accessible inline text when the CSSOM is unavailable. */ }
    }
    if (src.tagName === 'IMG') {
      const lazy = src.getAttribute('data-src') || src.getAttribute('data-original') || src.getAttribute('data-lazy-src');
      const placeholder = src.currentSrc.startsWith('data:') && src.naturalWidth <= 1 && src.naturalHeight <= 1 && lazy;
      const loaded = src.complete && src.naturalWidth && !placeholder;
      const value = loaded ? src.currentSrc || src.src : lazy || src.currentSrc || src.src;
      if (value) dest.setAttribute('src', value);
      dest.removeAttribute('srcset'); dest.removeAttribute('sizes'); dest.removeAttribute('loading');
      if (!src.complete || !src.naturalWidth) pendingImages++;
      // Blob URLs can disappear with the page. Copy only those at capture time.
      if (value.startsWith('blob:') && !transientImages.has(value) && transientImages.size < 24 && src.naturalWidth && src.naturalWidth * src.naturalHeight <= 4000000 && copyBytes < 8 * 1024 ** 2) {
        transientImages.add(value);
        try { const canvas = document.createElement('canvas'); canvas.width = src.naturalWidth; canvas.height = src.naturalHeight; canvas.getContext('2d').drawImage(src, 0, 0);
          const data = canvas.toDataURL('image/png'); if (data.length <= 2 * 1024 ** 2 && copyBytes + data.length <= 8 * 1024 ** 2) { imageCopies.push({ url: value, data }); copyBytes += data.length; }
        } catch { /* Cross-origin tainted images must use a permitted original response. */ }
      }
    }
    if (src.tagName === 'SOURCE' && src.parentElement?.tagName === 'PICTURE') dest.removeAttribute('srcset');
    if (['VIDEO', 'AUDIO'].includes(src.tagName)) {
      const value = src.currentSrc || src.src || src.querySelector('source')?.src || '';
      media.push({ url: value, kind: src.tagName.toLowerCase(), protected: !!src.mediaKeys });
      dest.setAttribute('src', value); dest.setAttribute('controls', ''); dest.removeAttribute('autoplay'); dest.setAttribute('preload', 'none');
      dest.querySelectorAll('source').forEach(s => s.remove());
    }
    if (src.tagName === 'VIDEO' && src.poster) dest.setAttribute('poster', src.poster);
    if (src.tagName === 'CANVAS') {
      try { if (src.width * src.height > 4000000) throw new Error(); const img = document.createElement('img'); const data = src.toDataURL('image/png'); if (data.length > 2 * 1024 * 1024) throw new Error(); img.src = data; img.width = src.width; img.height = src.height; img.decoding = 'async'; img.loading = 'lazy'; dest.replaceWith(img); }
      catch { const placeholder = document.createElement('p'); placeholder.textContent = '[Canvas 이미지: 접근 또는 크기 제한으로 보관 제외]'; dest.replaceWith(placeholder); warnings.push('일부 canvas는 접근 제한 또는 크기 제한으로 이미지 저장에서 제외했습니다.'); }
    }
    for (const attr of [...dest.attributes]) {
      if (/^on/i.test(attr.name) || ['nonce', 'integrity', 'crossorigin', 'srcdoc', 'ping', 'autofocus'].includes(attr.name.toLowerCase())) dest.removeAttribute(attr.name);
    }
    if (src.tagName === 'INPUT') { dest.removeAttribute('value'); dest.checked = false; dest.removeAttribute('checked'); dest.setAttribute('disabled', ''); }
    if (src.tagName === 'TEXTAREA') { dest.textContent = ''; dest.setAttribute('disabled', ''); }
    if (src.tagName === 'SELECT' || src.tagName === 'BUTTON') dest.setAttribute('disabled', '');
    if (src.tagName === 'FORM') { dest.removeAttribute('action'); dest.removeAttribute('method'); }
  }
  appendAdoptedStyles(document.adoptedStyleSheets, clone.querySelector('body') || clone);
  const select = selector => scopes.flatMap(scope => [...scope.querySelectorAll(selector)]);
  for (const template of select('template[shadowrootmode]')) if (!shadowTemplates.has(template)) template.remove();
  const embeds = select('iframe,object,embed').length;
  if (embeds) warnings.push(`외부 삽입 콘텐츠 ${embeds}개는 index.html에 포함하지 않습니다. page.mhtml 보조본과 원본 링크를 참고하세요.`);
  select('script,iframe,object,embed,base,noscript,meta[http-equiv],link:not([rel~="stylesheet"]),svg animate,svg set,svg animateMotion,svg animateTransform').forEach(el => el.remove());
  select('a[href],area[href]').forEach(el => {
    const value = el.getAttribute('href');
    if (value?.startsWith('#')) return;
    try { const url = new URL(value, document.baseURI); if (!['http:', 'https:'].includes(url.protocol)) throw new Error(); el.setAttribute('href', url.href); el.setAttribute('target', '_blank'); el.setAttribute('rel', 'noopener noreferrer'); }
    catch { el.removeAttribute('href'); }
  });
  // Resolve relative resource references before removing the document's base URL.
  for (const el of select('[src],[poster],link[rel~="stylesheet"],[background],svg image,svg use')) {
    for (const name of ['src', 'poster', 'background', 'href', 'xlink:href']) {
      const raw = el.getAttribute(name); if (!raw || raw.startsWith('#') || raw.startsWith('data:')) continue;
      try { el.setAttribute(name, new URL(raw, document.baseURI).href); } catch { el.removeAttribute(name); }
    }
  }
  let imageIndex = 0;
  for (const img of select('img')) {
    img.setAttribute('decoding', 'async');
    if (imageIndex++ >= 4) img.setAttribute('loading', 'lazy');
  }
  if (pendingImages) warnings.push(`아직 로드되지 않았거나 실패한 이미지 ${pendingImages}개가 있습니다. 현재 DOM에 있는 주소는 저장을 시도합니다.`);
  if (skippedRoots) warnings.push(`DOM 요소 한도 때문에 Shadow DOM 구성 요소 ${skippedRoots}개를 제외했습니다.`);
  warnings.push('무한 스크롤로 아직 생성되지 않은 콘텐츠·페이지 스크립트·로그인 상태·상호작용은 보관하지 않습니다.');
  const html = `<!doctype html>\n${clone.outerHTML}`;
  if (new TextEncoder().encode(html).byteLength > 4 * 1024 * 1024) throw new Error('정리한 HTML이 4MB를 초과합니다.');
  return { title: document.title.slice(0, 200), url: location.href, base: document.baseURI, html, media, imageCopies, styleCopies, warnings };
}
function urlReference(raw, base) {
  const reference = new URL(raw, base), hash = reference.hash;
  reference.hash = '';
  return { url: reference.href, hash };
}
export function createArchivePlan(snapshot) {
  if (bytes(snapshot.html) > ARCHIVE_LIMITS.html) throw new Error('HTML이 4MB를 초과합니다.');
  const doc = new DOMParser().parseFromString(snapshot.html, 'text/html');
  const plan = { title: snapshot.title, url: snapshot.url, base: snapshot.base, tabId: snapshot.tabId, doc, assets: [], map: new Map(), warnings: [...snapshot.warnings], excluded: [], inline: [], includeLinkedMedia: !!snapshot.includeLinkedMedia };
  const imageCopies = new Map(snapshot.imageCopies?.map(entry => [entry.url, entry.data]));
  const styleCopies = new Map(snapshot.styleCopies?.map(entry => [entry.url, entry]));
  const mediaByUrl = new Map(snapshot.media.map(entry => [entry.url, entry]));
  const add = (raw, kind, base = plan.base) => {
    if (!raw || raw.startsWith('#') || raw.startsWith('data:')) return null;
    let url;
    const copy = kind === 'image' ? imageCopies.get(raw) : null;
    try {
      const reference = urlReference(raw, base);
      url = reference.url.startsWith('blob:') && kind === 'image' ? reference.url : urlInfo(reference.url).url;
    } catch { plan.warnings.push(`${kind} 리소스 제외: HTTP(S) 원본 파일 주소가 아닙니다.`); return null; }
    if (plan.map.has(url)) {
      const existing = plan.map.get(url);
      if (kind === 'css') { existing.kind = kind; existing.path = existing.path.replace(/\.[^.]+$/, '.css'); existing.styleCopy = styleCopies.get(url); }
      else if (existing.kind !== 'css' && (existing.kind === 'asset' || ['audio', 'video'].includes(kind))) existing.kind = kind;
      if (copy) existing.imageCopy = copy;
      return existing;
    }
    if (plan.assets.length >= ARCHIVE_LIMITS.resources) {
      if (!plan.resourceLimitReached) plan.warnings.push('리소스가 2,000개를 초과해 나머지 파일을 보관에서 제외했습니다.');
      plan.resourceLimitReached = true;
      return null;
    }
    const suffix = new URL(url).pathname.match(/\.([a-z0-9]{1,8})$/i)?.[1]?.toLowerCase();
    const ext = kind === 'css' ? 'css' : suffix && !['php','aspx','html','htm','exe','js','mjs','bat','cmd','ps1'].includes(suffix) ? suffix : kind === 'video' ? 'mp4' : kind === 'audio' ? 'mp3' : 'bin';
    const asset = { url, kind, origin: url.startsWith('blob:') ? null : hostPattern(url), path: `assets/${String(plan.assets.length + 1).padStart(4, '0')}.${ext}`, status: 'pending', ...(copy ? { imageCopy: copy } : {}) };
    if (kind === 'css' && styleCopies.has(url)) asset.styleCopy = styleCopies.get(url);
    plan.assets.push(asset); plan.map.set(url, asset); return asset;
  };
  plan.add = add;
  const select = selector => archiveNodes(doc, selector);
  for (const el of select('link[rel~="stylesheet"]')) add(el.getAttribute('href'), 'css');
  for (const el of select('img[src],input[type=image][src]')) add(el.getAttribute('src'), 'image');
  for (const el of select('video,audio')) {
    const raw = el.getAttribute('src') || '', media = mediaByUrl.get(raw);
    if (raw.startsWith('data:') && !media?.protected) continue;
    if (!/^https?:/i.test(raw) || /\.(m3u8|mpd)(?:[?#]|$)/i.test(raw) || media?.protected) {
      const reason = media?.protected ? 'DRM 미디어' : raw.startsWith('blob:') ? 'blob·MSE 스트리밍' : /\.(m3u8|mpd)(?:[?#]|$)/i.test(raw) ? 'HLS·DASH 스트리밍' : '직접 HTTP(S) 파일 주소 없음';
      plan.excluded.push({ kind: el.tagName.toLowerCase(), url: raw, reason });
      plan.warnings.push(`${el.tagName.toLowerCase()} 제외: ${reason}`);
      el.removeAttribute('src');
    } else add(raw, el.tagName.toLowerCase());
  }
  if (plan.includeLinkedMedia) {
    for (const el of select('a[href]')) {
      const raw = el.getAttribute('href'), kind = linkedMediaKind(raw);
      if (kind) add(raw, kind);
    }
  }
  for (const el of select('video[poster]')) add(el.getAttribute('poster'), 'image');
  for (const el of select('track[src]')) add(el.getAttribute('src'), 'track');
  for (const el of select('[background]')) add(el.getAttribute('background'), 'image');
  for (const el of select('svg image,svg use')) add(el.getAttribute('href') || el.getAttribute('xlink:href'), 'image');
  for (const el of select('style,[style]')) {
    const attribute = el.tagName !== 'STYLE', text = attribute ? el.getAttribute('style') : el.textContent;
    plan.inline.push({ attribute, text }); discoverCss(plan, text, plan.base);
  }
  return plan;
}
function discoverCss(plan, text, base) {
  for (const item of cssReferences(text || '')) {
    const asset = plan.add(item.raw, item.imported ? 'css' : 'asset', base);
    if (asset?.kind === 'asset' && (item.image || /\.(avif|gif|ico|jpe?g|png|svg|webp)(?:[?#]|$)/i.test(item.raw))) asset.tryImage = true;
  }
}
function originPermission() {
  const checked = new Map();
  return async origin => {
    if (!origin) return false;
    const previous = checked.get(origin);
    if (previous && performance.now() - previous.at < 5000) return previous.promise;
    const promise = chrome.permissions.contains({ origins: [origin] });
    checked.set(origin, { promise, at: performance.now() });
    return promise;
  };
}
export async function missingOrigins(plan, permitted = originPermission()) {
  const origins = [...new Set(plan.assets.filter(asset => !asset.styleCopy).map(asset => asset.origin).filter(Boolean))];
  const allowed = await Promise.all(origins.map(permitted));
  return origins.filter((_, index) => !allowed[index]);
}
export function archiveRequestCredentials(resourceUrl, pageUrl) {
  try {
    const resource = new URL(resourceUrl);
    return resource.protocol === 'https:' && resource.origin === new URL(pageUrl).origin ? 'include' : 'omit';
  } catch {
    return 'omit';
  }
}

async function timedFetch(url, pageUrl, signal) {
  const controller = new AbortController(); let timer;
  const abort = () => controller.abort(signal.reason); signal?.addEventListener('abort', abort, { once: true });
  const touch = () => { clearTimeout(timer); timer = setTimeout(() => controller.abort(new Error('30초 동안 파일 응답이 없습니다.')), 30000); };
  const close = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); controller.abort(); };
  if (signal?.aborted) { close(); signal.throwIfAborted(); }
  touch();
  try {
    const response = await fetch(url, { credentials: archiveRequestCredentials(url, pageUrl), redirect: 'manual', referrerPolicy: 'no-referrer', signal: controller.signal });
    if (response.type === 'opaqueredirect' || [301, 302, 303, 307, 308].includes(response.status)) throw new Error('파일 주소가 다른 주소로 이동합니다. 직접 파일 주소를 사용하세요.');
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return { response, close, touch };
  }
  catch (error) { close(); throw error; }
}
export async function prepareStyles(plan, signal) {
  const permitted = originPermission();
  const readStyle = async asset => {
    if (asset.styleCopy) return asset.styleCopy;
    if (!await permitted(asset.origin)) return null;
    if ((plan.cssReadBytes || 0) >= 8 * 1024 ** 2 || (plan.cssRequests || 0) >= 100) { asset.prepareError = 'CSS 분석 총 8MB·100회 요청 상한 초과'; return null; }
    plan.cssRequests = (plan.cssRequests || 0) + 1;
    let fetcher;
    try {
      fetcher = await timedFetch(asset.url, plan.url, signal);
      if ((fetcher.response.headers.get('content-type') || '').toLowerCase().includes('text/html')) throw new Error('CSS 대신 HTML·로그인 페이지가 응답했습니다.');
      const length = Number(fetcher.response.headers.get('content-length'));
      if (length > ARCHIVE_LIMITS.css) throw new Error('CSS 2MB 상한 초과');
      const reader = fetcher.response.body.getReader(), decoder = new TextDecoder(); let text = '', total = 0;
      try {
        for (;;) { const c = await reader.read(); if (c.done) break; total += c.value.byteLength; plan.cssReadBytes = (plan.cssReadBytes || 0) + c.value.byteLength; if (total > ARCHIVE_LIMITS.css || plan.cssReadBytes > 8 * 1024 ** 2) throw new Error('CSS 개별 2MB·분석 합계 8MB 상한 초과'); text += decoder.decode(c.value, { stream: true }); fetcher.touch(); }
        text += decoder.decode();
      } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
      return { text, base: fetcher.response.url || asset.url, size: total };
    } catch (error) { if (signal?.aborted) throw error; asset.prepareError = error.message; }
    finally { fetcher?.close(); }
    return null;
  };
  const attempted = new Set();
  for (;;) {
    signal?.throwIfAborted();
    const batch = plan.assets.filter(asset => asset.kind === 'css' && asset.text === undefined && !attempted.has(asset)).slice(0, 4);
    if (!batch.length) break;
    batch.forEach(asset => attempted.add(asset));
    const styles = await Promise.all(batch.map(readStyle));
    for (const [index, style] of styles.entries()) {
      if (!style) continue;
      const asset = batch[index], size = style.size ?? bytes(style.text);
      if (size > ARCHIVE_LIMITS.css || (plan.cssBytes || 0) + size > 8 * 1024 ** 2) { asset.prepareError = 'CSS 개별 2MB·합계 8MB 상한 초과'; continue; }
      plan.cssBytes = (plan.cssBytes || 0) + size;
      asset.text = style.text;
      asset.base = style.base;
      discoverCss(plan, style.text, style.base);
    }
  }
  return missingOrigins(plan, permitted);
}
function localAsset(plan, raw, base = plan.base, assetFile = false) {
  try {
    const { url, hash } = urlReference(raw, base);
    const asset = plan.map.get(url);
    if (asset && !['failed', 'partial'].includes(asset.status)) return (assetFile ? asset.path.slice('assets/'.length) : asset.path) + hash;
  } catch { /* Leave broken references out of the offline archive. */ }
  return null;
}
function localCss(plan, text, base, assetFile) {
  return rewriteCss(text || '', raw => /^(?:#|data:)/i.test(raw) ? raw : localAsset(plan, raw, base, assetFile) || 'data:,');
}
export function offlineHtml(plan) {
  const doc = plan.doc.cloneNode(true);
  const select = selector => archiveNodes(doc, selector);
  const inlineNodes = select('style,[style]');
  for (const [i, entry] of plan.inline.entries()) {
    const el = inlineNodes[i];
    const value = localCss(plan, entry.text, plan.base, false);
    if (entry.attribute) el.setAttribute('style', value); else el.textContent = inlineStyleText(value);
  }
  for (const el of select('[src],[poster],[background],link[rel~="stylesheet"],svg image,svg use')) {
    for (const name of ['src', 'poster', 'background', 'href', 'xlink:href']) {
      const raw = el.getAttribute(name); if (!raw || raw.startsWith('#') || raw.startsWith('data:')) continue;
      const local = localAsset(plan, raw);
      if (local) el.setAttribute(name, local); else el.removeAttribute(name);
    }
  }
  if (plan.includeLinkedMedia) for (const el of select('a[href]')) {
    const href = el.getAttribute('href');
    if (linkedMediaKind(href)) {
      const local = localAsset(plan, href);
      if (local) { el.setAttribute('href', local); el.removeAttribute('target'); }
    }
  }
  for (const el of select('audio:not([src]),video:not([src])')) {
    const note = doc.createElement('p'); note.textContent = '[미디어 보관 제외·실패: archive-report.json에서 이유를 확인하세요.]'; el.after(note);
  }
  for (const el of select('meta[http-equiv],base,script')) el.remove();
  const charset = doc.createElement('meta'); charset.setAttribute('charset', 'utf-8'); doc.head.prepend(charset);
  const policy = doc.createElement('meta'); policy.httpEquiv = 'Content-Security-Policy'; policy.content = "default-src 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; media-src 'self' data:; base-uri 'none'; form-action 'none'; frame-src 'none'"; doc.head.prepend(policy);
  return `<!doctype html>\n${doc.documentElement.outerHTML}`;
}
export async function saveArchive(plan, fileHandle, { signal: userSignal, nativeMhtml = false, onProgress = () => {}, writer = null, memo = '' } = {}) {
  const controller = new AbortController();
  const cancel = () => controller.abort(userSignal.reason);
  const { signal } = controller;
  const verifySource = async () => {
    const source = await chrome.tabs.get(plan.tabId);
    if (Boolean(source.incognito) !== Boolean(chrome.extension.inIncognitoContext) || source.url !== plan.url) {
      throw new Error('분석한 탭의 주소가 바뀌었거나 닫혔습니다. 페이지를 다시 분석하세요.');
    }
  };
  await verifySource();
  userSignal?.throwIfAborted();
  const zip = writer || new ZipWriter(await fileHandle.createWritable(), ARCHIVE_LIMITS.total);
  userSignal?.addEventListener('abort', cancel, { once: true });
  if (userSignal?.aborted) cancel();
  const permitted = originPermission();
  let imageRetries = 0, imageRetryTime = 0;
  const report = { app: 'url-drawer', version: 2, title: plan.title, source: plan.url, capturedAt: new Date().toISOString(), warnings: [...plan.warnings], excluded: [...(plan.excluded || [])], resources: [] };
  try {
    // A retry starts with fresh statuses. Write HTML last so failed files never look playable.
    for (const asset of plan.assets) asset.status = asset.kind === 'css' && asset.text === undefined ? 'failed' : 'pending';
    const ordered = [...plan.assets.filter(asset => asset.kind !== 'css'), ...plan.assets.filter(asset => asset.kind === 'css')];
    let completed = 0;
    const progress = (asset, currentBytes) => onProgress({
      completed, total: ordered.length, current: asset.url, bytes: zip.offset + (writer?.pendingBytes || 0), currentBytes
    });
    const saveOne = async (asset, i) => {
      signal.throwIfAborted();
      const result = { url: asset.url, path: asset.path, kind: asset.kind, status: 'failed', bytes: 0 };
      const image = asset.kind === 'image' || (asset.kind === 'asset' && asset.tryImage);
      let fetcher;
      try {
        const allowed = Boolean(asset.styleCopy) || await permitted(asset.origin);
        if (!allowed && !image) throw new Error('사이트 리소스 접근 권한 없음');
        if (asset.kind === 'css') {
          if (asset.text === undefined) throw new Error(asset.prepareError || 'CSS를 준비하지 못했습니다. 리소스 접근 허용 후 다시 시도하세요.');
          const added = await zip.text(asset.path, localCss(plan, asset.text, asset.base || asset.url, true), { signal }); result.bytes = added.size; if (added.crc32 !== undefined) result.crc32 = added.crc32;
        } else {
          try { if (!allowed) throw new Error('원본 리소스 권한 없음'); fetcher = await timedFetch(asset.url, plan.url, signal);
            if (image && /text\/html|application\/json/i.test(fetcher.response.headers.get('content-type') || '')) throw new Error('이미지 대신 로그인·텍스트 응답'); }
          catch (error) {
            fetcher?.close(); fetcher = null;
            if (signal.aborted || !image) throw error;
            let recovered;
            if (!asset.imageCopy && plan.readPageImage && (allowed || !asset.origin) && imageRetries < 40 && imageRetryTime < 30000) {
              imageRetries++;
              const started = performance.now();
              try { recovered = await plan.readPageImage(asset.url, allowed); } catch { /* The original error explains the failure. */ }
              finally { imageRetryTime += performance.now() - started; }
              signal?.throwIfAborted();
            }
            const data = recovered?.data || asset.imageCopy;
            if (!data || !/^data:image\/[a-z0-9.+-]+;base64,/i.test(data) || data.length > 3 * 1024 ** 2) throw error;
            const response = await fetch(data); fetcher = { response, close() {}, touch() {} };
            result.recovery = recovered?.kind === 'original' ? '페이지 문맥에서 원본 재요청' : '렌더링된 이미지 픽셀 보존 (PNG)';
          }
          if (fetcher.response.status === 206 || fetcher.response.headers.has('content-range')) throw new Error('파일의 일부 범위만 응답했습니다. 완전한 원본 파일이 아닙니다.');
          const type = (fetcher.response.headers.get('content-type') || '').toLowerCase();
          result.contentType = type;
          const imageExtension = imageExtensions.get(type.split(';')[0].trim());
          if (imageExtension && !['video', 'audio', 'track'].includes(asset.kind)) {
            asset.path = asset.path.replace(/\.[^.]+$/, `.${imageExtension}`);
            result.path = asset.path;
          }
          if (type.includes('mpegurl') || type.includes('dash+xml')) throw new Error('HLS·DASH 스트리밍 목록은 영상 파일로 보관하지 않습니다.');
          if (type.includes('text/html') || (['video','audio'].includes(asset.kind) && (type.startsWith('text/') || type.includes('json')))) throw new Error('원본 미디어 대신 HTML·로그인·텍스트 응답이 반환되었습니다.');
          const limit = ['video', 'audio'].includes(asset.kind) ? ARCHIVE_LIMITS.media : ARCHIVE_LIMITS.asset;
          if (Number(fetcher.response.headers.get('content-length')) > limit) throw new Error(`파일 크기 상한 ${Math.round(limit / 1024 ** 2)}MB 초과`);
          if (!fetcher.response.body) throw new Error('파일 응답이 비어 있습니다.');
          const added = await zip.add(asset.path, fetcher.response.body, { limit, signal, onChunk: count => { fetcher.touch(); progress(asset, count); } });
          result.bytes = added.size;
          if (added.crc32 !== undefined) result.crc32 = added.crc32;
          if (added.error || ((image || ['video', 'audio'].includes(asset.kind)) && added.size === 0)) {
            result.status = added.size ? 'partial' : 'failed'; result.reason = added.error || '빈 이미지·미디어 파일 응답';
          } else result.status = 'saved';
        }
        if (asset.kind === 'css') result.status = 'saved';
      } catch (error) { if (signal?.aborted) throw error; if (/ZIP 총|아카이브 총|파일 경로/.test(error.message) || ['ArchiveWriteError','QuotaExceededError','NotAllowedError'].includes(error.name)) throw error; result.reason = error.message; }
      finally { fetcher?.close(); }
      asset.status = result.status;
      report.resources[i] = result;
      completed++;
      progress(asset);
    };
    const parallelism = typeof writer?.pendingBytes === 'number' ? 6 : 1;
    const saveRange = async (start, end) => {
      let next = start;
      const workers = await Promise.allSettled(Array.from({ length: Math.min(parallelism, end - start) }, async () => {
        try {
          while (next < end) { const i = next++; await saveOne(ordered[i], i); }
        } catch (error) { controller.abort(error); throw error; }
      }));
      const failure = workers.find(worker => worker.status === 'rejected');
      if (failure) throw signal.reason ?? failure.reason;
    };
    const binaryEnd = ordered.findIndex(asset => asset.kind === 'css');
    const split = binaryEnd < 0 ? ordered.length : binaryEnd;
    await saveRange(0, split);
    await saveRange(split, ordered.length);
    signal?.throwIfAborted();
    if (nativeMhtml) {
      onProgress({ completed: plan.assets.length, total: plan.assets.length, bytes: zip.offset, current: '브라우저 원본 보조본 생성 중' });
      try {
        await verifySource();
        const blob = await chrome.pageCapture.saveAsMHTML({ tabId: plan.tabId });
        signal?.throwIfAborted();
        await verifySource();
        if (!blob || blob.size > ARCHIVE_LIMITS.mhtml) throw new Error('MHTML 보조본이 비어 있거나 32MB 상한을 초과합니다.');
        const added = await zip.add('page.mhtml', blob.stream(), { signal, limit: ARCHIVE_LIMITS.mhtml });
        report.mhtml = added.error ? { status: 'failed', reason: added.error } : { status: 'saved', bytes: added.size, crc32: added.crc32 };
      } catch (error) { if (signal?.aborted || error.name === 'ArchiveWriteError' || /ZIP 총|아카이브 총/.test(error.message)) throw error; report.mhtml = { status: 'failed', reason: error.message }; }
    }
    report.saved = report.resources.filter(r => r.status === 'saved').length;
    report.failed = report.resources.length - report.saved;
    report.allIdentifiedResourcesSaved = report.failed === 0;
    report.hasLimitations = report.warnings.length > 0 || report.mhtml?.status === 'failed';
    const html = offlineHtml(plan);
    if (bytes(html) > ARCHIVE_LIMITS.html) throw new Error('보관 HTML이 4MB 상한을 넘었습니다.');
    const documentFile = await zip.text('index.html', html, { signal });
    report.document = { path: 'index.html', bytes: documentFile.size, ...(documentFile.crc32 !== undefined ? { crc32: documentFile.crc32 } : {}) };
    if (!writer) await zip.text('NOTE.md', archiveMemoMarkdown({ title: plan.title, url: plan.url, memo, createdAt: Date.now() }), { signal });
    const reportText = JSON.stringify(report, null, 2);
    if (bytes(reportText) > ARCHIVE_LIMITS.report) throw new Error('보관 결과 파일이 4MB 상한을 넘었습니다.');
    await zip.text('archive-report.json', reportText, { signal });
    await zip.text('READ-ME.txt', `URL 서랍 오프라인 보관\n\n${writer ? 'URL 서랍의 아카이브에서 열거나 이 폴더의 index.html을 여세요.' : 'ZIP을 모두 압축 해제하고 index.html을 여세요.'} 직접 파일 영상·음성은 assets 폴더에 있습니다. page.mhtml은 브라우저가 만든 보조본입니다(선택 시).\n\n저장된 리소스 ${report.saved}개, 실패·부분 저장 ${report.failed}개. 모든 웹페이지를 완전히 보관한다고 보장하지 않습니다.\n\n${report.warnings.join('\n')}\n\n세부 결과는 archive-report.json을 확인하세요.\n`);
    signal?.throwIfAborted(); const totalBytes = await zip.finish(); return { ...report, totalBytes };
  } catch (error) { await zip.abort(); throw error; }
  finally { userSignal?.removeEventListener('abort', cancel); }
}
