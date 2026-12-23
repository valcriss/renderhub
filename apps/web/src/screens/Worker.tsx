import { useState } from 'react';
import { Badge, Button, Checkbox, NumberInput, ProgressBar, TextInput } from '@valcriss/backoffice-ds-ui';
import { api } from '../api.ts';
import { formatBytes, formatPercent, formatUse, WORKER_STATUS, WORKER_TONE } from '../dashboard-data.ts';
import { usePolling } from '../usePolling.ts';
import { Choice, ConfirmButton, DataTable, Live, Problem, Section, Status, time } from '../ui.tsx';
import {
  choices, DAYS, downloadOf, INSTALL_STATE, INSTALL_TONE, keyOf, toConfig, toForm, toResources,
  type CatalogItem, type Deployment, type PolicyForm, type Worker,
} from '../worker-data.ts';

type Props = { worker: Worker; csrf: string; saved: () => void };

/** The token is shown once, here only: it is neither stored nor asked again. */
function Enrollment({ worker, csrf, saved }: Props) {
  const [issued, setIssued] = useState<{ token: string; expiresAt: string } | null>(null);
  if (worker.kind === 'server') return null;
  return (
    <Section title="Association du PC" help="Relie un PC à ce worker. Le jeton est un code à usage unique qui prouve que c’est bien le vôtre.">
      <p>{worker.enrolledAt ? `Associé le ${time(worker.enrolledAt)}.` : 'Aucun PC n’est associé.'}</p>
      <div className="row">
        <ConfirmButton label="Créer un jeton d’association" help="Code à saisir sur le PC pour le relier. Valable peu de temps." question="Créer un jeton ? Le précédent cesse de valoir."
          act={async () => setIssued(await api('POST', `/workers/${worker.id}/enrollment`, { csrf }))} />
        {worker.enrolledAt && (
          <ConfirmButton label="Révoquer" help="Retire à ce PC le droit de se connecter." question="Couper ce PC et abandonner son travail en cours ?" variant="danger"
            act={async () => { await api('DELETE', `/workers/${worker.id}/credential`, { csrf }); setIssued(null); saved(); }} />
        )}
      </div>
      {issued && (
        <div className="stack-tight">
          <p>Sur le PC, lancer la commande puis coller le jeton quand elle le demande :</p>
          <code>renderhub-agent enroll {window.location.origin}</code>
          <p>Jeton, affiché cette seule fois, valable jusqu’à {time(issued.expiresAt)} :</p>
          <code>{issued.token}</code>
          <div className="row"><Button onPress={() => setIssued(null)}>Masquer</Button></div>
        </div>
      )}
    </Section>
  );
}

function CatalogChoice({ worker, csrf, saved, onExpired }: Props & { onExpired: () => void }) {
  const providers = usePolling<{ items: CatalogItem[] }>('/providers', onExpired, 30_000);
  const models = usePolling<{ items: CatalogItem[] }>('/models', onExpired, 30_000);
  const [chosen, setChosen] = useState(() => ({
    providers: worker.config.providers.map((ref) => keyOf(ref.providerId, ref.version)),
    models: worker.config.models.map((ref) => keyOf(ref.modelId, ref.version)),
  }));

  const list = (kind: 'providers' | 'models', title: string, catalog: CatalogItem[]) => {
    const offered = choices(catalog, chosen[kind]);
    return (
      <fieldset>
        <legend className="font-medium">{title}</legend>
        {offered.map(({ key, status }) => (
          <Checkbox key={key} isSelected={chosen[kind].includes(key)}
            label={`${key}${status === 'approved' ? '' : status === 'deprecated' ? ' (obsolète)' : ' (absent du catalogue)'}`}
            onChange={(checked) => setChosen((previous) => ({
              ...previous,
              [kind]: checked ? [...previous[kind], key] : previous[kind].filter((item) => item !== key),
            }))} />
        ))}
        {offered.length === 0 && <p className="muted">Rien de publié au <a href="#/catalog">catalogue</a>.</p>}
      </fieldset>
    );
  };

  return (
    <Section title="Providers et modèles voulus" help="Provider : un moteur qui fait le calcul. Modèle : les fichiers d’intelligence artificielle qu’il utilise.">
      <p className="muted">Le worker télécharge et vérifie ce qui est coché, avant tout job.</p>
      <div className="cards">
        {list('providers', 'Providers', providers.data?.items ?? [])}
        {list('models', 'Modèles', models.data?.items ?? [])}
      </div>
      <div className="row">
        <ConfirmButton label="Enregistrer la configuration" question="Appliquer cette sélection au worker ?" variant="primary"
          act={async () => {
            await api('PUT', `/workers/${worker.id}/config`, { csrf, body: toConfig(chosen.providers, chosen.models) });
            saved();
          }} />
      </div>
    </Section>
  );
}

/** The state of one item, with its download while there is one. */
function Installation({ item }: { item: { name: string; state: keyof typeof INSTALL_STATE; doneBytes?: number; totalBytes?: number } }) {
  const download = downloadOf(item);
  return (
    <div className="stack-tight status">
      <Badge variant={INSTALL_TONE[item.state]} isFullWidth>{download ? 'Téléchargement' : INSTALL_STATE[item.state]}</Badge>
      {download && (
        <div className="progress">
          <ProgressBar label={`Téléchargement de ${item.name}`} value={download.percent} showLabel={false} />
          <span className="muted">{formatBytes(download.doneBytes)} sur {formatBytes(download.totalBytes)}</span>
        </div>
      )}
    </div>
  );
}

function Policy({ worker, csrf, saved }: Props) {
  const [form, setForm] = useState<PolicyForm>(() => toForm(worker.resources, Intl.DateTimeFormat().resolvedOptions().timeZone));
  const set = <K extends keyof PolicyForm>(name: K, value: PolicyForm[K]) => setForm((previous) => ({ ...previous, [name]: value }));
  const setWindow = (index: number, change: Partial<PolicyForm['windows'][number]>) =>
    set('windows', form.windows.map((window, at) => (at === index ? { ...window, ...change } : window)));
  const limit = (
    name: 'minFreeDiskGiB' | 'maxRamPercent' | 'maxVramPercent' | 'maxGpuTemperatureC' | 'renderConcurrency' | 'assetCacheMiB', label: string, description: string,
  ) => (
    <NumberInput label={label} description={description} min={0} value={form[name] === '' ? null : Number(form[name])}
      onChange={(value) => set(name, value === null ? '' : String(value))} />
  );

  return (
    <Section title="Politique de ressources" help="Fixe quand ce PC accepte des jobs et jusqu’où il peut être sollicité.">
      <Checkbox label="En pause : aucun nouveau job (le job en cours continue)" description="À cocher pour garder le PC pour vous." isSelected={form.paused} onChange={(checked) => set('paused', checked)} />
      <fieldset>
        <legend>Plages de travail (aucune : toujours ouvert)</legend>
        {form.windows.map((window, index) => (
          <div key={index} className="row-end">
            {DAYS.map((day, number) => (
              <Checkbox key={day} label={day} isSelected={window.days.includes(number + 1)}
                onChange={(checked) => setWindow(index, {
                  days: checked ? [...window.days, number + 1].sort() : window.days.filter((item) => item !== number + 1),
                })} />
            ))}
            <TextInput label="de" type="time" value={window.start} onChange={(start) => setWindow(index, { start })} />
            <TextInput label="à" type="time" value={window.end} onChange={(end) => setWindow(index, { end })} />
            <Button onPress={() => set('windows', form.windows.filter((_, at) => at !== index))}>Retirer</Button>
          </div>
        ))}
        <div className="row">
          <Button onPress={() => set('windows', [...form.windows, { days: [1, 2, 3, 4, 5], start: '20:00', end: '07:00' }])}>Ajouter une plage</Button>
        </div>
      </fieldset>
      <TextInput label="Fuseau horaire" description="Celui des heures des plages, par exemple Europe/Paris." value={form.timezone} onChange={(value) => set('timezone', value)} />
      <Choice label="À la fin d’une plage" description="Que faire d’un job encore en cours à l’heure de fin." value={form.endPolicy} change={(value) => set('endPolicy', value as PolicyForm['endPolicy'])}
        options={[{ id: 'finish', label: 'terminer le job en cours' }, { id: 'cancel', label: 'arrêter le job en cours' }]} />
      <div className="fields">
        {limit('minFreeDiskGiB', 'Disque libre minimal (Gio)', 'En dessous, le PC ne prend plus de job.')}
        {limit('maxRamPercent', 'RAM maximale (%)', 'Mémoire du PC. Au-dessus, pas de nouveau job.')}
        {limit('maxVramPercent', 'VRAM maximale (%)', 'Mémoire de la carte graphique. Au-dessus, pas de nouveau job.')}
        {limit('maxGpuTemperatureC', 'Température GPU maximale (°C)', 'Carte graphique. Au-dessus, pas de nouveau job.')}
        {limit('renderConcurrency', 'Images rendues en parallèle', 'Pour les vidéos composées (Remotion). Vide : automatique.')}
        {limit('assetCacheMiB', 'Cache des fichiers reçus (Mio)', 'Place gardée pour ne pas les retélécharger. Vide : 5120.')}
      </div>
      <div className="row">
        <ConfirmButton label="Enregistrer la politique" question="Appliquer cette politique au worker ?" variant="primary"
          act={async () => {
            await api('PUT', `/workers/${worker.id}/resources`, { csrf, body: toResources(form) });
            saved();
          }} />
      </div>
    </Section>
  );
}

export function WorkerScreen({ workerId, csrf, onExpired }: { workerId: string; csrf: string; onExpired: () => void }) {
  const { data, at, lost, refresh } = usePolling<{ items: Worker[] }>('/workers', onExpired);
  const worker = data?.items.find((item) => item.id === workerId);
  const deployment = usePolling<Deployment>(`/workers/${encodeURIComponent(workerId)}/deployment`, onExpired);
  const saved = () => {
    refresh();
    deployment.refresh();
  };
  const metrics = worker && worker.status !== 'offline' ? worker.metrics : null;
  const items = deployment.data ? [
    ...deployment.data.providers.map((item) => ({ ...item, kind: 'Provider', name: keyOf(item.providerId, item.version), compatibility: null })),
    ...deployment.data.models.map((item) => ({ ...item, kind: 'Modèle', name: keyOf(item.modelId, item.version) })),
  ] : [];
  const unexpected = deployment.data ? [
    ...deployment.data.unexpected.providers.map((item) => keyOf(item.providerId ?? '?', item.version)),
    ...deployment.data.unexpected.models.map((item) => keyOf(item.modelId ?? '?', item.version)),
  ] : [];

  return (
    <div className="stack">
      <p><a href="#/workers">← Workers</a></p>
      <Live at={at} lost={lost} refresh={saved} />
      <Problem>{data && !worker ? 'Ce worker n’existe pas.' : ''}</Problem>
      {worker && (
        <>
          <Section title={worker.label}>
            <div className="row"><Badge variant={WORKER_TONE[worker.status]}>{WORKER_STATUS[worker.status]}</Badge></div>
            <dl className="details">
              <dt>Version, système</dt><dd>{worker.version ?? '—'}, {worker.os ?? '—'}</dd>
              <dt>Configuration</dt>
              <dd className="row">
                <Badge variant={worker.appliedRevision === worker.desiredRevision ? 'success' : 'warning'}>
                  {worker.appliedRevision === worker.desiredRevision ? 'À jour' : 'En attente'}
                </Badge>
                <span className="muted">révision voulue {worker.desiredRevision}, appliquée {worker.appliedRevision}</span>
              </dd>
              <dt>Disponibilité</dt>
              <dd className="row">
                {worker.availability ? (
                  <>
                    <Badge variant={worker.availability.available ? 'success' : 'warning'}>
                      {worker.availability.available ? 'Disponible' : 'Indisponible'}
                    </Badge>
                    {!worker.availability.available && <span className="muted">{worker.availability.reason ?? '?'}</span>}
                  </>
                ) : '—'}
              </dd>
              <dt>GPU, VRAM, RAM</dt>
              <dd>{formatPercent(metrics?.gpuPercent)} ; {formatUse(metrics?.vramUsedBytes, metrics?.vramTotalBytes)} ; {formatUse(metrics?.ramUsedBytes, metrics?.ramTotalBytes)}</dd>
              <dt>Disque libre, température</dt>
              <dd>{formatBytes(metrics?.diskFreeBytes)} ; {typeof metrics?.gpuTemperatureC === 'number' ? `${metrics.gpuTemperatureC} °C` : '—'}</dd>
              <dt>Dernier contact</dt><dd>{worker.lastSeenAt ? time(worker.lastSeenAt) : 'Jamais'}</dd>
            </dl>
          </Section>
          <Enrollment worker={worker} csrf={csrf} saved={saved} />
          <DataTable title="Installation" help="Ce que le PC télécharge et vérifie. Compatibilité : le PC a-t-il les ressources demandées par le modèle ?" empty="Rien n’est demandé à ce worker."
            headings={['Élément', 'Type', 'État', 'Compatibilité', 'Erreur']}
            rows={items.map((item) => ({
              id: `${item.kind}-${item.name}`,
              cells: [
                `${item.name}${item.catalogStatus === 'deprecated' ? ' (obsolète)' : ''}`, item.kind, <Installation item={item} />,
                item.compatibility === null ? ''
                  : item.compatibility.status === 'compatible' ? <Status tone="success" label="Compatible" />
                    : item.compatibility.status === 'incompatible'
                      ? <Status tone="danger" label="Insuffisant" detail={item.compatibility.reasons.join(', ')} />
                      : <Status tone="secondary" label="Inconnue" />,
                item.error ?? '',
              ],
            }))} />
          {unexpected.length > 0 && <p>Présent sur le worker sans être demandé (jamais retiré automatiquement) : {unexpected.join(', ')}</p>}
          {deployment.data && (
            <DataTable title="Opérations de ces providers" help="Ce que les applications peuvent demander à ce PC. Une opération est prête quand ses modèles sont installés." empty="Aucune opération publiée." headings={['Opération', 'État', 'Modèles non demandés']}
              rows={deployment.data.operations.map((item) => ({
                id: item.operation,
                cells: [item.operation, <Status tone={item.ready ? 'success' : 'warning'} label={item.ready ? 'Prête' : 'Non prête'} />, item.missingModels.join(', ')],
              }))} />
          )}
          {/* A form is rebuilt when what it edits changes on the server, not at each read. */}
          <CatalogChoice key={`config ${JSON.stringify(worker.config)}`} worker={worker} csrf={csrf} onExpired={onExpired} saved={saved} />
          <Policy key={`resources ${JSON.stringify(worker.resources)}`} worker={worker} csrf={csrf} saved={saved} />
        </>
      )}
    </div>
  );
}
