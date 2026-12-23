// What the asset screen asks the server. No React here.
import type { Tone } from './dashboard-data.ts';

export type AssetFilters = { applicationId: string; kind: string; q: string; state: string };

export const NO_FILTER: AssetFilters = { applicationId: '', kind: '', q: '', state: 'ready' };

export function assetsPath(filters: AssetFilters, cursor = '') {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries({ ...filters, q: filters.q.trim(), cursor })) {
    if (value) query.set(name, value);
  }
  return `/assets?${query}`;
}

export const ASSET_STATE: Record<string, string> = {
  staging: 'Import en cours', ready: 'Prêt', deleting: 'Supprimé, purge en attente', deleted: 'Supprimé',
};

export const ASSET_TONE: Record<string, Tone> = {
  staging: 'primary', ready: 'success', deleting: 'warning', deleted: 'secondary',
};

/** What a browser can show in the page; anything else is only downloaded. */
export const mediaOf = (contentType: string) => {
  const type = contentType.split('/')[0];
  return type === 'image' || type === 'audio' || type === 'video' ? type : null;
};
