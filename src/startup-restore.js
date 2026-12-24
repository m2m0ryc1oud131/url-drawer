// 'start' means open the saved tabs, then clear the session flag only after that succeeds.
// 'clear' drops the flag because restore will not run. 'wait' keeps it until a window exists.
export function startupRestoreDecision({ autoStart, autoRestore, hasWindow, jobStatus, hasRecord }) {
  if (!(autoStart && autoRestore)) return 'clear';
  if (!hasWindow) return 'wait';
  if (!hasRecord || ['running', 'paused', 'review'].includes(jobStatus)) return 'clear';
  return 'start';
}
