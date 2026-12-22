import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import {
  loginSchema,
  registerSchema,
  switchOrgSchema,
} from '@ks/shared';
import { env } from '../../config/env';
import { ZodValidationPipe } from '../../common/pipes/zod.pipe';
import { JwtAuthGuard } from '../../common/guards/auth.guards';
import {
  CurrentUser,
  type AuthUser,
} from '../../common/decorators/auth.decorators';
import { AuthService } from './auth.service';

const REFRESH_COOKIE = 'ks_refresh';

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('register')
  async register(
    @Body(new ZodValidationPipe(registerSchema))
    body: {
      email: string;
      password: string;
      fullName: string;
      orgName?: string;
    },
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.auth.register({
      ...body,
      userAgent: req.headers['user-agent'],
      ipAddress: req.ip,
    });
    this.setRefreshCookie(res, result.refreshToken, result.expiresAt);
    return {
      user: result.user,
      activeOrg: result.activeOrg,
      defaultWorkspace: result.defaultWorkspace,
      accessToken: result.accessToken,
    };
  }

  @Post('login')
  @HttpCode(200)
  async login(
    @Body(new ZodValidationPipe(loginSchema))
    body: { email: string; password: string },
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.auth.login({
      ...body,
      userAgent: req.headers['user-agent'],
      ipAddress: req.ip,
    });
    this.setRefreshCookie(res, result.refreshToken, result.expiresAt);
    return {
      user: result.user,
      activeOrg: result.activeOrg,
      accessToken: result.accessToken,
    };
  }

  @Post('refresh')
  @HttpCode(200)
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const raw = req.cookies?.[REFRESH_COOKIE] as string | undefined;
    if (!raw) {
      throw new UnauthorizedException({
        code: 'NO_REFRESH_COOKIE',
        message: 'Refresh cookie missing.',
      });
    }
    const tokens = await this.auth.refresh(raw);
    this.setRefreshCookie(res, tokens.refreshToken, tokens.expiresAt);
    return { accessToken: tokens.accessToken };
  }

  @Post('logout')
  @HttpCode(200)
  async logout(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const raw = req.cookies?.[REFRESH_COOKIE] as string | undefined;
    await this.auth.logout(raw);
    res.clearCookie(REFRESH_COOKIE, {
      httpOnly: true,
      sameSite: env.cookieSameSite,
      secure: env.cookieSecure,
      domain: env.cookieDomain,
      path: '/api/v1/auth',
    });
    return { ok: true };
  }

  @Post('switch-org')
  @UseGuards(JwtAuthGuard)
  @HttpCode(200)
  async switchOrg(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(switchOrgSchema)) body: { orgId: string },
  ) {
    return this.auth.switchOrg(user.id, user.email, body.orgId);
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  async me(@CurrentUser() user: AuthUser) {
    return this.auth.getMe(user.id);
  }

  private setRefreshCookie(res: Response, token: string, expiresAt: Date) {
    res.cookie(REFRESH_COOKIE, token, {
      httpOnly: true,
      sameSite: env.cookieSameSite,
      secure: env.cookieSecure,
      domain: env.cookieDomain,
      expires: expiresAt,
      path: '/api/v1/auth',
    });
  }
}
