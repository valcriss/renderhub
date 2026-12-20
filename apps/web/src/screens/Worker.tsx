import { useState } from 'react';
import { api } from '../api.ts';
import { formatBytes, formatPercent, formatUse, WORKER_STATUS } from '../dashboard-data.ts';
import { usePolling } from '../usePolling.ts';
import { button, cell, ConfirmButton, field, Live, Table, time } from '../ui.tsx';
import {
  choices, DAYS, INSTALL_STATE, keyOf, toConfig, toForm, toResources,
  type CatalogItem, type Deployment, type PolicyForm, type Worker,
} from '../worker-data.ts';

type Props = { worker: Worker; csrf: string; saved: () => void };
const card = 'rounded border border-slate-200 bg-white p-4';

/** The token is shown once, here only: it is neither stored nor asked again. */
function Enrollment({ worker, csrf, saved }: Props) {
  const [issued, setIssued] = useState<{ token: string; expiresAt: string } | null>(null);
  if (worker.kind === 'server') return null;
  return (
    <section className={card}>
      <h2 className="font-semibold">Association du PC</h2>
      <p className="text-sm">{worker.enrolledAt ? `Associé le ${time(worker.enrolledAt)}.` : 'Aucun PC n’est associé.'}</p>
      <div className="mt-2 flex flex-wrap gap-3">
        <ConfirmButton label="Créer un jeton d’association" question="Créer un jeton ? Le précédent cesse de valoir."
          act={async () => setIssued(await api('POST', `/workers/${worker.id}/enrollment`, { csrf }))} />
        {worker.enrolledAt && (
          <ConfirmButton label="Révoquer" question="Couper ce PC et abandonner son travail en cours ?"
            act={async () => { await api('DELETE', `/workers/${worker.id}/credential`, { csrf }); setIssued(null); saved(); }} />
        )}
      </div>
      {issued && (
        <div className="mt-3 text-sm">
          <p>Sur le PC, lancer la commande puis coller le jeton quand elle le demande :</p>
          <code className="block rounded bg-slate-100 p-2 break-all">renderhub-agent enroll {window.location.origin}</code>
          <p className="mt-2">Jeton, affiché cette seule fois, valable jusqu’à {time(issued.expiresAt)} :</p>
          <code className="block rounded bg-amber-100 p-2 break-all">{issued.token}</code>
          <button type="button" className={`${button} mt-2`} onClick={() => setIssued(null)}>Masquer</button>
        </div>
      )}
    </section>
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
          <label key={key} className="block">
            <input type="checkbox" checked={chosen[kind].includes(key)} className="mr-2"
              onChange={(event) => setChosen((previous) => ({
                ...previous,
                [kind]: event.target.checked ? [...previous[kind], key] : previous[kind].filter((item) => item !== key),
              }))} />
            {key}{status === 'approved' ? '' : status === 'deprecated' ? ' (obsolète)' : ' (absent du catalogue)'}
          </label>
        ))}
        {offered.length === 0 && <p className="text-slate-600">Rien de publié au <a href="#/catalog" className="underline">catalogue</a>.</p>}
      </fieldset>
    );
  };

  return (
    <section className={card}>
      <h2 className="font-semibold">Providers et modèles voulus</h2>
      <p className="mb-2 text-sm text-slate-600">Le worker télécharge et vérifie ce qui est coché, avant tout job.</p>
      <div className="grid gap-3 text-sm sm:grid-cols-2">
        {list('providers', 'Providers', providers.data?.items ?? [])}
        {list('models', 'Modèles', models.data?.items ?? [])}
      </div>
      <div className="mt-3">
        <ConfirmButton label="Enregistrer la configuration" question="Appliquer cette sélection au worker ?"
          act={async () => {
            await api('PUT', `/workers/${worker.id}/config`, { csrf, body: toConfig(chosen.providers, chosen.models) });
            saved();
          }} />
      </div>
    </section>
  );
}

function Policy({ worker, csrf, saved }: Props) {
  const [form, setForm] = useState<PolicyForm>(() => toForm(worker.resources, Intl.DateTimeFormat().resolvedOptions().timeZone));
  const set = <K extends keyof PolicyForm>(name: K, value: PolicyForm[K]) => setForm((previous) => ({ ...previous, [name]: value }));
  const setWindow = (index: number, change: Partial<PolicyForm['windows'][number]>) =>
    set('windows', form.windows.map((window, at) => (at === index ? { ...window, ...change } : window)));
  const limit = (
    name: 'minFreeDiskGiB' | 'maxRamPercent' | 'maxVramPercent' | 'maxGpuTemperatureC' | 'renderConcurrency' | 'assetCacheMiB', label: string,
  ) => (
    <label className="block">{label}{' '}
      <input type="number" min="0" value={form[name]} onChange={(event) => set(name, event.target.value)} className={`${field} w-24`} />
    </label>
  );

  return (
    <section className={`${card} space-y-3 text-sm`}>
      <h2 className="text-base font-semibold">Politique de ressources</h2>
      <label className="block">
        <input type="checkbox" checked={form.paused} onChange={(event) => set('paused', event.target.checked)} className="mr-2" />
        En pause : aucun nouveau job (le job en cours continue)
      </label>
      <fieldset className="space-y-2">
        <legend className="font-medium">Plages de travail (aucune : toujours ouvert)</legend>
        {form.windows.map((window, index) => (
          <div key={index} className="flex flex-wrap items-center gap-2">
            {DAYS.map((day, number) => (
              <label key={day}>
                <input type="checkbox" checked={window.days.includes(number + 1)} className="mr-1"
                  onChange={(event) => setWindow(index, {
                    days: event.target.checked ? [...window.days, number + 1].sort() : window.days.filter((item) => item !== number + 1),
                  })} />{day}
              </label>
            ))}
            <label>de <input type="time" value={window.start} onChange={(event) => setWindow(index, { start: event.target.value })} className={field} /></label>
            <label>à <input type="time" value={window.end} onChange={(event) => setWindow(index, { end: event.target.value })} className={field} /></label>
            <button type="button" className={button} onClick={() => set('windows', form.windows.filter((_, at) => at !== index))}>Retirer</button>
          </div>
        ))}
        <button type="button" className={button}
          onClick={() => set('windows', [...form.windows, { days: [1, 2, 3, 4, 5], start: '20:00', end: '07:00' }])}>Ajouter une plage</button>
      </fieldset>
      <label className="block">Fuseau horaire{' '}
        <input value={form.timezone} onChange={(event) => set('timezone', event.target.value)} className={field} />
      </label>
      <label className="block">À la fin d’une plage{' '}
        <select value={form.endPolicy} onChange={(event) => set('endPolicy', event.target.value as PolicyForm['endPolicy'])} className={field}>
          <option value="finish">terminer le job en cours</option>
          <option value="cancel">arrêter le job en cours</option>
        </select>
      </label>
      <div className="flex flex-wrap gap-4">
        {limit('minFreeDiskGiB', 'Disque libre minimal (Gio)')}
        {limit('maxRamPercent', 'RAM maximale (%)')}
        {limit('maxVramPercent', 'VRAM maximale (%)')}
        {limit('maxGpuTemperatureC', 'Température GPU maximale (°C)')}
        {limit('renderConcurrency', 'Images rendues en parallèle (vide : automatique)')}
        {limit('assetCacheMiB', 'Cache des fichiers reçus, en Mio (vide : 5120)')}
      </div>
      <ConfirmButton label="Enregistrer la politique" question="Appliquer cette politique au worker ?"
        act={async () => {
          await api('PUT', `/workers/${worker.id}/resources`, { csrf, body: toResources(form) });
          saved();
        }} />
    </section>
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
    <div className="space-y-4">
      <p className="text-sm"><a href="#/workers" className="text-sky-800 underline">← Workers</a></p>
      <Live at={at} lost={lost} refresh={saved} />
      {data && !worker && <p role="alert">Ce worker n’existe pas.</p>}
      {worker && (
        <>
          <section className={card}>
            <h2 className="text-xl font-semibold">{worker.label} — {WORKER_STATUS[worker.status]}</h2>
            <dl className="mt-2 grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[max-content_1fr]">
              <dt className="text-slate-600">Version, système</dt><dd>{worker.version ?? '—'}, {worker.os ?? '—'}</dd>
              <dt className="text-slate-600">Configuration</dt>
              <dd>désirée {worker.desiredRevision}, appliquée {worker.appliedRevision}</dd>
              <dt className="text-slate-600">Disponibilité</dt>
              <dd>{worker.availability ? (worker.availability.available ? 'Disponible' : `Indisponible : ${worker.availability.reason ?? '?'}`) : '—'}</dd>
              <dt className="text-slate-600">GPU, VRAM, RAM</dt>
              <dd>{formatPercent(metrics?.gpuPercent)} ; {formatUse(metrics?.vramUsedBytes, metrics?.vramTotalBytes)} ; {formatUse(metrics?.ramUsedBytes, metrics?.ramTotalBytes)}</dd>
              <dt className="text-slate-600">Disque libre, température</dt>
              <dd>{formatBytes(metrics?.diskFreeBytes)} ; {typeof metrics?.gpuTemperatureC === 'number' ? `${metrics.gpuTemperatureC} °C` : '—'}</dd>
              <dt className="text-slate-600">Dernier contact</dt><dd>{worker.lastSeenAt ? time(worker.lastSeenAt) : 'Jamais'}</dd>
            </dl>
          </section>
          <Enrollment worker={worker} csrf={csrf} saved={saved} />
          <Table title="Installation" empty="Rien n’est demandé à ce worker."
            headings={['Type', 'Élément', 'État', 'Compatibilité', 'Erreur']}
            rows={items.map((item) => (
              <tr key={`${item.kind}-${item.name}`}>
                <td className={cell}>{item.kind}</td>
                <th scope="row" className={cell}>{item.name}{item.catalogStatus === 'deprecated' ? ' (obsolète)' : ''}</th>
                <td className={cell}>{INSTALL_STATE[item.state]}</td>
                <td className={cell}>
                  {item.compatibility === null ? ''
                    : item.compatibility.status === 'compatible' ? 'Compatible'
                      : item.compatibility.status === 'incompatible' ? `Insuffisant : ${item.compatibility.reasons.join(', ')}` : 'Inconnue'}
                </td>
                <td className={cell}>{item.error ?? ''}</td>
              </tr>
            ))} />
          {unexpected.length > 0 && (
            <p className="text-sm">Présent sur le worker sans être demandé (jamais retiré automatiquement) : {unexpected.join(', ')}</p>
          )}
          {deployment.data && (
            <Table title="Opérations de ces providers" empty="Aucune opération publiée." headings={['Opération', 'Prête', 'Modèles non demandés']}
              rows={deployment.data.operations.map((item) => (
                <tr key={item.operation}>
                  <th scope="row" className={cell}>{item.operation}</th>
                  <td className={cell}>{item.ready ? 'Oui' : 'Non'}</td>
                  <td className={cell}>{item.missingModels.join(', ')}</td>
                </tr>
              ))} />
          )}
          {/* A form is rebuilt when what it edits changes on the server, not at each read. */}
          <CatalogChoice key={`config ${JSON.stringify(worker.config)}`} worker={worker} csrf={csrf} onExpired={onExpired} saved={saved} />
          <Policy key={`resources ${JSON.stringify(worker.resources)}`} worker={worker} csrf={csrf} saved={saved} />
        </>
      )}
    </div>
  );
}
