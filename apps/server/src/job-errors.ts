// Error categories of docs/17. The server decides what may be retried, and the
// client only ever reads these messages: what a worker says can carry local paths.
export const JOB_ERRORS = {
  VALIDATION_ERROR: { retryable: false, message: 'The provider refused the request' },
  PROVIDER_UNAVAILABLE: { retryable: true, message: 'The provider was unavailable' },
  MODEL_MISSING: { retryable: false, message: 'A required model is missing' },
  MODEL_INTEGRITY: { retryable: false, message: 'A required model is damaged' },
  RESOURCE_EXHAUSTED: { retryable: true, message: 'The worker lacked memory or disk space' },
  WORKER_UNAVAILABLE: { retryable: true, message: 'The worker had to stop the execution' },
  PROVIDER_CRASH: { retryable: true, message: 'The provider stopped unexpectedly' },
  EXECUTION_TIMEOUT: { retryable: true, message: 'The execution exceeded its time limit' },
  TRANSFER_ERROR: { retryable: true, message: 'A file transfer failed' },
  LEASE_EXPIRED: { retryable: true, message: 'The worker was lost' },
  CANCELLED: { retryable: false, message: 'The execution was stopped on the worker' },
  EXTERNAL_RATE_LIMIT: { retryable: true, message: 'An external service limited the requests' },
  EXTERNAL_AUTH: { retryable: false, message: 'An external service refused its credentials' },
  INTERNAL_ERROR: { retryable: true, message: 'The execution failed' },
} as const;

export type JobErrorCode = keyof typeof JOB_ERRORS;

export const MAX_ATTEMPTS = 3;
const BASE_DELAY_MS = 30_000;
const MAX_DELAY_MS = 600_000;

/** Exponential delay before the next attempt, spread by up to 20 % either way. */
export function retryDelayMs(failedAttempts: number, random = Math.random()) {
  return Math.round(Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** (failedAttempts - 1)) * (0.8 + 0.4 * random));
}
