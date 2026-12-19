import { useState, type FormEvent } from 'react';
import { api, upload } from '../api.ts';
import { usePolling } from '../usePolling.ts';
import { button, cell, ConfirmButton, field, JobLink, Live, Media, refusal, Table, time } from '../ui.tsx';

type Voice = {
  id: string; application: string; name: string; language: string; referenceAssetId: string; referenceText: string;
  consentBy: string; createdAt: string; disabledAt: string | null;
  sample: { jobId: string; state: string; assetId: string | null } | null;
};

// Browsers name these files in several ways: the extension decides.
const TYPES: Record<string, string> = { wav: 'audio/wav', mp3: 'audio/mpeg', flac: 'audio/flac', ogg: 'audio/ogg' };

export function VoicesScreen({ csrf, onExpired }: { csrf: string; onExpired: () => void }) {
  const voices = usePolling<{ items: Voice[] }>('/voice-profiles', onExpired);
  const applications = usePolling<{ items: { id: string; name: string; enabled: boolean }[] }>('/applications', onExpired);
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const [player, setPlayer] = useState<{ name: string; url: string } | null>(null);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const text = (name: string) => String(values.get(name) ?? '').trim();
    const chosen = values.get('recording') as File;
    const type = TYPES[chosen.name.split('.').at(-1)!.toLowerCase()];
    if (!type) return setError('L’enregistrement doit être un fichier WAV, MP3, FLAC ou Ogg.');
    setError('');
    setSending(true);
    try {
      const applicationId = text('applicationId');
      const asset = await upload<{ id: string }>(`/assets?applicationId=${applicationId}`, new File([chosen], chosen.name, { type }), csrf);
      await api('POST', '/voice-profiles', {
        csrf,
        body: {
          applicationId, name: text('name'), language: 'fr', referenceAssetId: asset.id,
          referenceText: text('referenceText'), consentBy: text('consentBy'), consent: values.get('consent') === 'on',
        },
      });
      form.reset();
    } catch (failed) {
      setError(refusal(failed));
    }
    setSending(false);
    voices.refresh();
  }

  async function listen(name: string, assetId: string) {
    setError('');
    try {
      const { url } = await api<{ url: string }>('GET', `/assets/${assetId}/download?disposition=inline`);
      setPlayer({ name, url });
    } catch (failed) {
      setError(refusal(failed));
    }
  }

  return (
    <div className="space-y-4">
      <Live at={voices.at} lost={voices.lost} refresh={voices.refresh} />
      <form onSubmit={create} className="space-y-2 rounded border border-slate-200 bg-white p-4 text-sm">
        <h2 className="font-semibold">Nouvelle voix</h2>
        <div className="flex flex-wrap gap-3">
          <label>Application{' '}
            <select name="applicationId" required className={field}>
              {applications.data?.items.filter((item) => item.enabled).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>
          <label>Nom{' '}<input name="name" required maxLength={128} className={field} /></label>
          <label>Enregistrement (10 à 20 s, français){' '}
            <input name="recording" type="file" accept=".wav,.mp3,.flac,.ogg" required className={field} />
          </label>
        </div>
        <label className="block">Texte exact de l’enregistrement
          <textarea name="referenceText" required maxLength={1000} rows={2} className={`${field} block w-full`} />
        </label>
        <label className="block">Personne enregistrée{' '}<input name="consentBy" required maxLength={255} className={field} /></label>
        <label className="block">
          <input name="consent" type="checkbox" required /> Cette personne a accepté que sa voix soit clonée pour cette application.
        </label>
        <button type="submit" className={button} disabled={sending}>{sending ? 'Envoi…' : 'Créer la voix'}</button>
        {error && <span role="alert" className="ml-3 text-red-700">{error}</span>}
      </form>
      {player && (
        <section className="rounded border border-slate-200 bg-white p-4">
          <h2 className="mb-2 text-sm font-semibold">{player.name}</h2>
          <Media type="audio" url={player.url} name={player.name} />
        </section>
      )}
      {voices.data && (
        <Table title="Voix" empty="Aucune voix." headings={['Nom', 'Application', 'Consentement', 'Créée le', 'Écouter', '']}
          rows={voices.data.items.map((voice) => (
            <tr key={voice.id}>
              <th scope="row" className={cell} title={voice.id}>{voice.name}{voice.disabledAt ? ' (désactivée)' : ''}</th>
              <td className={cell}>{voice.application}</td>
              <td className={cell}>{voice.consentBy}</td>
              <td className={cell}>{time(voice.createdAt)}</td>
              <td className={cell}>
                <span className="inline-flex flex-wrap items-center gap-2">
                  <button type="button" className={button} onClick={() => listen(`${voice.name} : enregistrement`, voice.referenceAssetId)}>Enregistrement</button>
                  {voice.sample?.assetId && (
                    <button type="button" className={button} onClick={() => listen(`${voice.name} : échantillon`, voice.sample!.assetId!)}>Échantillon</button>
                  )}
                  {voice.sample && !voice.sample.assetId && <span>Échantillon : <JobLink id={voice.sample.jobId} /> ({voice.sample.state})</span>}
                </span>
              </td>
              <td className={cell}>
                {!voice.disabledAt && (
                  <span className="inline-flex flex-wrap items-center gap-2">
                    <ConfirmButton label="Générer un échantillon" question="Ajouter un job à la file ?"
                      act={async () => { await api('POST', `/voice-profiles/${voice.id}/sample`, { csrf }); voices.refresh(); }} />
                    <ConfirmButton label="Désactiver" question="Ne plus jamais utiliser cette voix et annuler ses jobs ?"
                      act={async () => { await api('POST', `/voice-profiles/${voice.id}/disable`, { csrf }); voices.refresh(); }} />
                  </span>
                )}
              </td>
            </tr>
          ))} />
      )}
    </div>
  );
}
