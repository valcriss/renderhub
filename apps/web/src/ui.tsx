import { useState, type FormEvent, type ReactNode } from 'react';
import { Badge, Button, Card, Dialog, InfoPanel, ProgressBar, Select, Table, Tooltip } from '@valcriss/backoffice-ds-ui';
import { ApiError } from './api.ts';
import { JOB_STATE, JOB_TONE, type Tone } from './dashboard-data.ts';

export const time = (value: string | null) => (value ? new Date(value).toLocaleString('fr-FR') : '—');

export const JobLink = ({ id }: { id: string }) => <a href={`#/history/${id}`} title={id} className="mono">{id.slice(0, 8)}</a>;

/** A status in a column: badges of one width, and what completes the word underneath. */
export function Status({ tone, label, detail }: { tone: Tone | undefined; label: string; detail?: string | undefined }) {
  return (
    <div className="stack-tight status">
      <Badge variant={tone ?? 'secondary'} isFullWidth>{label}</Badge>
      {detail && <span className="muted">{detail}</span>}
    </div>
  );
}

export const JobStatus = ({ state, detail }: { state: string; detail?: string | undefined }) => (
  <Status tone={JOB_TONE[state]} label={JOB_STATE[state] ?? state} detail={detail} />
);

/** The progress the server measured, with its percentage written. */
export const JobProgress = ({ id, value }: { id: string; value: number }) => (
  <div className="progress"><ProgressBar label={`Progression du job ${id.slice(0, 8)}`} value={Math.round(value)} showLabel={false} /></div>
);

/** The status of one job shown on its own, with its progress while it has one. */
export function JobHeadline({ job, note }: {
  job: { id: string; status: string; progress: number | null }; note?: string | undefined;
}) {
  const finished = ['completed', 'failed', 'cancelled'].includes(job.status);
  return (
    <div className="stack-tight">
      <div className="row">
        <Badge variant={JOB_TONE[job.status] ?? 'secondary'}>{JOB_STATE[job.status] ?? job.status}</Badge>
        {note && <span className="muted">{note}</span>}
      </div>
      {job.progress !== null && !finished && <JobProgress id={job.id} value={job.progress} />}
    </div>
  );
}

/** What a technical notion means, for who does not know it. */
export const Help = ({ about, text }: { about: string; text: string }) => <Tooltip label={`Aide : ${about}`} content={text} />;

/** A heading or a button, with its help beside it. */
const Helped = ({ about, text, children }: { about: string; text: string | undefined; children: ReactNode }) => (text
  ? <span className="helped">{children}<Help about={about} text={text} /></span> : <>{children}</>);

/** A titled block. The heading is a real one: it names the block for assistive tools. */
export function Section({ title, help, children }: { title?: string; help?: string; children: ReactNode }) {
  return <Card><div className="stack-tight">{title && <Helped about={title} text={help}><h2>{title}</h2></Helped>}{children}</div></Card>;
}

export type Row = { id: string; cells: ReactNode[] };

/** The first cell names its row. */
export function DataTable({ title, help, headings, empty, rows }: {
  title: string; help?: string; headings: string[]; empty: string; rows: Row[];
}) {
  return (
    <section className="stack-tight">
      <Helped about={title} text={help}><h2>{title}</h2></Helped>
      <Table label={title}
        columns={headings.map((label, index) => ({ id: String(index), label, isRowHeader: index === 0 }))}
        rows={rows.map((row) => ({ id: row.id, cells: Object.fromEntries(row.cells.map((value, index) => [String(index), value])) }))}
        messages={{ empty, loading: 'Chargement…', error: 'Lecture impossible.', forbidden: 'Accès refusé.' }} />
    </section>
  );
}

// An option cannot have an empty id.
const BLANK = '_blank';

/** One value among a list. With `blank`, "nothing chosen" is an option of its own. */
export function Choice({ label, value, change, options, blank, placeholder, isRequired, description }: {
  description?: string; label: string; value: string; change: (value: string) => void; options: { id: string; label: string }[];
  blank?: string; placeholder?: string; isRequired?: boolean;
}) {
  return (
    <Select label={label} {...(description && { description })} {...(isRequired && { isRequired })} {...(placeholder && { placeholder })} toggleLabel={`Ouvrir la liste : ${label}`} emptyMessage="Aucun choix."
      value={value || (blank ? BLANK : null)} onChange={(next) => change(next === null || next === BLANK ? '' : next)}
      options={blank ? [{ id: BLANK, label: blank }, ...options] : options} />
  );
}

/** When the data was last read, and whether the server still answers. */
export function Live({ at, lost, refresh }: { at: Date | null; lost: boolean; refresh: () => void }) {
  return (
    <>
      <div className="row">
        <span className="muted">{at ? `Mis à jour à ${at.toLocaleTimeString('fr-FR')}` : 'Chargement…'}</span>
        <Button variant="ghost" onPress={refresh}>Rafraîchir</Button>
      </div>
      {lost && (
        <InfoPanel variant="danger" announce>
          Lecture impossible. {at ? 'Les valeurs affichées datent de la dernière mise à jour.' : 'Nouvel essai en cours.'}
        </InfoPanel>
      )}
    </>
  );
}

/** What the server said, field by field when it does. */
export const refusal = (failed: unknown) => (failed instanceof ApiError
  ? `Refusé par le serveur (${failed.code}). ${failed.errors.map((error) => (error.path ? `${error.path} : ${error.message}` : error.message)).join(' ; ')}`.trim()
  : 'Le serveur ne répond pas.');

export const Problem = ({ children }: { children: ReactNode }) => (children
  ? <InfoPanel variant="danger" announce>{children}</InfoPanel> : null);

/**
 * An action that asks before it acts. It never claims success: the screen is read
 * again, and a refusal of the server is shown.
 */
export function ConfirmButton({ label, help, question, act, variant = 'secondary' }: {
  label: string; help?: string; question: string; act: () => Promise<void>; variant?: 'secondary' | 'primary' | 'danger';
}) {
  const [asking, setAsking] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');

  async function confirm() {
    setSending(true);
    setError('');
    try {
      await act();
      setAsking(false);
    } catch (failed) {
      setError(refusal(failed));
    }
    setSending(false);
  }

  return (
    <>
      <Helped about={label} text={help}>
        <Button variant={variant} onPress={() => { setError(''); setAsking(true); }}>{label}</Button>
      </Helped>
      <Dialog title={label} closeLabel="Fermer" size="small" isOpen={asking} onClose={() => { if (!sending) setAsking(false); }}>
        <div className="stack wrap">
          <p>{question}</p>
          <Problem>{error}</Problem>
          <div className="row">
            <Button variant={variant === 'danger' ? 'danger' : 'primary'} isPending={sending} onPress={confirm}>Confirmer</Button>
            <Button isDisabled={sending} onPress={() => setAsking(false)}>Non</Button>
          </div>
        </div>
      </Dialog>
    </>
  );
}

/** A button that opens a dialog. What it shows is built at each opening: nothing stays from the last one. */
export function DialogButton({ label, help, title = label, size = 'medium', variant = 'secondary', children }: {
  label: string; help?: string; title?: string; size?: 'small' | 'medium' | 'large'; variant?: 'secondary' | 'primary';
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <>
      <Helped about={label} text={help}>
        <Button variant={variant} onPress={() => setOpen(true)}>{label}</Button>
      </Helped>
      <Dialog title={title} closeLabel="Fermer" size={size} isOpen={open} onClose={close}>
        <div className="stack wrap">{children(close)}</div>
      </Dialog>
    </>
  );
}

/** Fields, what the server refused, then save or cancel. */
export function Form({ submit, action, isDisabled, close, children }: {
  submit: () => Promise<void>; action: string; isDisabled?: boolean; close: () => void; children: ReactNode;
}) {
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');

  async function send(event: FormEvent) {
    event.preventDefault();
    setSending(true);
    setError('');
    try {
      await submit();
    } catch (failed) {
      setError(failed instanceof Error && !(failed instanceof ApiError) && failed.name === 'Invalid' ? failed.message : refusal(failed));
    }
    setSending(false);
  }

  return (
    <form onSubmit={send} className="stack">
      {children}
      <Problem>{error}</Problem>
      <div className="row">
        <Button type="submit" variant="primary" isDisabled={isDisabled ?? false} isPending={sending}>{action}</Button>
        <Button onPress={close}>Annuler</Button>
      </div>
    </form>
  );
}

/** Refused before anything is sent: the form shows the sentence as it is. */
export const invalid = (message: string) => Object.assign(new Error(message), { name: 'Invalid' });

/** A file of the storage shown in the page. */
export function Media({ type, url, name }: { type: 'image' | 'audio' | 'video'; url: string; name: string }) {
  if (type === 'image') return <img src={url} alt={name} />;
  if (type === 'audio') return <audio src={url} controls />;
  return <video src={url} controls />;
}
