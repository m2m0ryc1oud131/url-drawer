const URL_IN_TEXT = /https?:\/\/[^\s<>"']+/gi;
// A path can contain whitespace. Discard the rest of the line rather than leak a suffix.
const WINDOWS_PATH = /(?:[A-Za-z]:[\\/]|\\\\|file:\/\/)[^\r\n]*/gi;

export function backgroundErrorCode(error) {
  return error?.name === 'QuotaExceededError' ? 'QUOTA' : 'SAVE_FAILED';
}

export function safeDiagnosticMessage(error) {
  const raw = String(error?.message || '작업에 실패했습니다.');
  return raw.replace(URL_IN_TEXT, '[주소 생략]').replace(WINDOWS_PATH, '[경로 생략]').slice(0, 180);
}
