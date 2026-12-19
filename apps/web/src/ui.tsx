import { useState, type ReactNode } from 'react';
import { ApiError } from './api.ts';

export const cell = 'border-t border-slate-100 px-4 py-2 align-top whitespace-nowrap';
export const button = 'rounded border border-slate-400 bg-white px-3 py-1 text-sm disabled:opacity-60';
export const field = 'rounded border border-slate-400 bg-white px-2 py-1';

export const time = (value: string | null) => (value ? new Date(value).toLocaleString('fr-FR') : '—');

export const JobLink = ({ id }: { id: string }) => (
  <a href={`#/history/${id}`} title={id} className="font-mono text-sky-800 underline">{id.slice(0, 8)}</a>
);

export function Table({ title, headings, empty, rows }: { title: string; headings: string[]; empty: string; rows: ReactNode[] }) {
  return (
    <section className="rounded border border-slate-200 bg-white">
      <h2 className="border-b border-slate-200 px-4 py-2 font-semibold">{title}</h2>
      {rows.length === 0 ? <p className="px-4 py-3 text-slate-600">{empty}</p> : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr>{headings.map((heading) => <th key={heading} scope="col" className="px-4 py-2 font-medium">{heading}</th>)}</tr>
            </thead>
            <tbody>{rows}</tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** When the data was last read, and whether the server still answers. */
export function Live({ at, lost, refresh }: { at: Date | null; lost: boolean; refresh: () => void }) {
  return (
    <>
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <span>{at ? `Mis à jour à ${at.toLocaleTimeString('fr-FR')}` : 'Chargement…'}</span>
        <button type="button" onClick={refresh} className={button}>Rafraîchir</button>
      </div>
      {lost && (
        <p role="alert" className="rounded bg-red-100 px-4 py-2 text-red-900">
          Lecture impossible. {at ? 'Les valeurs affichées datent de la dernière mise à jour.' : 'Nouvel essai en cours.'}
        </p>
      )}
    </>
  );
}

/** What the server said, field by field when it does. */
export const refusal = (failed: unknown) => (failed instanceof ApiError
  ? `Refusé par le serveur (${failed.code}). ${failed.errors.map((error) => (error.path ? `${error.path} : ${error.message}` : error.message)).join(' ; ')}`.trim()
  : 'Le serveur ne répond pas.');

/**
 * An action that asks before it acts. It never claims success: the screen is read
 * again, and a refusal of the server is shown.
 */
export function ConfirmButton({ label, question, act }: { label: string; question: string; act: () => Promise<void> }) {
  const [state, setState] = useState<'idle' | 'asking' | 'sending'>('idle');
  const [error, setError] = useState('');

  async function confirm() {
    setState('sending');
    setError('');
    try {
      await act();
    } catch (failed) {
      setError(refusal(failed));
    }
    setState('idle');
  }

  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      {state === 'idle'
        ? <button type="button" className={button} onClick={() => setState('asking')}>{label}</button>
        : (
          <span role="group" aria-label={question} className="inline-flex flex-wrap items-center gap-2">
            <span>{question}</span>
            <button type="button" className={`${button} border-slate-900 font-semibold`} disabled={state === 'sending'} onClick={confirm}>Confirmer</button>
            <button type="button" className={button} disabled={state === 'sending'} onClick={() => setState('idle')}>Non</button>
          </span>
        )}
      {error && <span role="alert" className="text-sm text-red-700">{error}</span>}
    </span>
  );
}

/** A file of the storage shown in the page. */
export function Media({ type, url, name }: { type: 'image' | 'audio' | 'video'; url: string; name: string }) {
  if (type === 'image') return <img src={url} alt={name} className="max-h-96 max-w-full border border-slate-200" />;
  if (type === 'audio') return <audio src={url} controls className="w-full" />;
  return <video src={url} controls className="max-h-96 max-w-full" />;
}
