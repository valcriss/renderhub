import { useState, type FormEvent } from 'react';
import { Button, InfoPanel, TextInput } from '@valcriss/backoffice-ds-ui';
import { api, ApiError, type Session } from '../api.ts';
import { Problem, Section } from '../ui.tsx';

const failure = (error: unknown) => {
  if (!(error instanceof ApiError)) return 'Le serveur ne répond pas.';
  if (error.status === 429) return 'Trop de tentatives. Réessayez plus tard.';
  if (error.status === 401) return 'Email ou mot de passe incorrect.';
  return 'La connexion a échoué.';
};

export function Login({ notice, onSignedIn }: { notice: string; onSignedIn: (session: Session) => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSending(true);
    setError('');
    try {
      onSignedIn(await api<Session>('POST', '/auth/login', { body: { email, password } }));
    } catch (failed) {
      setError(failure(failed));
      setSending(false);
    }
  }

  return (
    <main className="centered">
      <h1>RenderHub</h1>
      {notice && <InfoPanel variant="warning" announce>{notice}</InfoPanel>}
      <Section>
        <form onSubmit={submit} className="stack">
          <TextInput label="Email" type="email" autoComplete="username" isRequired value={email} onChange={setEmail} />
          <TextInput label="Mot de passe" type="password" autoComplete="current-password" isRequired value={password} onChange={setPassword} />
          <Problem>{error}</Problem>
          <Button type="submit" variant="primary" isPending={sending}>Se connecter</Button>
        </form>
      </Section>
    </main>
  );
}
