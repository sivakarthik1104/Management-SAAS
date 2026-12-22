import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import crypto from 'node:crypto';
import {
  createOrgSchema,
  inviteMemberSchema,
  type OrgRole,
} from '@ks/shared';
import { DatabaseService } from '../../common/db/database.service';
import {
  JwtAuthGuard,
  OrgContextGuard,
  RolesGuard,
} from '../../common/guards/auth.guards';
import {
  CurrentOrgRole,
  CurrentUser,
  Roles,
  type AuthUser,
} from '../../common/decorators/auth.decorators';
import { ZodValidationPipe } from '../../common/pipes/zod.pipe';
import { AuditService } from '../audit/audit.service';

@Controller()
@UseGuards(JwtAuthGuard)
export class OrgsController {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  @Get('orgs')
  async listOrgs(@CurrentUser() user: AuthUser) {
    const res = await this.db.query(
      `SELECT o.id, o.name, o.slug, m.role, o.created_at AS "createdAt"
       FROM org_members m
       JOIN organizations o ON o.id = m.org_id
       WHERE m.user_id = $1
       ORDER BY o.created_at ASC`,
      [user.id],
    );
    return { data: res.rows };
  }

  @Post('orgs')
  async createOrg(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(createOrgSchema)) body: { name: string },
  ) {
    const slug = `${body.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40)}-${crypto.randomBytes(3).toString('hex')}`;
    return this.db.withTransaction(async (client) => {
      const orgRes = await client.query<{ id: string; name: string; slug: string }>(
        `INSERT INTO organizations (name, slug, created_by)
         VALUES ($1, $2, $3)
         RETURNING id, name, slug`,
        [body.name, slug, user.id],
      );
      const org = orgRes.rows[0];
      await client.query(
        `INSERT INTO org_members (org_id, user_id, role) VALUES ($1, $2, 'owner')`,
        [org.id, user.id],
      );
      await client.query(
        `INSERT INTO subscriptions (org_id, plan_id, status) VALUES ($1, 'free', 'active')`,
        [org.id],
      );
      await client.query("SELECT set_config('app.org_id', $1, true)", [org.id]);
      await client.query(
        `INSERT INTO workspaces (org_id, name, slug, description, created_by)
         VALUES ($1, 'General', 'general', 'Default workspace', $2)`,
        [org.id, user.id],
      );
      return { ...org, role: 'owner' };
    });
  }

  @Get('orgs/:orgId/members')
  @UseGuards(OrgContextGuard)
  async listMembers(@Param('orgId') orgId: string) {
    const res = await this.db.query(
      `SELECT u.id, u.email, u.full_name AS "fullName", m.role, m.created_at AS "joinedAt"
       FROM org_members m
       JOIN users u ON u.id = m.user_id
       WHERE m.org_id = $1
       ORDER BY m.created_at ASC`,
      [orgId],
    );
    return { data: res.rows };
  }

  @Patch('orgs/:orgId/members/:userId')
  @UseGuards(OrgContextGuard, RolesGuard)
  @Roles('admin')
  async updateMemberRole(
    @Param('orgId') orgId: string,
    @Param('userId') targetUserId: string,
    @Body() body: { role: OrgRole },
    @CurrentOrgRole() actorRole: OrgRole,
    @CurrentUser() actor: AuthUser,
  ) {
    if (!['admin', 'member', 'viewer'].includes(body.role)) {
      throw new BadRequestException('Invalid role value.');
    }
    const existing = await this.db.query<{ role: OrgRole }>(
      `SELECT role FROM org_members WHERE org_id = $1 AND user_id = $2`,
      [orgId, targetUserId],
    );
    if (existing.rowCount === 0) throw new NotFoundException('Member not found.');
    if (existing.rows[0].role === 'owner' && actorRole !== 'owner') {
      throw new ForbiddenException('Only an owner can modify another owner.');
    }
    await this.db.query(
      `UPDATE org_members SET role = $1 WHERE org_id = $2 AND user_id = $3`,
      [body.role, orgId, targetUserId],
    );
    await this.audit.log({
      orgId,
      actorId: actor.id,
      action: 'member.role_changed',
      targetType: 'user',
      targetId: targetUserId,
      metadata: { role: body.role },
    });
    return { ok: true };
  }

  @Delete('orgs/:orgId/members/:userId')
  @UseGuards(OrgContextGuard, RolesGuard)
  @Roles('admin')
  async removeMember(
    @Param('orgId') orgId: string,
    @Param('userId') targetUserId: string,
    @CurrentOrgRole() actorRole: OrgRole,
    @CurrentUser() actor: AuthUser,
  ) {
    const existing = await this.db.query<{ role: OrgRole }>(
      `SELECT role FROM org_members WHERE org_id = $1 AND user_id = $2`,
      [orgId, targetUserId],
    );
    if (existing.rowCount === 0) throw new NotFoundException('Member not found.');
    if (existing.rows[0].role === 'owner' && actorRole !== 'owner') {
      throw new ForbiddenException('Only an owner can remove an owner.');
    }
    await this.db.query(
      `DELETE FROM org_members WHERE org_id = $1 AND user_id = $2`,
      [orgId, targetUserId],
    );
    await this.audit.log({
      orgId,
      actorId: actor.id,
      action: 'member.removed',
      targetType: 'user',
      targetId: targetUserId,
    });
    return { ok: true };
  }

  @Post('orgs/:orgId/invitations')
  @UseGuards(OrgContextGuard, RolesGuard)
  @Roles('admin')
  async invite(
    @Param('orgId') orgId: string,
    @CurrentUser() actor: AuthUser,
    @Body(new ZodValidationPipe(inviteMemberSchema))
    body: { email: string; role: 'admin' | 'member' | 'viewer' },
  ) {
    const rawToken = crypto.randomBytes(24).toString('base64url');
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    await this.db.query(
      `INSERT INTO org_invitations (org_id, email, role, token_hash, invited_by, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [orgId, body.email, body.role, tokenHash, actor.id, expiresAt],
    );

    await this.audit.log({
      orgId,
      actorId: actor.id,
      action: 'member.invited',
      targetType: 'invitation',
      metadata: { email: body.email, role: body.role },
    });

    // In production, deliver via email provider; return token here for dev testing.
    return { inviteToken: rawToken, expiresAt };
  }

  @Post('invitations/:token/accept')
  async acceptInvite(
    @Param('token') token: string,
    @CurrentUser() user: AuthUser,
  ) {
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const res = await this.db.query<{
      id: string;
      org_id: string;
      role: OrgRole;
      expires_at: Date;
      accepted_at: Date | null;
    }>(
      `SELECT id, org_id, role, expires_at, accepted_at
       FROM org_invitations WHERE token_hash = $1`,
      [tokenHash],
    );
    const inv = res.rows[0];
    if (!inv || inv.accepted_at || new Date(inv.expires_at).getTime() < Date.now()) {
      throw new NotFoundException('Invitation is invalid or expired.');
    }

    await this.db.withTransaction(async (client) => {
      await client.query(
        `INSERT INTO org_members (org_id, user_id, role)
         VALUES ($1, $2, $3)
         ON CONFLICT (org_id, user_id) DO NOTHING`,
        [inv.org_id, user.id, inv.role],
      );
      await client.query(
        `UPDATE org_invitations SET accepted_at = now() WHERE id = $1`,
        [inv.id],
      );
    });
    return { ok: true, orgId: inv.org_id, role: inv.role };
  }
}
