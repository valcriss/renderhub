// Jobs as the administration API describes them, and what can be done with one. No React here.
export type Job = {
  id: string; application: string; applicationId: string; operationId: string; version: string; status: string;
  progress: number | null; queuePosition: number | null; blockedReason: string | null; attempt: number;
  createdAt: string; updatedAt: string; retryAt: string | null; cancelRequested: boolean; retryOf: string | null;
  error: { code: string; message: string; retryable: boolean } | null;
  outputs: { name: string; assetId: string; contentType: string; sizeBytes: number }[];
};

export type JobDetail = Job & {
  completedAt: string | null;
  parameters: unknown;
  inputs: { name: string; assetId: string; fileName: string; contentType: string; sizeBytes: number; state: string }[];
  attempts: { ordinal: number; worker: string; status: string; errorCode: string | null; startedAt: string; endedAt: string | null }[];
  retries: string[];
};

const FINISHED = ['completed', 'failed', 'cancelled'];

export const canRetry = (job: Pick<Job, 'status'>) => FINISHED.includes(job.status);
export const canCancel = (job: Pick<Job, 'status' | 'cancelRequested'>) => !FINISHED.includes(job.status) && !job.cancelRequested;

/** The address of a page of the history. Empty filters are left out. */
export function historyPath(filters: { status?: string; applicationId?: string; operationId?: string; cursor?: string }) {
  const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value) as [string, string][]);
  return `/jobs${query.size ? `?${query}` : ''}`;
}

/** Rows of the queue that match what was typed; their positions stay those of the whole queue. */
export const matching = <T extends Pick<Job, 'application' | 'operationId'>>(jobs: T[], text: string) => {
  const wanted = text.trim().toLowerCase();
  return jobs.filter((job) => `${job.application} ${job.operationId}`.toLowerCase().includes(wanted));
};
