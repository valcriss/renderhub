import { useState } from 'react';
import { Button, Dialog, FileInput, TextInput } from '@valcriss/backoffice-ds-ui';
import { api, upload } from '../api.ts';
import { ASSET_STATE, ASSET_TONE, assetsPath, mediaOf, NO_FILTER, type AssetFilters } from '../asset-data.ts';
import { formatBytes } from '../dashboard-data.ts';
import { usePolling } from '../usePolling.ts';
import { Choice, ConfirmButton, DataTable, DialogButton, Form, invalid, JobLink, Live, Media, Problem, refusal, Status, time } from '../ui.tsx';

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
    <div className="row">
      {media && <Button onPress={() => void open('inline')}>Aperçu</Button>}
      <Button onPress={() => void open('attachment')}>Télécharger</Button>
      <Problem>{message}</Problem>
      <Dialog title={asset.name} closeLabel="Fermer" size="large" isOpen={url !== ''} onClose={() => setUrl('')}>
        <div className="stack wrap">{url && media && <Media type={media} url={url} name={asset.name} />}</div>
      </Dialog>
    </div>
  );
}

function Import({ applications, csrf, done, close }: { applications: Application[]; csrf: string; done: (name: string) => void; close: () => void }) {
  const [applicationId, setApplicationId] = useState('');
  const [file, setFile] = useState<File>();

  return (
    <Form action="Importer" isDisabled={!applicationId || !file} close={close} submit={async () => {
      if (!file) throw invalid('Choisissez un fichier.');
      await upload(`/assets?applicationId=${applicationId}`, file, csrf);
      done(file.name);
      close();
    }}>
      <Choice label="Application" description="Le fichier lui appartiendra." placeholder="Choisir…" value={applicationId} change={setApplicationId}
        options={applications.filter((item) => item.enabled).map((item) => ({ id: item.id, label: item.name }))} />
      <FileInput label="Fichier" description="64 Mio au plus." onChange={(files) => setFile(files[0])} />
    </Form>
  );
}

export function AssetsScreen({ csrf, onExpired }: Props) {
  const [filters, setFilters] = useState<AssetFilters>(NO_FILTER);
  // The cursors of the pages already passed; the last one is the page shown.
  const [pages, setPages] = useState<string[]>([]);
  const [imported, setImported] = useState('');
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
    <div className="stack">
      <Live at={at} lost={lost} refresh={refresh} />
      <div className="row">
        <DialogButton label="Importer un fichier" variant="primary">
          {(close) => <Import applications={applications} csrf={csrf} close={close}
            done={(name) => { setImported(`« ${name} » importé.`); refresh(); }} />}
        </DialogButton>
        {imported && <span role="status">{imported}</span>}
      </div>
      <div className="fields">
        <Choice label="Application" description="Propriétaire du fichier." blank="Toutes" value={filters.applicationId} change={(value) => filter({ applicationId: value })}
          options={applications.map((item) => ({ id: item.id, label: item.name }))} />
        <Choice label="Type" description="Nature du fichier." blank="Tous" value={filters.kind} change={(value) => filter({ kind: value })}
          options={[{ id: 'image', label: 'Images' }, { id: 'audio', label: 'Audio' }, { id: 'video', label: 'Vidéos' }, { id: 'other', label: 'Autres' }]} />
        <Choice label="État" description="Disponibilité du fichier." value={filters.state} change={(value) => filter({ state: value })}
          options={[{ id: 'ready', label: 'Prêts' }, { id: 'staging', label: 'Imports en cours' }, { id: 'deleted', label: 'Supprimés' }]} />
        <TextInput label="Nom" description="Tout ou partie du nom." value={filters.q} onChange={(value) => filter({ q: value })} />
      </div>
      {data && (
        <>
          <DataTable title="Fichiers" help="Les assets : fichiers importés ou produits. Un fichier utilisé par un job ne peut pas être supprimé." empty="Aucun fichier." headings={['Nom', 'Application', 'Type', 'Taille', 'Créé', 'État', 'Actions']}
            rows={data.items.map((asset) => ({
              id: asset.id,
              cells: [
                <div className="stack-tight wrap">
                  <span>{asset.name}</span>
                  <code className="muted">{asset.id}</code>
                  {asset.originJobId && <span className="muted">produit par <JobLink id={asset.originJobId} /></span>}
                </div>,
                asset.application, asset.contentType, formatBytes(asset.sizeBytes), time(asset.createdAt),
                <Status tone={ASSET_TONE[asset.state]} label={ASSET_STATE[asset.state] ?? asset.state}
                  detail={asset.inUse ? 'Utilisé par un job' : undefined} />,
                asset.state === 'ready' ? (
                  <div className="row">
                    <Open asset={asset} />
                    {!asset.inUse && (
                      <ConfirmButton label="Supprimer" question="Supprimer définitivement ce fichier ?" variant="danger" act={() => remove(asset.id)} />
                    )}
                  </div>
                ) : '',
              ],
            }))} />
          <div className="row">
            {pages.length > 0 && <Button onPress={() => setPages(pages.slice(0, -1))}>Page précédente</Button>}
            {data.nextCursor && <Button onPress={() => setPages([...pages, data.nextCursor!])}>Page suivante</Button>}
          </div>
        </>
      )}
    </div>
  );
}
