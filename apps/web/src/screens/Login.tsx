import { useState, type FormEvent } from 'react';
import { api, ApiError, type Session } from '../api.ts';

const failure = (error: unknown) => {
  if (!(error instanceof ApiError)) return 'Le serveur ne répond pas.';
  if (error.status === 429) return 'Trop de tentatives. Réessayez plus tard.';
  if (error.status === 401) return 'Email ou mot de passe incorrect.';
  return 'La connexion a échoué.';
};

export function Login({ notice, onSignedIn }: { notice: string; onSignedIn: (session: Session) => void }) {
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setSending(true);
    setError('');
    try {
      onSignedIn(await api<Session>('POST', '/auth/login', {
        body: { email: form.get('email'), password: form.get('password') },
      }));
    } catch (failed) {
      setError(failure(failed));
      setSending(false);
    }
  }

  const field = 'mt-1 w-full rounded border border-slate-400 bg-white px-3 py-2';
  return (
    <main className="mx-auto mt-24 max-w-sm px-4">
      <h1 className="mb-6 text-2xl font-semibold">RenderHub</h1>
      {notice && <p role="status" className="mb-4 rounded bg-amber-100 px-3 py-2 text-amber-900">{notice}</p>}
      <form onSubmit={submit} className="space-y-4">
        <label className="block">Email
          <input name="email" type="email" autoComplete="username" required className={field} />
        </label>
        <label className="block">Mot de passe
          <input name="password" type="password" autoComplete="current-password" required className={field} />
        </label>
        {error && <p role="alert" className="text-red-700">{error}</p>}
        <button type="submit" disabled={sending} className="w-full rounded bg-slate-900 px-4 py-2 text-white disabled:opacity-60">
          {sending ? 'Connexion…' : 'Se connecter'}
        </button>
      </form>
    </main>
  );
}
