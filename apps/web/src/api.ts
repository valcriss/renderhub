export type Session = { email: string; csrfToken: string; expiresAt: string };

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, readonly errors: { path: string; message: string }[] = []) {
    super(code);
  }
}

async function read<T>(answer: Response) {
  if (!answer.ok) {
    const problem = await answer.json().catch(() => null) as { code?: string; fieldErrors?: { path: string; message: string }[] } | null;
    throw new ApiError(answer.status, problem?.code ?? 'error', problem?.fieldErrors);
  }
  return (answer.status === 204 ? undefined : await answer.json()) as T;
}

/** The bytes of a file, sent as they are; its name and type travel in the address. */
export async function upload<T>(path: string, file: File, csrf: string): Promise<T> {
  const query = new URLSearchParams({ name: file.name, contentType: file.type });
  return read<T>(await fetch(`/api/v1/admin${path}${path.includes('?') ? '&' : '?'}${query}`, {
    method: 'POST', credentials: 'same-origin', body: file, signal: AbortSignal.timeout(120_000),
    headers: { 'content-type': 'application/octet-stream', 'x-csrf-token': csrf },
  }));
}

/** One call to the administration API. The session travels in its HttpOnly cookie. */
export async function api<T>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, options: { body?: unknown; csrf?: string; idempotencyKey?: string } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  if (options.csrf) headers['x-csrf-token'] = options.csrf;
  if (options.idempotencyKey) headers['idempotency-key'] = options.idempotencyKey;
  const answer = await fetch(`/api/v1/admin${path}`, {
    method, headers, credentials: 'same-origin', signal: AbortSignal.timeout(10_000),
    ...(options.body !== undefined && { body: JSON.stringify(options.body) }),
  });
  return read<T>(answer);
}
