import { createHash } from 'node:crypto';
import { Controller, Delete, Get, HttpCode, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AppError } from '../../../../shared/errors/app-error.js';
import { rejectCrossOrigin } from '../../../../shared/http/cross-origin.js';
import { readJsonBody } from '../../../../shared/http/json-body.js';
import { RateLimiter } from '../../../../shared/http/rate-limiter.js';
import { LogIn } from '../../application/log-in.js';
import { LogOut } from '../../application/log-out.js';
import { normalizeEmail, type User } from '../../domain/user.js';
import { clearSessionCookie, readSessionCookie, setSessionCookie } from './session-cookie.js';
import { CurrentUser, SessionGuard } from './session.guard.js';
import { presentUser } from './user.presenter.js';

const TIME_LIMIT_MS = 2_000;

@Controller('api/v1/iam')
export class SessionController {
  private readonly attemptsByIp = new RateLimiter(10, 60_000);
  // Per address and email together: a limit per email alone would let anyone
  // lock its owner out.
  private readonly attemptsByIpAndEmail = new RateLimiter(5, 15 * 60_000);

  constructor(
    private readonly logIn: LogIn,
    private readonly logOut: LogOut,
  ) {}

  @Post('sessions')
  @HttpCode(201)
  async create(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    rejectCrossOrigin(request);
    const ip = request.socket.remoteAddress ?? '';
    limit(this.attemptsByIp, ip);
    const input = await readJsonBody(request, {
      fields: ['email', 'password'],
      limit: 4096,
      expected: 'Expected one JSON object with string email and password fields',
    });
    const email = normalizeEmail(input.email ?? '');
    const password = input.password ?? '';
    const fields = {
      ...(email === '' && { email: 'is required' }),
      ...(password === '' && { password: 'is required' }),
    };
    if (Object.keys(fields).length > 0) {
      throw new AppError('validation', 'validation_failed', 'Invalid login fields', { fields });
    }
    // Hashed, so the limiter's memory holds no email addresses.
    const key = createHash('sha256').update(`${ip}\0${email}`).digest('base64');
    limit(this.attemptsByIpAndEmail, key);

    const signal = AbortSignal.timeout(TIME_LIMIT_MS);
    const previous = readSessionCookie(request);
    const { user, secret } = await this.logIn
      .execute(email, password, signal, previous)
      .catch((error: unknown) => {
        // Counted up front to bound parallel guesses, but only a refusal is a guess.
        const refused = error instanceof AppError && error.kind === 'unauthenticated';
        if (!refused) this.attemptsByIpAndEmail.undo(key);
        throw error;
      });
    this.attemptsByIpAndEmail.reset(key);
    setSessionCookie(response, secret);
    return presentUser(user);
  }

  /** Also succeeds without a live session, so a client can always end up logged out. */
  @Delete('sessions/current')
  @HttpCode(204)
  async remove(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    rejectCrossOrigin(request);
    await this.logOut.execute(readSessionCookie(request), AbortSignal.timeout(TIME_LIMIT_MS));
    clearSessionCookie(response);
  }

  @Get('me')
  @UseGuards(SessionGuard)
  me(@CurrentUser() user: User) {
    return presentUser(user);
  }
}

function limit(limiter: RateLimiter, key: string): void {
  if (limiter.allow(key)) return;
  throw new AppError('throttled', 'rate_limited', 'Too many login attempts; retry later');
}
