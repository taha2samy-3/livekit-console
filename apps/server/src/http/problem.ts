import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { ZodError } from 'zod';
import type { Problem } from '@lkc/shared';
import { ServiceError, type ErrorKind } from '../services/errors.js';

const TITLES: Record<ErrorKind, string> = {
  validation: 'Validation failed',
  unauthenticated: 'Authentication required',
  'permission-denied': 'Permission denied',
  'not-found': 'Not found',
  conflict: 'Conflict',
  'livekit-rejected': 'LiveKit rejected the request',
  'rate-limited': 'Too many requests',
  'livekit-unavailable': 'LiveKit unavailable',
};

function problem(
  kind: ErrorKind,
  status: number,
  requestId: string,
  detail?: string,
  extra?: Partial<Problem>,
): Problem {
  return {
    type: `https://livekit-console/errors/${kind}`,
    title: TITLES[kind],
    status,
    ...(detail ? { detail } : {}),
    requestId,
    ...extra,
  };
}

/** RFC 9457 problem+json for every error (doc/09 §1). Internal details never leak on 500. */
export function errorHandler(err: FastifyError | Error, req: FastifyRequest, reply: FastifyReply) {
  let body: Problem;
  if (err instanceof ServiceError) {
    body = problem(err.kind, err.status, req.id, err.detail);
  } else if (err instanceof ZodError) {
    body = problem('validation', 400, req.id, 'Request is invalid', {
      errors: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  } else if ((err as FastifyError).statusCode === 429) {
    body = problem('rate-limited', 429, req.id);
  } else if ((err as FastifyError).statusCode && (err as FastifyError).statusCode! < 500) {
    body = problem('validation', (err as FastifyError).statusCode!, req.id, err.message);
  } else {
    req.log.error({ err }, 'unhandled error');
    body = {
      type: 'https://livekit-console/errors/internal',
      title: 'Internal error',
      status: 500,
      requestId: req.id,
    };
  }
  if (body.status >= 500 && body.status !== 500) req.log.warn({ err }, body.title);
  return reply.status(body.status).type('application/problem+json').send(body);
}
