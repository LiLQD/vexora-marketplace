import { Controller, Delete, Get, HttpCode, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AppError } from '../../../../shared/errors/app-error.js';
import { rejectCrossOrigin } from '../../../../shared/http/cross-origin.js';
import { readJsonBody } from '../../../../shared/http/json-body.js';
import { LogIn } from '../../application/log-in.js';
import { LogOut } from '../../application/log-out.js';
import { normalizeEmail, type User } from '../../domain/user.js';
import { LoginAttempts } from './login-attempts.js';
import { clearSessionCookie, readSessionCookie, setSessionCookie } from './session-cookie.js';
import { CurrentUser, SessionGuard } from './session.guard.js';
import { readUserAgent } from './user-agent.js';
import { presentUser } from './user.presenter.js';

const TIME_LIMIT_MS = 2_000;

@Controller('api/v1/iam')
export class SessionController {
  constructor(
    private readonly logIn: LogIn,
    private readonly logOut: LogOut,
    private readonly attempts: LoginAttempts,
  ) {}

  @Post('sessions')
  @HttpCode(201)
  async create(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    rejectCrossOrigin(request);
    const ip = request.socket.remoteAddress ?? '';
    this.attempts.countRequest(ip);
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
    this.attempts.countGuess(ip, email);

    const signal = AbortSignal.timeout(TIME_LIMIT_MS);
    const attempt = {
      email,
      password,
      userAgent: readUserAgent(request),
      previousSecret: readSessionCookie(request),
    };
    const { user, secret } = await this.logIn.execute(attempt, signal).catch((error: unknown) => {
      // Counted up front to bound parallel guesses, but only a refusal is a guess.
      const refused = error instanceof AppError && error.kind === 'unauthenticated';
      if (!refused) this.attempts.undoGuess(ip, email);
      throw error;
    });
    this.attempts.forgetGuesses(ip, email);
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
