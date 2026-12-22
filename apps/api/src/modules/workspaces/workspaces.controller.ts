import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import crypto from 'node:crypto';
import {
  createWorkspaceSchema,
  hasMinRole,
  type OrgRole,
  type WorkspaceRole,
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

@Controller('orgs/:orgId/workspaces')
@UseGuards(JwtAuthGuard, OrgContextGuard)
export class WorkspacesController {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  async list(
    @Param('orgId') orgId: string,
    @CurrentUser() user: AuthUser,
    @CurrentOrgRole() role: OrgRole,
  ) {
    const rows = await this.db.withTenant(orgId, async (client) => {
      const sql = hasMinRole(role, 'admin')
        ? `SELECT w.id, w.name, w.slug, w.description, w.is_private AS "isPrivate",
                  w.created_at AS "createdAt",
                  (SELECT COUNT(*)::int FROM documents d WHERE d.workspace_id = w.id) AS "documentCount"
           FROM workspaces w WHERE w.org_id = $1 ORDER BY w.created_at ASC`
        : `SELECT w.id, w.name, w.slug, w.description, w.is_private AS "isPrivate",
                  w.created_at AS "createdAt",
                  (SELECT COUNT(*)::int FROM documents d WHERE d.workspace_id = w.id) AS "documentCount"
           FROM workspaces w
           LEFT JOIN workspace_members wm ON wm.workspace_id = w.id AND wm.user_id = $2
           WHERE w.org_id = $1 AND (w.is_private = FALSE OR wm.user_id IS NOT NULL)
           ORDER BY w.created_at ASC`;
      const res = await client.query(
        sql,
        hasMinRole(role, 'admin') ? [orgId] : [orgId, user.id],
      );
      return res.rows;
    });
    return { data: rows };
  }

  @Post()
  @UseGuards(RolesGuard)
  @Roles('admin')
  async create(
    @Param('orgId') orgId: string,
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(createWorkspaceSchema))
    body: { name: string; description?: string; isPrivate?: boolean },
  ) {
    const slug = `${body.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40)}-${crypto.randomBytes(2).toString('hex')}`;
    const ws = await this.db.withTenant(orgId, async (client) => {
      const res = await client.query(
        `INSERT INTO workspaces (org_id, name, slug, description, is_private, created_by)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, name, slug, description, is_private AS "isPrivate",
                   created_at AS "createdAt", 0::int AS "documentCount"`,
        [
          orgId,
          body.name,
          slug,
          body.description ?? null,
          Boolean(body.isPrivate),
          user.id,
        ],
      );
      if (body.isPrivate) {
        await client.query(
          `INSERT INTO workspace_members (workspace_id, user_id, org_id, role)
           VALUES ($1, $2, $3, 'editor')`,
          [res.rows[0].id, user.id, orgId],
        );
      }
      return res.rows[0];
    });
    await this.audit.log({
      orgId,
      actorId: user.id,
      action: 'workspace.created',
      targetType: 'workspace',
      targetId: ws.id,
      metadata: { name: ws.name },
    });
    return ws;
  }

  @Patch(':wsId')
  @UseGuards(RolesGuard)
  @Roles('admin')
  async update(
    @Param('orgId') orgId: string,
    @Param('wsId') wsId: string,
    @Body() body: { name?: string; description?: string; isPrivate?: boolean },
  ) {
    const ws = await this.db.withTenant(orgId, async (client) => {
      const res = await client.query(
        `UPDATE workspaces
         SET name = COALESCE($1, name),
             description = COALESCE($2, description),
             is_private = COALESCE($3, is_private)
         WHERE id = $4 AND org_id = $5
         RETURNING id, name, slug, description, is_private AS "isPrivate"`,
        [body.name?.trim() || null, body.description ?? null, body.isPrivate ?? null, wsId, orgId],
      );
      return res.rows[0] ?? null;
    });
    return ws;
  }

  @Get(':wsId/members')
  @UseGuards(RolesGuard)
  @Roles('admin')
  async listMembers(@Param('orgId') orgId: string, @Param('wsId') wsId: string) {
    const rows = await this.db.withTenant(orgId, async (client) => {
      const res = await client.query(
        `SELECT wm.user_id AS "userId", wm.role, u.email, u.full_name AS "fullName"
         FROM workspace_members wm
         JOIN users u ON u.id = wm.user_id
         WHERE wm.workspace_id = $1 AND wm.org_id = $2`,
        [wsId, orgId],
      );
      return res.rows;
    });
    return { data: rows };
  }

  @Post(':wsId/members')
  @UseGuards(RolesGuard)
  @Roles('admin')
  async addMember(
    @Param('orgId') orgId: string,
    @Param('wsId') wsId: string,
    @Body() body: { userId: string; role?: WorkspaceRole },
  ) {
    const role: WorkspaceRole = body.role === 'viewer' ? 'viewer' : 'editor';
    if (!body.userId) throw new BadRequestException('userId is required.');
    await this.db.withTenant(orgId, async (client) => {
      await client.query(
        `INSERT INTO workspace_members (workspace_id, user_id, org_id, role)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = EXCLUDED.role`,
        [wsId, body.userId, orgId, role],
      );
    });
    return { ok: true };
  }

  @Delete(':wsId/members/:userId')
  @UseGuards(RolesGuard)
  @Roles('admin')
  async removeMember(
    @Param('orgId') orgId: string,
    @Param('wsId') wsId: string,
    @Param('userId') userId: string,
  ) {
    await this.db.withTenant(orgId, async (client) => {
      await client.query(
        `DELETE FROM workspace_members
         WHERE workspace_id = $1 AND user_id = $2 AND org_id = $3`,
        [wsId, userId, orgId],
      );
    });
    return { ok: true };
  }

  @Delete(':wsId')
  @UseGuards(RolesGuard)
  @Roles('admin')
  async remove(
    @Param('orgId') orgId: string,
    @Param('wsId') wsId: string,
    @CurrentUser() user: AuthUser,
  ) {
    await this.db.withTenant(orgId, async (client) => {
      await client.query(
        `DELETE FROM workspaces WHERE id = $1 AND org_id = $2`,
        [wsId, orgId],
      );
    });
    await this.audit.log({
      orgId,
      actorId: user.id,
      action: 'workspace.deleted',
      targetType: 'workspace',
      targetId: wsId,
    });
    return { ok: true };
  }
}
