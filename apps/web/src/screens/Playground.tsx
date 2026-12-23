import { useState } from 'react';
import { Button, FileInput, InfoPanel, MultiSelect, NumberInput, TextArea, TextInput } from '@valcriss/backoffice-ds-ui';
import { api, ApiError, upload } from '../api.ts';
import { blockMessage, formatBytes } from '../dashboard-data.ts';
import { mediaOf } from '../asset-data.ts';
import { buildParameters, fieldsOf, initialValues, type Field, type Schema, type Values } from '../form-schema.ts';
import { canCancel, type JobDetail } from '../job-data.ts';
import { usePolling } from '../usePolling.ts';
import { inputHelp, parameterHelp } from '../field-help.ts';
import { operationLabel, shownVersion } from '../playground-data.ts';
import { Choice, ConfirmButton, DataTable, JobHeadline, JobLink, Live, Media, Problem, refusal, Section } from '../ui.tsx';

type Input = { name: string; mimeTypes: string[]; required: boolean; multiple?: boolean };
type Version = {
  version: string; draft: boolean; displayName: string; description: string | null; parameterSchema: Schema;
  inputs: Input[]; outputs: { name: string; mimeTypes: string[] }[];
};
type Operation = { id: string; defaultVersion: string | null; versions: Version[] };
type Asset = { id: string; name: string; contentType: string; sizeBytes: number };
type Props = { csrf: string; onExpired: () => void };

const newKey = () => crypto.randomUUID?.() ?? `console-${Date.now()}-${Math.random()}`;

function Parameter({ operationId, item, value, error, change }: {
  operationId: string; item: Field; value: string; error: string | undefined; change: (value: string) => void;
}) {
  const { kind, schema, required } = item;
  const { label: named, description: help } = parameterHelp(operationId, item.name, schema);
  const label = `${named}${required ? ' *' : ''}`;
  // The design system takes no `undefined`: an absent text is an absent prop.
  const texts = { ...(help && { description: help }), ...(error && { error }) };
  if (kind === 'fixed') {
    return <p><strong>{label}</strong> <code>{JSON.stringify(schema.const)}</code>{help && <span className="muted"> {help}</span>}</p>;
  }
  if (kind === 'choice' || kind === 'boolean') {
    const options = kind === 'boolean'
      ? [{ id: 'true', label: 'Oui' }, { id: 'false', label: 'Non' }]
      : schema.enum!.map((choice, index) => ({ id: String(index), label: String(choice) }));
    return (
      <div className="stack-tight">
        <Choice label={label} {...(help && { description: help })} blank="—" value={value} change={change} options={options} />
        <Problem>{error}</Problem>
      </div>
    );
  }
  if (kind === 'number') {
    return (
      <NumberInput label={label} {...texts} {...(schema.minimum !== undefined && { min: schema.minimum })}
        {...(schema.maximum !== undefined && { max: schema.maximum })}
        {...((schema.multipleOf !== undefined || schema.type === 'integer') && { step: schema.multipleOf ?? 1 })}
        value={value === '' ? null : Number(value)} onChange={(next) => change(next === null ? '' : String(next))} />
    );
  }
  if (kind === 'text') return <TextInput label={label} {...texts} value={value} onChange={change} />;
  return (
    <TextArea label={label} {...texts} value={value} onChange={change} isCode={kind === 'json'}
      rows={kind === 'json' ? 6 : 4} {...(kind !== 'json' && schema.maxLength !== undefined && { maxLength: schema.maxLength })} />
  );
}

/** The files of the Playground that this input accepts, and a way to add one. */
function AssetPicker({ input, assets, chosen, choose, csrf, added }: {
  input: Input; assets: Asset[]; chosen: string[]; choose: (ids: string[]) => void; csrf: string; added: () => void;
}) {
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const { label, description } = inputHelp(input.name);
  // The browser keeps the last file chosen: a new field is shown once it is sent.
  const [round, setRound] = useState(0);
  const options = assets.filter((asset) => input.mimeTypes.includes(asset.contentType))
    .map((asset) => ({ id: asset.id, label: `${asset.name} (${formatBytes(asset.sizeBytes)}) ${asset.id.slice(0, 8)}` }));

  async function send(file: File | undefined) {
    if (!file) return;
    setMessage('Envoi…');
    setError('');
    try {
      const asset = await upload<Asset>('/playground/assets', file, csrf);
      choose(input.multiple ? [...chosen, asset.id] : [asset.id]);
      added();
    } catch (failed) {
      setError(refusal(failed));
    }
    setMessage('');
    setRound((value) => value + 1);
  }

  return (
    <fieldset>
      <legend>{label}{input.required ? ' *' : ''}</legend>
      <p className="muted">{description} Types acceptés : {input.mimeTypes.join(', ')}.</p>
      {input.multiple
        ? <MultiSelect label={`Fichier pour ${input.name}`} description="Fichiers déjà envoyés depuis le Playground." value={chosen} onChange={choose} options={options} />
        : <Choice label={`Fichier pour ${input.name}`} description="Fichiers déjà envoyés depuis le Playground." blank="—" value={chosen[0] ?? ''} change={(id) => choose(id ? [id] : [])} options={options} />}
      <FileInput key={round} label={`Ajouter un fichier pour ${input.name}`} description="Depuis votre ordinateur." accept={input.mimeTypes.join(',')} onChange={(files) => void send(files[0])} />
      {message && <p role="status">{message}</p>}
      <Problem>{error}</Problem>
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
    <figure className="stack-tight">
      <figcaption>{output.name} — {output.contentType}, {formatBytes(output.sizeBytes)} — identifiant <code>{output.assetId}</code></figcaption>
      {data && media && <Media type={media} url={data.url} name={`Résultat ${output.name}`} />}
      {data && !media && <a href={data.url} rel="noreferrer">Télécharger</a>}
    </figure>
  );
}

function Result({ jobId, csrf, onExpired }: Props & { jobId: string }) {
  const { data: job, at, lost, refresh } = usePolling<JobDetail>(`/jobs/${jobId}`, onExpired, 2000);
  return (
    <Section>
      <h2>Job <JobLink id={jobId} /></h2>
      <Live at={at} lost={lost} refresh={refresh} />
      {job && (
        <>
          <JobHeadline job={job} note={job.queuePosition !== null ? `Position ${job.queuePosition}` : undefined} />
          {job.blockedReason && <p>{job.blockedReason === 'queue_head_blocked' ? 'Derrière un job bloqué' : blockMessage(job.blockedReason)}</p>}
          <Problem>{job.error ? `${job.error.code} : ${job.error.message}` : ''}</Problem>
          {job.outputs.map((output) => <Preview key={output.assetId} jobId={job.id} output={output} onExpired={onExpired} />)}
          {canCancel(job) && (
            <div className="row">
              <ConfirmButton label="Annuler le job" question="Annuler ce job ?" variant="danger"
                act={async () => { await api('POST', `/jobs/${job.id}/cancel`, { csrf }); refresh(); }} />
            </div>
          )}
        </>
      )}
    </Section>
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
    <Section title={version.displayName}>
      {version.description && <p>{version.description}</p>}
      {version.draft && (
        <InfoPanel variant="warning">
          Essai d’un brouillon, invisible pour les applications. Il passe par la file commune, qu’il bloque tant qu’aucun PC
          ne peut le prendre. Le manifeste ne peut plus être modifié avant la fin du job.
        </InfoPanel>
      )}
      {fields.map((item) => (
        <Parameter key={item.name} operationId={operationId} item={item} value={values[item.name] ?? ''} error={errors[item.name]}
          change={(value) => { setValues((previous) => ({ ...previous, [item.name]: value })); changed(); }} />
      ))}
      {version.inputs.map((input) => (
        <AssetPicker key={input.name} input={input} assets={assets} chosen={inputs[input.name] ?? []} csrf={csrf} added={added}
          choose={(ids) => { setInputs((previous) => ({ ...previous, [input.name]: ids })); changed(); }} />
      ))}
      <div className="row">
        <Button variant="primary" isPending={sending} onPress={() => void send()}>
          {version.draft ? 'Essayer le brouillon' : 'Soumettre dans la file'}
        </Button>
      </div>
      <Problem>{message}</Problem>
    </Section>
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
    <div className="stack">
      <Live at={operations.at} lost={operations.lost} refresh={() => { operations.refresh(); assets.refresh(); }} />
      {operations.data && (
        <div className="fields">
          <div>
            <Choice label="Opération" description="Ce que vous voulez produire." placeholder="Choisir…" value={operationId}
              change={(value) => { setOperationId(value); setVersionId(''); }}
              options={operations.data.items
                .map((item) => ({ id: item.id, label: operationLabel(shownVersion(item, '')?.displayName, item.id) }))
                .sort((one, other) => one.label.localeCompare(other.label, 'fr'))} />
          </div>
          {operation && version && (
            <Choice label="Version" description="Gardez celle par défaut, sauf pour un essai." value={version.version} change={setVersionId}
              options={operation.versions.map((item) => ({
                id: item.version,
                label: `${item.version}${item.version === operation.defaultVersion ? ' (par défaut)' : ''}${item.draft ? ' (brouillon)' : ''}`,
              }))} />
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
        <DataTable title="Jobs précédents de cette visite" headings={['Job']} empty="Aucun job."
          rows={jobs.slice(1).map((id) => ({ id, cells: [<JobLink id={id} />] }))} />
      )}
    </div>
  );
}
