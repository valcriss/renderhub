import { useState } from 'react';
import { TextInput } from '@valcriss/backoffice-ds-ui';
import { api } from '../api.ts';
import { WORKER_STATUS } from '../dashboard-data.ts';
import { usePolling } from '../usePolling.ts';
import { DataTable, DialogButton, Form, Live, time } from '../ui.tsx';
import type { Worker } from '../worker-data.ts';

function Creation({ csrf, close }: { csrf: string; close: () => void }) {
  const [label, setLabel] = useState('');
  return (
    <Form action="Créer" close={close} submit={async () => {
      const worker = await api<{ id: string }>('POST', '/workers', { csrf, body: { label: label.trim() } });
      close();
      window.location.hash = `#/workers/${worker.id}`;
    }}>
      <TextInput label="Nom du nouveau worker" isRequired value={label} onChange={setLabel} />
    </Form>
  );
}

export function WorkersScreen({ csrf, onExpired }: { csrf: string; onExpired: () => void }) {
  const { data, at, lost, refresh } = usePolling<{ items: Worker[] }>('/workers', onExpired);

  return (
    <div className="stack">
      <Live at={at} lost={lost} refresh={refresh} />
      <div className="row">
        <DialogButton label="Nouveau worker" variant="primary">{(close) => <Creation csrf={csrf} close={close} />}</DialogButton>
      </div>
      {data && (
        <DataTable title="Workers" empty="Aucun worker enregistré."
          headings={['Nom', 'État', 'Association', 'Version', 'Système', 'Configuration', 'Dernier contact']}
          rows={data.items.map((worker) => ({
            id: worker.id,
            cells: [
              <a href={`#/workers/${worker.id}`}>{worker.label}</a>,
              WORKER_STATUS[worker.status],
              worker.kind === 'server' ? 'Worker du serveur' : worker.enrolledAt ? `Associé le ${time(worker.enrolledAt)}` : 'Non associé',
              worker.version ?? '—',
              worker.os ?? '—',
              worker.appliedRevision === worker.desiredRevision ? 'À jour' : `En attente (${worker.appliedRevision} sur ${worker.desiredRevision})`,
              worker.lastSeenAt ? time(worker.lastSeenAt) : 'Jamais',
            ],
          }))} />
      )}
    </div>
  );
}
