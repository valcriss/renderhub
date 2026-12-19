import { useState, type ChangeEvent } from 'react';
import { api, upload } from '../api.ts';
import { ASSET_STATE, assetsPath, mediaOf, NO_FILTER, type AssetFilters } from '../asset-data.ts';
import { formatBytes } from '../dashboard-data.ts';
import { usePolling } from '../usePolling.ts';
import { button, cell, ConfirmButton, field, JobLink, Live, Media, refusal, Table, time } from '../ui.tsx';

type Asset = {
  id: string; name: string; contentType: string; sizeBytes: number; state: string; createdAt: string;
  originJobId: string | null; applicationId: string; application: string; inUse: boolean;
};
type Application = { id: string; name: string; enabled: boolean };
type Props = { csrf: string; onExpired: () => void };

/** Preview and download of one ready file. A link is asked at each click: it expires. */
function Open({ asset }: { asset: Asset }) {
  const [url, setUrl] = useState('');
  const [message, setMessage] = useState('');
  const media = mediaOf(asset.contentType);

  async function open(disposition: 'inline' | 'attachment') {
    setMessage('');
    try {
      const link = await api<{ url: string }>('GET', `/assets/${asset.id}/download?disposition=${disposition}`);
      if (disposition === 'inline') setUrl(link.url);
      else window.location.assign(link.url);
    } catch (failed) {
      setMessage(refusal(failed));
    }
  }

  return (
    <>
      {media && (url
        ? <button type="button" className={button} onClick={() => setUrl('')}>Fermer l’aperçu</button>
        : <button type="button" className={button} onClick={() => open('inline')}>Aperçu</button>)}
      <button type="button" className={button} onClick={() => open('attachment')}>Télécharger</button>
      {message && <span role="alert" className="text-red-700">{message}</span>}
      {url && media && <div className="w-full"><Media type={media} url={url} name={asset.name} /></div>}
    </>
  );
}

function Import({ applications, csrf, done }: { applications: Application[]; csrf: string; done: () => void }) {
  const [applicationId, setApplicationId] = useState('');
  const [message, setMessage] = useState('');

  async function send(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setMessage('Envoi…');
    try {
      await upload(`/assets?applicationId=${applicationId}`, file, csrf);
      setMessage(`« ${file.name} » importé.`);
      done();
    } catch (failed) {
      setMessage(refusal(failed));
    }
  }

  return (
    <section className="space-y-2 rounded border border-slate-200 bg-white p-4 text-sm">
      <h2 className="text-base font-semibold">Importer un fichier (64 Mio au plus)</h2>
      <label>Application{' '}
        <select value={applicationId} onChange={(event) => setApplicationId(event.target.value)} className={field}>
          <option value="">Choisir…</option>
          {applications.filter((item) => item.enabled).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </label>
      <label className="block">Fichier <input type="file" disabled={!applicationId} onChange={send} /></label>
      {message && <p role="status">{message}</p>}
    </section>
  );
}

export function AssetsScreen({ csrf, onExpired }: Props) {
  const [filters, setFilters] = useState<AssetFilters>(NO_FILTER);
  // The cursors of the pages already passed; the last one is the page shown.
  const [pages, setPages] = useState<string[]>([]);
  const { data, at, lost, refresh } = usePolling<{ items: Asset[]; nextCursor: string | null }>(
    assetsPath(filters, pages.at(-1)), onExpired, 15_000,
  );
  const applications = usePolling<{ items: Application[] }>('/applications', onExpired, 60_000).data?.items ?? [];

  const filter = (changes: Partial<AssetFilters>) => {
    setFilters((previous) => ({ ...previous, ...changes }));
    setPages([]);
  };
  const remove = async (id: string) => {
    await api('DELETE', `/assets/${id}`, { csrf });
    refresh();
  };

  return (
    <div className="space-y-4">
      <Live at={at} lost={lost} refresh={refresh} />
      <div className="flex flex-wrap gap-3 text-sm">
        <label>Application{' '}
          <select value={filters.applicationId} onChange={(event) => filter({ applicationId: event.target.value })} className={field}>
            <option value="">Toutes</option>
            {applications.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
        <label>Type{' '}
          <select value={filters.kind} onChange={(event) => filter({ kind: event.target.value })} className={field}>
            <option value="">Tous</option>
            <option value="image">Images</option>
            <option value="audio">Audio</option>
            <option value="video">Vidéos</option>
            <option value="other">Autres</option>
          </select>
        </label>
        <label>État{' '}
          <select value={filters.state} onChange={(event) => filter({ state: event.target.value })} className={field}>
            <option value="ready">Prêts</option>
            <option value="staging">Imports en cours</option>
            <option value="deleted">Supprimés</option>
          </select>
        </label>
        <label>Nom <input value={filters.q} maxLength={255} onChange={(event) => filter({ q: event.target.value })} className={field} /></label>
      </div>
      {data && (
        <>
          <Table title="Fichiers" empty="Aucun fichier." headings={['Nom', 'Application', 'Type', 'Taille', 'Créé', 'État', 'Actions']}
            rows={data.items.map((asset) => (
              <tr key={asset.id}>
                <th scope="row" className={`${cell} max-w-xs whitespace-normal break-all`}>
                  {asset.name}
                  <code className="block text-xs font-normal text-slate-600">{asset.id}</code>
                  {asset.originJobId && <span className="block text-xs font-normal">produit par <JobLink id={asset.originJobId} /></span>}
                </th>
                <td className={cell}>{asset.application}</td>
                <td className={cell}>{asset.contentType}</td>
                <td className={cell}>{formatBytes(asset.sizeBytes)}</td>
                <td className={cell}>{time(asset.createdAt)}</td>
                <td className={cell}>{ASSET_STATE[asset.state] ?? asset.state}{asset.inUse ? ', utilisé par un job' : ''}</td>
                <td className={cell}>
                  {asset.state === 'ready' && (
                    <div className="flex flex-wrap items-center gap-2">
                      <Open asset={asset} />
                      {!asset.inUse && (
                        <ConfirmButton label="Supprimer" question="Supprimer définitivement ce fichier ?" act={() => remove(asset.id)} />
                      )}
                    </div>
                  )}
                </td>
              </tr>
            ))} />
          <div className="flex gap-2">
            {pages.length > 0 && <button type="button" className={button} onClick={() => setPages(pages.slice(0, -1))}>Page précédente</button>}
            {data.nextCursor && <button type="button" className={button} onClick={() => setPages([...pages, data.nextCursor!])}>Page suivante</button>}
          </div>
        </>
      )}
      <Import applications={applications} csrf={csrf} done={refresh} />
    </div>
  );
}
