import { useState, type ChangeEvent } from 'react';
import { api, ApiError, upload } from '../api.ts';
import { blockMessage, formatBytes, JOB_STATE } from '../dashboard-data.ts';
import { mediaOf } from '../asset-data.ts';
import { buildParameters, fieldsOf, initialValues, type Field, type Schema, type Values } from '../form-schema.ts';
import { canCancel, canRetry, type JobDetail } from '../job-data.ts';
import { usePolling } from '../usePolling.ts';
import { shownVersion } from '../playground-data.ts';
import { button, cell, ConfirmButton, field, JobLink, Live, Media, refusal, Table } from '../ui.tsx';

type Input = { name: string; mimeTypes: string[]; required: boolean; multiple?: boolean };
type Version = {
  version: string; draft: boolean; displayName: string; description: string | null; parameterSchema: Schema;
  inputs: Input[]; outputs: { name: string; mimeTypes: string[] }[];
};
type Operation = { id: string; defaultVersion: string | null; versions: Version[] };
type Asset = { id: string; name: string; contentType: string; sizeBytes: number };
type Props = { csrf: string; onExpired: () => void };

const card = 'space-y-3 rounded border border-slate-200 bg-white p-4 text-sm';
const newKey = () => crypto.randomUUID?.() ?? `console-${Date.now()}-${Math.random()}`;

function Parameter({ item, value, error, change }: { item: Field; value: string; error: string | undefined; change: (value: string) => void }) {
  const { kind, schema, label, help, required, name } = item;
  const id = `parameter-${name}`;
  const common = { id, value, 'aria-invalid': !!error, onChange: (event: ChangeEvent<{ value: string }>) => change(event.target.value) };
  return (
    <div>
      <label htmlFor={id} className="block font-medium">{label}{required ? ' *' : ''}</label>
      {help && <p className="text-slate-600">{help}</p>}
      {kind === 'fixed' && <input id={id} value={JSON.stringify(schema.const)} readOnly className={`${field} w-full`} />}
      {(kind === 'choice' || kind === 'boolean') && (
        <select {...common} className={field}>
          <option value="">—</option>
          {kind === 'boolean'
            ? [<option key="true" value="true">Oui</option>, <option key="false" value="false">Non</option>]
            : schema.enum!.map((choice, index) => <option key={index} value={String(index)}>{String(choice)}</option>)}
        </select>
      )}
      {kind === 'number' && (
        <input {...common} type="number" min={schema.minimum} max={schema.maximum}
          step={schema.multipleOf ?? (schema.type === 'integer' ? 1 : 'any')} className={`${field} w-40`} />
      )}
      {kind === 'text' && <input {...common} maxLength={schema.maxLength} className={`${field} w-full`} />}
      {(kind === 'longtext' || kind === 'json') && (
        <textarea {...common} rows={kind === 'json' ? 6 : 4} maxLength={kind === 'json' ? undefined : schema.maxLength}
          spellCheck={kind !== 'json'} className={`${field} w-full ${kind === 'json' ? 'font-mono' : ''}`} />
      )}
      {error && <p role="alert" className="text-red-700">{error}</p>}
    </div>
  );
}

/** The files of the Playground that this input accepts, and a way to add one. */
function AssetPicker({ input, assets, chosen, choose, csrf, added }: {
  input: Input; assets: Asset[]; chosen: string[]; choose: (ids: string[]) => void; csrf: string; added: () => void;
}) {
  const [message, setMessage] = useState('');
  const accepted = assets.filter((asset) => input.mimeTypes.includes(asset.contentType));

  async function send(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setMessage('Envoi…');
    try {
      const asset = await upload<Asset>('/playground/assets', file, csrf);
      choose(input.multiple ? [...chosen, asset.id] : [asset.id]);
      setMessage('');
      added();
    } catch (failed) {
      setMessage(refusal(failed));
    }
  }

  return (
    <fieldset>
      <legend className="font-medium">{input.name}{input.required ? ' *' : ''} <span className="text-slate-600">({input.mimeTypes.join(', ')})</span></legend>
      <select multiple={input.multiple} aria-label={`Fichier pour ${input.name}`} className={`${field} w-full`}
        value={input.multiple ? chosen : chosen[0] ?? ''}
        onChange={(event) => choose([...event.target.selectedOptions].map((option) => option.value).filter(Boolean))}>
        {!input.multiple && <option value="">—</option>}
        {accepted.map((asset) => <option key={asset.id} value={asset.id}>{asset.name} ({formatBytes(asset.sizeBytes)}) {asset.id.slice(0, 8)}</option>)}
      </select>
      <label className="mt-1 block">Ajouter un fichier{' '}
        <input type="file" accept={input.mimeTypes.join(',')} onChange={send} />
      </label>
      {message && <p role="status">{message}</p>}
    </fieldset>
  );
}

/** A result shown where the job was asked for. The link is asked once, when the output appears. */
function Preview({ jobId, output, onExpired }: { jobId: string; output: JobDetail['outputs'][number]; onExpired: () => void }) {
  const media = mediaOf(output.contentType);
  const { data } = usePolling<{ url: string }>(
    `/jobs/${jobId}/assets/${output.assetId}/download?disposition=${media ? 'inline' : 'attachment'}`, onExpired, 240_000,
  );
  return (
    <figure className="space-y-1">
      <figcaption>{output.name} — {output.contentType}, {formatBytes(output.sizeBytes)} — identifiant <code>{output.assetId}</code></figcaption>
      {data && media && <Media type={media} url={data.url} name={`Résultat ${output.name}`} />}
      {data && !media && <a href={data.url} rel="noreferrer" className="text-sky-800 underline">Télécharger</a>}
    </figure>
  );
}

function Result({ jobId, csrf, onExpired }: Props & { jobId: string }) {
  const { data: job, at, lost, refresh } = usePolling<JobDetail>(`/jobs/${jobId}`, onExpired, 2000);
  return (
    <section className={card}>
      <h2 className="text-base font-semibold">Job <JobLink id={jobId} /></h2>
      <Live at={at} lost={lost} refresh={refresh} />
      {job && (
        <>
          <p className="text-lg">
            {JOB_STATE[job.status] ?? job.status}
            {job.progress !== null && !canRetry(job) ? ` — ${Math.round(job.progress)} %` : ''}
            {job.queuePosition !== null ? ` — position ${job.queuePosition}` : ''}
          </p>
          {job.blockedReason && <p>{job.blockedReason === 'queue_head_blocked' ? 'Derrière un job bloqué' : blockMessage(job.blockedReason)}</p>}
          {job.error && <p className="text-red-800">{job.error.code} : {job.error.message}</p>}
          {job.outputs.map((output) => <Preview key={output.assetId} jobId={job.id} output={output} onExpired={onExpired} />)}
          {canCancel(job) && (
            <ConfirmButton label="Annuler le job" question="Annuler ce job ?"
              act={async () => { await api('POST', `/jobs/${job.id}/cancel`, { csrf }); refresh(); }} />
          )}
        </>
      )}
    </section>
  );
}

/** The form of one version. Rebuilt when another version is chosen. */
function Run({ operationId, version, assets, csrf, added, submitted }: {
  operationId: string; version: Version; assets: Asset[]; csrf: string; added: () => void; submitted: (jobId: string) => void;
}) {
  const fields = fieldsOf(version.parameterSchema);
  const [values, setValues] = useState<Values>(() => initialValues(fieldsOf(version.parameterSchema)));
  const [inputs, setInputs] = useState<Record<string, string[]>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState('');
  const [sending, setSending] = useState(false);
  // The same key while the request is unchanged: a second click creates no second job.
  const [key, setKey] = useState(newKey);
  const changed = () => setKey(newKey());

  async function send() {
    const built = buildParameters(fields, values);
    setErrors(built.errors);
    setMessage('');
    if (Object.keys(built.errors).length > 0) return;
    setSending(true);
    const body = {
      operationId, version: version.version, parameters: built.parameters,
      inputs: Object.fromEntries(version.inputs.flatMap(({ name, multiple }) => {
        const chosen = inputs[name] ?? [];
        return chosen.length === 0 ? [] : [[name, multiple ? chosen : chosen[0]!]];
      })),
    };
    try {
      const job = await api<{ id: string }>('POST', '/playground/jobs', { csrf, body, idempotencyKey: key });
      if (operationId === 'elevenlabs.text-to-speech') setValues((previous) => ({ ...previous, acceptCost: '' }));
      changed();
      submitted(job.id);
    } catch (failed) {
      setMessage(failed instanceof ApiError && failed.code === 'draft_not_runnable'
        ? 'Essai refusé : aucun PC n’est configuré avec le moteur et les modèles de ce brouillon.'
        : refusal(failed));
    }
    setSending(false);
  }

  return (
    <section className={card}>
      <h2 className="text-base font-semibold">{version.displayName}</h2>
      {version.description && <p>{version.description}</p>}
      {version.draft && (
        <p className="rounded border border-amber-300 bg-amber-50 p-2">
          Essai d’un brouillon, invisible pour les applications. Il passe par la file commune, qu’il bloque tant qu’aucun PC
          ne peut le prendre. Le manifeste ne peut plus être modifié avant la fin du job.
        </p>
      )}
      {fields.map((item) => (
        <Parameter key={item.name} item={item} value={values[item.name] ?? ''} error={errors[item.name]}
          change={(value) => { setValues((previous) => ({ ...previous, [item.name]: value })); changed(); }} />
      ))}
      {version.inputs.map((input) => (
        <AssetPicker key={input.name} input={input} assets={assets} chosen={inputs[input.name] ?? []} csrf={csrf} added={added}
          choose={(ids) => { setInputs((previous) => ({ ...previous, [input.name]: ids })); changed(); }} />
      ))}
      <button type="button" className={`${button} border-slate-900 font-semibold`} disabled={sending} onClick={send}>
        {sending ? 'Envoi…' : version.draft ? 'Essayer le brouillon' : 'Soumettre dans la file'}
      </button>
      {message && <p role="alert" className="text-red-700">{message}</p>}
    </section>
  );
}

export function PlaygroundScreen({ csrf, onExpired }: Props) {
  const operations = usePolling<{ items: Operation[] }>('/playground/operations', onExpired, 30_000);
  const assets = usePolling<{ items: Asset[] }>('/playground/assets', onExpired, 15_000);
  const [operationId, setOperationId] = useState('');
  const [versionId, setVersionId] = useState('');
  const [jobs, setJobs] = useState<string[]>([]);

  const operation = operations.data?.items.find((item) => item.id === operationId);
  const version = operation && shownVersion(operation, versionId);

  return (
    <div className="space-y-4">
      <Live at={operations.at} lost={operations.lost} refresh={() => { operations.refresh(); assets.refresh(); }} />
      <p className="text-sm text-slate-600">Les jobs passent par la même file et les mêmes contrôles que ceux des applications.</p>
      {operations.data && (
        <div className="flex flex-wrap gap-3 text-sm">
          <label>Opération{' '}
            <select value={operationId} onChange={(event) => { setOperationId(event.target.value); setVersionId(''); }} className={field}>
              <option value="">Choisir…</option>
              {operations.data.items.map((item) => <option key={item.id} value={item.id}>{item.id}</option>)}
            </select>
          </label>
          {operation && version && (
            <label>Version{' '}
              <select value={version.version} onChange={(event) => setVersionId(event.target.value)} className={field}>
                {operation.versions.map((item) => (
                  <option key={item.version} value={item.version}>{item.version}{item.version === operation.defaultVersion ? ' (par défaut)' : ''}{item.draft ? ' (brouillon)' : ''}</option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}
      {operations.data?.items.length === 0 && <p>Aucune opération publiée ni en brouillon.</p>}
      {operation && version && (
        <Run key={`${operation.id}@${version.version}@${version.draft}`} operationId={operation.id} version={version} csrf={csrf}
          assets={assets.data?.items ?? []} added={assets.refresh} submitted={(id) => setJobs((previous) => [id, ...previous])} />
      )}
      {jobs[0] && <Result key={jobs[0]} jobId={jobs[0]} csrf={csrf} onExpired={onExpired} />}
      {jobs.length > 1 && (
        <Table title="Jobs précédents de cette visite" headings={['Job']} empty=""
          rows={jobs.slice(1).map((id) => <tr key={id}><th scope="row" className={cell}><JobLink id={id} /></th></tr>)} />
      )}
    </div>
  );
}
