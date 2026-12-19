export type Session = { email: string; csrfToken: string; expiresAt: string };

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, readonly errors: { path: string; message: string }[] = []) {
    super(code);
  }
}

/** One call to the administration API. The session travels in its HttpOnly cookie. */
export async function api<T>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, options: { body?: unknown; csrf?: string; idempotencyKey?: string } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  if (options.csrf) headers['x-csrf-token'] = options.csrf;
  if (options.idempotencyKey) headers['idempotency-key'] = options.idempotencyKey;
  const answer = await fetch(`/api/v1/admin${path}`, {
    method, headers, credentials: 'same-origin', signal: AbortSignal.timeout(10_000),
    ...(options.body !== undefined && { body: JSON.stringify(options.body) }),
  });
  if (!answer.ok) {
    const problem = await answer.json().catch(() => null) as { code?: string; fieldErrors?: { path: string; message: string }[] } | null;
    throw new ApiError(answer.status, problem?.code ?? 'error', problem?.fieldErrors);
  }
  return (answer.status === 204 ? undefined : await answer.json()) as T;
}
