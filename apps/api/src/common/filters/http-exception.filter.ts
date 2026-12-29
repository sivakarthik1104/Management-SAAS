import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import crypto from 'node:crypto';
import type { ApiErrorEnvelope } from '@ks/shared';

@Catch()
export class NormalizedExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request>();

    const requestId =
      (req.headers['x-request-id'] as string | undefined) ??
      `req_${crypto.randomUUID()}`;

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let code = 'INTERNAL_ERROR';
    let message = 'An unexpected error occurred.';
    let details: Record<string, unknown> | undefined;

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const response = exception.getResponse();
      if (typeof response === 'string') {
        message = response;
        code = this.statusToCode(status);
      } else if (response && typeof response === 'object') {
        const body = response as Record<string, unknown>;
        code =
          typeof body.code === 'string' ? body.code : this.statusToCode(status);
        message =
          typeof body.message === 'string'
            ? body.message
            : Array.isArray(body.message)
              ? body.message.join('; ')
              : message;
        if (body.details && typeof body.details === 'object') {
          details = body.details as Record<string, unknown>;
        }
      }
    } else if (exception instanceof Error) {
      console.error(
        `[API ERROR] ${req.method} ${req.originalUrl} (${requestId}):`,
        exception.message,
      );
      message =
        process.env.NODE_ENV === 'production'
          ? 'Internal server error'
          : exception.message;
    }

    const payload: ApiErrorEnvelope = {
      error: {
        code,
        message,
        requestId,
        ...(details ? { details } : {}),
      },
    };

    if (!res.headersSent) {
      res.status(status).json(payload);
    }
  }

  private statusToCode(status: number): string {
    switch (status) {
      case 400:
        return 'BAD_REQUEST';
      case 401:
        return 'UNAUTHORIZED';
      case 402:
        return 'QUOTA_EXCEEDED';
      case 403:
        return 'FORBIDDEN';
      case 404:
        return 'NOT_FOUND';
      case 409:
        return 'CONFLICT';
      case 429:
        return 'RATE_LIMITED';
      default:
        return 'INTERNAL_ERROR';
    }
  }
}
