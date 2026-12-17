import type { FastifyReply, FastifyRequest } from 'fastify';

export function problem(request: FastifyRequest, reply: FastifyReply, status: number, code: string, title: string, fieldErrors?: { path: string; message: string }[]) {
  return reply.code(status).type('application/problem+json').send({ status, code, title, requestId: request.id, ...(fieldErrors && { fieldErrors }) });
}

export function problemErrorHandler(error: { statusCode?: number }, request: FastifyRequest, reply: FastifyReply) {
  const status = error.statusCode && error.statusCode < 500 ? error.statusCode : 503;
  if (status !== 503) return problem(request, reply, status, 'invalid_request', 'Invalid request');
  request.log.error({ err: error }, 'request failed');
  return problem(request, reply, 503, 'unavailable', 'Service unavailable');
}
