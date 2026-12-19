import { useState, type FormEvent } from 'react';
import { api } from '../api.ts';
import { WORKER_STATUS } from '../dashboard-data.ts';
import { usePolling } from '../usePolling.ts';
import { button, cell, field, Live, refusal, Table, time } from '../ui.tsx';
import type { Worker } from '../worker-data.ts';

export function WorkersScreen({ csrf, onExpired }: { csrf: string; onExpired: () => void }) {
  const { data, at, lost, refresh } = usePolling<{ items: Worker[] }>('/workers', onExpired);
  const [error, setError] = useState('');

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setError('');
    try {
      const worker = await api<{ id: string }>('POST', '/workers', { csrf, body: { label: form.get('label') } });
      window.location.hash = `#/workers/${worker.id}`;
    } catch (failed) {
      setError(refusal(failed));
    }
  }

  return (
    <div className="space-y-4">
      <Live at={at} lost={lost} refresh={refresh} />
      <form onSubmit={create} className="flex flex-wrap items-center gap-3 text-sm">
        <label>Nom du nouveau worker{' '}
          <input name="label" required maxLength={128} pattern="\S(.*\S)?" className={field} />
        </label>
        <button type="submit" className={button}>Créer</button>
        {error && <span role="alert" className="text-red-700">{error}</span>}
      </form>
      {data && (
        <Table title="Workers" empty="Aucun worker enregistré."
          headings={['Nom', 'État', 'Association', 'Version', 'Système', 'Configuration', 'Dernier contact']}
          rows={data.items.map((worker) => (
            <tr key={worker.id}>
              <th scope="row" className={cell}><a href={`#/workers/${worker.id}`} className="text-sky-800 underline">{worker.label}</a></th>
              <td className={cell}>{WORKER_STATUS[worker.status]}</td>
              <td className={cell}>{worker.kind === 'server' ? 'Worker du serveur' : worker.enrolledAt ? `Associé le ${time(worker.enrolledAt)}` : 'Non associé'}</td>
              <td className={cell}>{worker.version ?? '—'}</td>
              <td className={cell}>{worker.os ?? '—'}</td>
              <td className={cell}>
                {worker.appliedRevision === worker.desiredRevision ? 'À jour' : `En attente (${worker.appliedRevision} sur ${worker.desiredRevision})`}
              </td>
              <td className={cell}>{worker.lastSeenAt ? time(worker.lastSeenAt) : 'Jamais'}</td>
            </tr>
          ))} />
      )}
    </div>
  );
}
