import {
  ConflictException,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import argon2 from 'argon2';
import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';
import type { OrgRole } from '@ks/shared';
import { DatabaseService } from '../../common/db/database.service';
import { env } from '../../config/env';

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  expiresAt: Date;
}

function slugify(input: string): string {
  const base = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return base || 'org';
}

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

@Injectable()
export class AuthService {
  constructor(private readonly db: DatabaseService) {}

  async register(input: {
    email: string;
    password: string;
    fullName: string;
    orgName?: string;
    userAgent?: string;
    ipAddress?: string;
  }) {
    const existing = await this.db.query(
      `SELECT id FROM users WHERE email = $1`,
      [input.email],
    );
    if (existing.rowCount && existing.rowCount > 0) {
      throw new ConflictException({
        code: 'EMAIL_EXISTS',
        message: 'An account with this email already exists.',
      });
    }

    const passwordHash = await argon2.hash(input.password, {
      type: argon2.argon2id,
    });

    const orgDisplayName = input.orgName?.trim() || `${input.fullName}'s Team`;
    const orgSlug = `${slugify(orgDisplayName)}-${crypto.randomBytes(3).toString('hex')}`;

    const created = await this.db.withTransaction(async (client) => {
      const userRes = await client.query<{
        id: string;
        email: string;
        full_name: string;
      }>(
        `INSERT INTO users (email, password_hash, full_name)
         VALUES ($1, $2, $3)
         RETURNING id, email, full_name`,
        [input.email, passwordHash, input.fullName],
      );
      const user = userRes.rows[0];

      const orgRes = await client.query<{
        id: string;
        name: string;
        slug: string;
      }>(
        `INSERT INTO organizations (name, slug, created_by)
         VALUES ($1, $2, $3)
         RETURNING id, name, slug`,
        [orgDisplayName, orgSlug, user.id],
      );
      const org = orgRes.rows[0];

      await client.query(
        `INSERT INTO org_members (org_id, user_id, role)
         VALUES ($1, $2, 'owner')`,
        [org.id, user.id],
      );

      await client.query(
        `INSERT INTO subscriptions (org_id, plan_id, status)
         VALUES ($1, 'free', 'active')`,
        [org.id],
      );

      // Set RLS scope to seed default workspace inside the same transaction
      await client.query("SELECT set_config('app.org_id', $1, true)", [org.id]);
      const wsRes = await client.query<{
        id: string;
        name: string;
        slug: string;
      }>(
        `INSERT INTO workspaces (org_id, name, slug, description, is_private, created_by)
         VALUES ($1, 'General', 'general', 'Default team knowledge workspace', FALSE, $2)
         RETURNING id, name, slug`,
        [org.id, user.id],
      );

      return { user, org, workspace: wsRes.rows[0] };
    });

    const tokens = await this.issueSessionTokens({
      userId: created.user.id,
      email: created.user.email,
      orgId: created.org.id,
      role: 'owner',
      userAgent: input.userAgent,
      ipAddress: input.ipAddress,
    });

    return {
      user: {
        id: created.user.id,
        email: created.user.email,
        fullName: created.user.full_name,
      },
      activeOrg: { ...created.org, role: 'owner' as OrgRole },
      defaultWorkspace: created.workspace,
      ...tokens,
    };
  }

  async login(input: {
    email: string;
    password: string;
    userAgent?: string;
    ipAddress?: string;
  }) {
    const userRes = await this.db.query<{
      id: string;
      email: string;
      full_name: string;
      password_hash: string | null;
    }>(
      `SELECT id, email, full_name, password_hash FROM users WHERE email = $1`,
      [input.email],
    );
    const user = userRes.rows[0];
    if (!user?.password_hash) {
      throw new UnauthorizedException({
        code: 'INVALID_CREDENTIALS',
        message: 'Invalid email or password.',
      });
    }

    const valid = await argon2.verify(user.password_hash, input.password);
    if (!valid) {
      throw new UnauthorizedException({
        code: 'INVALID_CREDENTIALS',
        message: 'Invalid email or password.',
      });
    }

    const orgRes = await this.db.query<{
      id: string;
      name: string;
      slug: string;
      role: OrgRole;
    }>(
      `SELECT o.id, o.name, o.slug, m.role
       FROM org_members m
       JOIN organizations o ON o.id = m.org_id
       WHERE m.user_id = $1
       ORDER BY m.created_at ASC
       LIMIT 1`,
      [user.id],
    );
    const activeOrg = orgRes.rows[0] ?? null;

    const tokens = await this.issueSessionTokens({
      userId: user.id,
      email: user.email,
      orgId: activeOrg?.id ?? null,
      role: activeOrg?.role ?? null,
      userAgent: input.userAgent,
      ipAddress: input.ipAddress,
    });

    return {
      user: { id: user.id, email: user.email, fullName: user.full_name },
      activeOrg,
      ...tokens,
    };
  }

  async refresh(rawRefreshToken: string): Promise<TokenPair> {
    const hash = sha256(rawRefreshToken);
    const res = await this.db.query<{
      id: string;
      user_id: string;
      family_id: string;
      active_org_id: string | null;
      expires_at: Date;
      revoked_at: Date | null;
      email: string;
    }>(
      `SELECT s.id, s.user_id, s.family_id, s.active_org_id, s.expires_at, s.revoked_at, u.email
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.refresh_token_hash = $1`,
      [hash],
    );
    const session = res.rows[0];
    if (!session) {
      throw new UnauthorizedException({
        code: 'SESSION_INVALID',
        message: 'Refresh token is invalid.',
      });
    }

    // Reuse detection: revoke entire token family if a revoked token is replayed.
    if (session.revoked_at) {
      await this.db.query(
        `UPDATE sessions SET revoked_at = now() WHERE family_id = $1 AND revoked_at IS NULL`,
        [session.family_id],
      );
      throw new UnauthorizedException({
        code: 'TOKEN_REUSED',
        message: 'Refresh token reuse detected. Please log in again.',
      });
    }

    if (new Date(session.expires_at).getTime() < Date.now()) {
      throw new UnauthorizedException({
        code: 'SESSION_EXPIRED',
        message: 'Session has expired. Please log in again.',
      });
    }

    let role: OrgRole | null = null;
    if (session.active_org_id) {
      const memberRes = await this.db.query<{ role: OrgRole }>(
        `SELECT role FROM org_members WHERE org_id = $1 AND user_id = $2`,
        [session.active_org_id, session.user_id],
      );
      role = memberRes.rows[0]?.role ?? null;
    }

    await this.db.query(
      `UPDATE sessions SET revoked_at = now() WHERE id = $1`,
      [session.id],
    );

    return this.issueSessionTokens({
      userId: session.user_id,
      email: session.email,
      orgId: session.active_org_id,
      role,
      familyId: session.family_id,
    });
  }

  async logout(rawRefreshToken: string | undefined): Promise<void> {
    if (!rawRefreshToken) return;
    await this.db.query(
      `UPDATE sessions SET revoked_at = now() WHERE refresh_token_hash = $1 AND revoked_at IS NULL`,
      [sha256(rawRefreshToken)],
    );
  }

  async switchOrg(userId: string, email: string, orgId: string) {
    const member = await this.db.query<{
      role: OrgRole;
      name: string;
      slug: string;
    }>(
      `SELECT m.role, o.name, o.slug
       FROM org_members m
       JOIN organizations o ON o.id = m.org_id
       WHERE m.org_id = $1 AND m.user_id = $2`,
      [orgId, userId],
    );
    if (member.rowCount === 0) {
      throw new ForbiddenException({
        code: 'ORG_ACCESS_DENIED',
        message: 'You are not a member of that organization.',
      });
    }
    const row = member.rows[0];
    const accessToken = this.signAccessToken(userId, email, orgId, row.role);
    return {
      accessToken,
      activeOrg: { id: orgId, name: row.name, slug: row.slug, role: row.role },
    };
  }

  async getMe(userId: string) {
    const userRes = await this.db.query<{
      id: string;
      email: string;
      full_name: string;
      avatar_url: string | null;
    }>(
      `SELECT id, email, full_name, avatar_url FROM users WHERE id = $1`,
      [userId],
    );
    const orgsRes = await this.db.query<{
      id: string;
      name: string;
      slug: string;
      role: OrgRole;
    }>(
      `SELECT o.id, o.name, o.slug, m.role
       FROM org_members m
       JOIN organizations o ON o.id = m.org_id
       WHERE m.user_id = $1
       ORDER BY o.created_at ASC`,
      [userId],
    );
    const user = userRes.rows[0];
    return {
      user: user
        ? {
            id: user.id,
            email: user.email,
            fullName: user.full_name,
            avatarUrl: user.avatar_url,
          }
        : null,
      organizations: orgsRes.rows,
    };
  }

  private signAccessToken(
    userId: string,
    email: string,
    orgId: string | null,
    role: OrgRole | null,
  ): string {
    return jwt.sign(
      { sub: userId, email, orgId, role },
      env.jwtAccessSecret,
      { expiresIn: env.jwtAccessTtl as jwt.SignOptions['expiresIn'] },
    );
  }

  private async issueSessionTokens(params: {
    userId: string;
    email: string;
    orgId: string | null;
    role: OrgRole | null;
    familyId?: string;
    userAgent?: string;
    ipAddress?: string;
  }): Promise<TokenPair> {
    const refreshToken = crypto.randomBytes(32).toString('base64url');
    const expiresAt = new Date(
      Date.now() + env.refreshTokenTtlDays * 24 * 60 * 60 * 1000,
    );
    await this.db.query(
      `INSERT INTO sessions (user_id, refresh_token_hash, family_id, active_org_id, user_agent, ip_address, expires_at)
       VALUES ($1, $2, COALESCE($3::uuid, gen_random_uuid()), $4, $5, $6, $7)`,
      [
        params.userId,
        sha256(refreshToken),
        params.familyId ?? null,
        params.orgId,
        params.userAgent ?? null,
        params.ipAddress ?? null,
        expiresAt,
      ],
    );
    const accessToken = this.signAccessToken(
      params.userId,
      params.email,
      params.orgId,
      params.role,
    );
    return { accessToken, refreshToken, expiresAt };
  }
}
