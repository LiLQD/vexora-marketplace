import { Controller, Delete, Get, HttpCode, Param, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { RateLimiter } from '../../../../shared/http/rate-limiter.js';
import { ManageSessions } from '../../application/manage-sessions.js';
import type { SessionSummary } from '../../domain/session-list.js';
import type { User } from '../../domain/user.js';
import { clearSessionCookie, readSessionCookie } from './session-cookie.js';
import { CurrentUser, SessionGuard } from './session.guard.js';

const TIME_LIMIT_MS = 2_000;

@Controller('api/v1/iam/me/sessions')
@UseGuards(SessionGuard)
export class SessionListController {
  private readonly deletionsByIp = new RateLimiter(30, 60_000);

  constructor(private readonly sessions: ManageSessions) {}

  @Get()
  async list(@CurrentUser() user: User, @Req() request: Request) {
    const signal = AbortSignal.timeout(TIME_LIMIT_MS);
    const found = await this.sessions.list(user.id, readSessionCookie(request), signal);
    return { sessions: found.map(presentSession) };
  }

  @Delete(':id')
  @HttpCode(204)
  async end(
    @CurrentUser() user: User,
    @Param('id') id: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    this.countDeletion(request);
    const signal = AbortSignal.timeout(TIME_LIMIT_MS);
    const loggedOut = await this.sessions.end(user.id, readSessionCookie(request), id, signal);
    if (loggedOut) clearSessionCookie(response);
  }

  /** Keeps the session that asks. */
  @Delete()
  @HttpCode(204)
  async endOthers(@CurrentUser() user: User, @Req() request: Request): Promise<void> {
    this.countDeletion(request);
    const signal = AbortSignal.timeout(TIME_LIMIT_MS);
    await this.sessions.endOthers(user.id, readSessionCookie(request), signal);
  }

  private countDeletion(request: Request): void {
    const message = 'Too many sessions ended; retry later';
    this.deletionsByIp.enforce(request.socket.remoteAddress ?? '', message);
  }
}

const presentSession = (session: SessionSummary) => ({
  id: session.id,
  created_at: session.createdAt.toISOString(),
  last_used_at: session.lastUsedAt.toISOString(),
  expires_at: session.expiresAt.toISOString(),
  user_agent: session.userAgent,
  current: session.current,
});
