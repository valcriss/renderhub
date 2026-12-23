import { useState } from 'react';
import { Button, Checkbox, Dialog, FileInput, TextArea, TextInput } from '@valcriss/backoffice-ds-ui';
import { api, upload } from '../api.ts';
import { usePolling } from '../usePolling.ts';
import { Choice, ConfirmButton, DataTable, DialogButton, Form, invalid, JobLink, Live, Media, Problem, refusal, time } from '../ui.tsx';

type Voice = {
  id: string; application: string; name: string; language: string; referenceAssetId: string; referenceText: string;
  consentBy: string; createdAt: string; disabledAt: string | null;
  sample: { jobId: string; state: string; assetId: string | null } | null;
};

// Browsers name these files in several ways: the extension decides.
const TYPES: Record<string, string> = { wav: 'audio/wav', mp3: 'audio/mpeg', flac: 'audio/flac', ogg: 'audio/ogg' };

type Application = { id: string; name: string; enabled: boolean };

function Creation({ applications, csrf, done, close }: { applications: Application[]; csrf: string; done: () => void; close: () => void }) {
  const [applicationId, setApplicationId] = useState('');
  const [name, setName] = useState('');
  const [recording, setRecording] = useState<File>();
  const [referenceText, setReferenceText] = useState('');
  const [consentBy, setConsentBy] = useState('');
  const [consent, setConsent] = useState(false);
  const complete = applicationId && name.trim() && recording && referenceText.trim() && consentBy.trim() && consent;

  return (
    <Form action="Créer la voix" isDisabled={!complete} close={close} submit={async () => {
      if (!recording) throw invalid('Choisissez un enregistrement.');
      const type = TYPES[recording.name.split('.').at(-1)!.toLowerCase()];
      if (!type) throw invalid('L’enregistrement doit être un fichier WAV, MP3, FLAC ou Ogg.');
      try {
        const asset = await upload<{ id: string }>(`/assets?applicationId=${applicationId}`, new File([recording], recording.name, { type }), csrf);
        await api('POST', '/voice-profiles', {
          csrf,
          body: {
            applicationId, name: name.trim(), language: 'fr', referenceAssetId: asset.id,
            referenceText: referenceText.trim(), consentBy: consentBy.trim(), consent,
          },
        });
        close();
      } finally {
        done();
      }
    }}>
      <Choice label="Application" isRequired placeholder="Choisir…" value={applicationId} change={setApplicationId}
        options={applications.filter((item) => item.enabled).map((item) => ({ id: item.id, label: item.name }))} />
      <TextInput label="Nom" isRequired value={name} onChange={setName} />
      <FileInput label="Enregistrement (10 à 20 s, français)" accept=".wav,.mp3,.flac,.ogg" isRequired onChange={(files) => setRecording(files[0])} />
      <TextArea label="Texte exact de l’enregistrement" isRequired maxLength={1000} rows={2} value={referenceText} onChange={setReferenceText} />
      <TextInput label="Personne enregistrée" isRequired value={consentBy} onChange={setConsentBy} />
      <Checkbox label="Cette personne a accepté que sa voix soit clonée pour cette application." isRequired isSelected={consent} onChange={setConsent} />
    </Form>
  );
}

export function VoicesScreen({ csrf, onExpired }: { csrf: string; onExpired: () => void }) {
  const voices = usePolling<{ items: Voice[] }>('/voice-profiles', onExpired);
  const applications = usePolling<{ items: Application[] }>('/applications', onExpired);
  const [error, setError] = useState('');
  const [player, setPlayer] = useState<{ name: string; url: string } | null>(null);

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
    <div className="stack">
      <Live at={voices.at} lost={voices.lost} refresh={voices.refresh} />
      <div className="row">
        <DialogButton label="Nouvelle voix" variant="primary">
          {(close) => <Creation applications={applications.data?.items ?? []} csrf={csrf} done={voices.refresh} close={close} />}
        </DialogButton>
      </div>
      <Problem>{error}</Problem>
      <Dialog title={player?.name ?? 'Écoute'} closeLabel="Fermer" size="medium" isOpen={player !== null} onClose={() => setPlayer(null)}>
        <div className="stack wrap">{player && <Media type="audio" url={player.url} name={player.name} />}</div>
      </Dialog>
      {voices.data && (
        <DataTable title="Voix" empty="Aucune voix." headings={['Nom', 'Application', 'Consentement', 'Créée le', 'Écouter', 'Action']}
          rows={voices.data.items.map((voice) => ({
            id: voice.id,
            cells: [
              <div className="stack-tight wrap">
                <span>{voice.name}{voice.disabledAt ? ' (désactivée)' : ''}</span>
                <code className="muted">{voice.id}</code>
              </div>,
              voice.application, voice.consentBy, time(voice.createdAt),
              <span className="row">
                <Button onPress={() => void listen(`${voice.name} : enregistrement`, voice.referenceAssetId)}>Enregistrement</Button>
                {voice.sample?.assetId && (
                  <Button onPress={() => void listen(`${voice.name} : échantillon`, voice.sample!.assetId!)}>Échantillon</Button>
                )}
                {voice.sample && !voice.sample.assetId && <span>Échantillon : <JobLink id={voice.sample.jobId} /> ({voice.sample.state})</span>}
              </span>,
              voice.disabledAt ? '' : (
                <span className="row">
                  <ConfirmButton label="Générer un échantillon" question="Ajouter un job à la file ?"
                    act={async () => { await api('POST', `/voice-profiles/${voice.id}/sample`, { csrf }); voices.refresh(); }} />
                  <ConfirmButton label="Désactiver" question="Ne plus jamais utiliser cette voix et annuler ses jobs ?" variant="danger"
                    act={async () => { await api('POST', `/voice-profiles/${voice.id}/disable`, { csrf }); voices.refresh(); }} />
                </span>
              ),
            ],
          }))} />
      )}
    </div>
  );
}
