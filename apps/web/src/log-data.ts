// What the journal screen asks the server. No React here.

export type LogFilters = { level: string; source: string; jobId: string; attemptId: string; workerId: string };

export const NO_LOG_FILTER: LogFilters = { level: '', source: '', jobId: '', attemptId: '', workerId: '' };

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

/** An identifier half typed would only be refused: it is left out until complete. */
export function logQuery(filters: LogFilters) {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(filters)) {
    const text = value.trim();
    if (text && (!name.endsWith('Id') || UUID.test(text))) query.set(name, text);
  }
  return query;
}

export function logsPath(filters: LogFilters, cursor = '') {
  const query = logQuery(filters);
  if (cursor) query.set('cursor', cursor);
  return `/logs?${query}`;
}

export const LEVEL: Record<string, string> = { info: 'Information', warn: 'Avertissement', error: 'Erreur' };
