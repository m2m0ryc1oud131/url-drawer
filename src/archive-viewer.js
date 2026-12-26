import { archiveDirectory, libraryConfig, libraryPermission } from './archive-library.js';
import { archiveFile } from './directory-writer.js';
import { ARCHIVE_LIMITS } from './archive.js';
import { rewriteCssAsync } from './archive-css.js';
import { archiveNodes, inlineStyleText } from './archive-dom.js';
import { installTheme } from './theme.js';
import { installI18n } from './i18n.js';

installTheme();
installI18n();

const objectUrls = new Set(), status = document.querySelector('#viewer-status');
const release = () => { for (const url of objectUrls) URL.revokeObjectURL(url); objectUrls.clear(); };
const objectUrl = blob => { const url = URL.createObjectURL(blob); objectUrls.add(url); return url; };
const fontTypes = { woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf' };
export async function loadLocalArchive(id) {
  const { entry, directory } = await archiveDirectory(id);
  const reportFile = await (await archiveFile(directory, 'archive-report.json')).getFile(); if (reportFile.size > ARCHIVE_LIMITS.report) throw new Error('보고서 크기 제한 초과');
  const report = JSON.parse(await reportFile.text());
  if (report.app !== 'url-drawer' || !Array.isArray(report.resources) || report.resources.length > 2000) throw new Error('아카이브 리소스 목록이 올바르지 않습니다.');
  const available = new Map();
  for (const resource of report.resources) {
    if (resource?.status !== 'saved') continue;
    if (typeof resource.path !== 'string' || !/^assets\/\d{4}\.[a-z0-9]{1,8}$/.test(resource.path) || !Number.isSafeInteger(resource.bytes) || resource.bytes < 0 || available.has(resource.path)) {
      throw new Error('보관 파일 목록에 잘못되거나 중복된 경로가 있습니다.');
    }
    available.set(resource.path, resource);
  }
  const assets = available.size ? await directory.getDirectoryHandle('assets').catch(() => null) : null;
  const urls = new Map(), resolving = new Set(), missingFiles = [];
  let cssBytes = 0;
  const resolvePath = (raw, base = 'index.html') => {
    if (!raw || /^(?:data:|#)/i.test(raw)) return raw;
    let url;
    try { url = new URL(raw, `https://archive.invalid/${base}`); } catch { return 'data:,'; }
    if (url.origin !== 'https://archive.invalid') return 'data:,';
    return `${url.pathname.slice(1)}${url.hash}`;
  };
  const resourceUrl = async path => {
    const hash = path.indexOf('#'), name = hash < 0 ? path : path.slice(0, hash), fragment = hash < 0 ? '' : path.slice(hash);
    if (urls.has(name)) return urls.get(name) + fragment;
    if (!available.has(name) || resolving.has(name)) return 'data:,';
    resolving.add(name);
    try {
      if (!assets) throw new Error('리소스 폴더를 찾지 못했습니다.');
      const file = await (await assets.getFileHandle(name.slice('assets/'.length))).getFile(), resource = available.get(name);
      if (file.size !== resource.bytes) throw new Error('파일 크기 불일치');
      let url;
      if (resource.kind === 'css') {
        cssBytes += file.size; if (file.size > 2 * 1024 ** 2 || cssBytes > 8 * 1024 ** 2) throw new Error('CSS 크기 제한 초과');
        url = objectUrl(new Blob([await rewriteCss(await file.text(), name)], { type: 'text/css' }));
      } else {
        const contentType = typeof resource.contentType === 'string' ? resource.contentType.split(';')[0] : '';
        const type = [contentType, file.type].find(value => /^(?:(?:image|audio|video|font)\/[a-z0-9.+-]+|text\/vtt|application\/ogg)$/i.test(value)) ||
          fontTypes[name.split('.').at(-1)] || 'application/octet-stream';
        url = objectUrl(type && file.type !== type ? new Blob([file], { type }) : file);
      }
      urls.set(name, url); return url + fragment;
    } catch (error) {
      urls.set(name, 'data:,');
      missingFiles.push({ path: name, reason: error.name === 'NotFoundError' ? '폴더에서 파일을 찾지 못했습니다.' : error.message });
      return 'data:,';
    }
    finally { resolving.delete(name); }
  };
  const rewriteCss = (text, base) => rewriteCssAsync(text, raw => {
    const resolved = resolvePath(raw, base);
    return /^(?:data:|#)/i.test(resolved) ? resolved : resourceUrl(resolved);
  });
  const file = await (await archiveFile(directory, 'index.html')).getFile(); if (file.size > ARCHIVE_LIMITS.html) throw new Error('HTML 크기 제한 초과');
  const doc = new DOMParser().parseFromString(await file.text(), 'text/html');
  // File handles are lazy. Open independent binaries in parallel before resolving CSS imports.
  const binaryPaths = [...available.values()].filter(resource => resource.kind !== 'css').map(resource => resource.path);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(8, binaryPaths.length) }, async () => {
    while (next < binaryPaths.length) await resourceUrl(binaryPaths[next++]);
  }));
  const select = selector => archiveNodes(doc, selector);
  select('script,iframe,frame,frameset,object,embed,base,meta[http-equiv],link:not([rel~=stylesheet]),svg animate,svg set,svg animateMotion,svg animateTransform').forEach(element => element.remove());
  for (const element of select('*')) for (const attr of [...element.attributes]) if (/^on/i.test(attr.name) || ['srcdoc','srcset','action','formaction','ping'].includes(attr.name.toLowerCase())) element.removeAttribute(attr.name);
  for (const element of select('[src],[poster],[background],link[rel~=stylesheet],svg image,svg use')) for (const name of ['src','poster','background','href','xlink:href']) {
    const raw = element.getAttribute(name); if (!raw) continue; const resolved = resolvePath(raw);
    element.setAttribute(name, /^(?:data:|#)/i.test(resolved) ? resolved : await resourceUrl(resolved));
  }
  for (const element of select('style,[style]')) if (element.tagName === 'STYLE') element.textContent = inlineStyleText(await rewriteCss(element.textContent, 'index.html')); else element.setAttribute('style', await rewriteCss(element.getAttribute('style'), 'index.html'));
  for (const anchor of select('a,area')) {
    const raw = anchor.getAttribute('href') || anchor.getAttribute('xlink:href');
    anchor.removeAttribute('xlink:href');
    if (!raw) continue;
    if (raw.startsWith('#')) continue;
    const path = resolvePath(raw);
    const resource = available.get(path.split('#')[0]);
    if (resource && ['audio', 'video'].includes(resource.kind)) { anchor.setAttribute('href', await resourceUrl(path)); anchor.removeAttribute('target'); }
    else { anchor.removeAttribute('href'); anchor.setAttribute('title', '외부 링크는 상단의 원본 페이지에서 열 수 있습니다.'); }
  }
  const policy = doc.createElement('meta'); policy.httpEquiv = 'Content-Security-Policy'; policy.content = "default-src 'none'; img-src blob: data:; style-src blob: 'unsafe-inline'; font-src blob: data:; media-src blob: data:; frame-src 'none'; connect-src 'none'; form-action 'none'; base-uri 'none'"; doc.head.prepend(policy);
  return { entry, report, html: `<!doctype html>\n${doc.documentElement.outerHTML}`, missingFiles };
}
async function open() {
  release();
  const details = document.querySelector('#viewer-details'), issues = details.querySelector('ul');
  details.hidden = true;
  issues.replaceChildren();
  try {
    const result = await loadLocalArchive(new URLSearchParams(location.search).get('id'));
    const titleEl = document.querySelector('#viewer-title');
    titleEl.dataset.noI18n = '';
    titleEl.textContent = result.entry.title;
    const sourceLink = document.querySelector('#viewer-source');
    const sourceUrl = new URL(result.entry.url);
    if (['http:', 'https:'].includes(sourceUrl.protocol)) { sourceLink.href = sourceUrl.href; sourceLink.hidden = false; }
    else { sourceLink.removeAttribute('href'); sourceLink.hidden = true; }
    document.querySelector('#archive-frame').srcdoc = result.html;
    const excluded = Array.isArray(result.report.excluded) ? result.report.excluded : [];
    const warnings = Array.isArray(result.report.warnings) ? result.report.warnings.filter(warning => typeof warning === 'string' && /삽입|제외/.test(warning)) : [];
    status.textContent = `로컬 보관본 · 저장 ${result.report.saved}개 · 저장 실패 ${result.report.failed}개${excluded.length ? ` · 제외 ${excluded.length}개` : ''}${result.missingFiles.length ? ` · 로컬 파일 누락 ${result.missingFiles.length}개` : ''}`;
    for (const file of result.report.resources) {
      if (file?.status !== 'saved' && typeof file?.reason === 'string') addIssue(`${file.path || file.kind} · ${file.reason}`);
    }
    for (const item of excluded) if (typeof item?.reason === 'string') addIssue(item.reason);
    for (const file of result.missingFiles) addIssue(`${file.path} · ${file.reason}`);
    for (const warning of warnings) addIssue(warning);
    details.hidden = !issues.childElementCount;
    document.querySelector('#viewer-permission').hidden = true;
  } catch (error) { release(); status.textContent = error.message; document.querySelector('#viewer-permission').hidden = false; }

  function addIssue(text) {
    const item = document.createElement('li');
    item.textContent = text;
    issues.append(item);
  }
}
document.querySelector('#viewer-permission').onclick = async () => { try { await libraryPermission(await libraryConfig(), true); await open(); } catch (error) { status.textContent = error.message; } };
window.addEventListener('pagehide', release); open();
