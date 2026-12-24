// Coalesce change notices that arrive while a drawer is open.
// A later job notice must not drop an earlier settings or recovery notice.
export function syncWork(topics, view) {
  const due = new Set(topics);
  if (due.has('library') || (due.has('group-order') && view === 'groups')) return 'library';
  if (due.size === 1 && due.has('job')) return 'job';
  return 'refresh';
}
