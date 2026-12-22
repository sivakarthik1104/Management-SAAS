import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import jwt from 'jsonwebtoken';
import { hasMinRole, type OrgRole } from '@ks/shared';
import { env } from '../../config/env';
import { DatabaseService } from '../db/database.service';
import { ROLES_KEY, type AuthUser } from '../decorators/auth.decorators';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class JwtAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest();
    const authHeader = req.headers.authorization as string | undefined;
    let token: string | undefined;

    if (authHeader?.startsWith('Bearer ')) {
      token = authHeader.slice(7).trim();
    } else if (req.cookies?.ks_access) {
      token = req.cookies.ks_access;
    }

    if (!token) {
      throw new UnauthorizedException({
        code: 'UNAUTHORIZED',
        message: 'Authentication token is required.',
      });
    }

    try {
      const payload = jwt.verify(token, env.jwtAccessSecret) as {
        sub: string;
        email: string;
        orgId?: string | null;
        role?: OrgRole | null;
      };
      req.user = {
        id: payload.sub,
        email: payload.email,
        activeOrgId: payload.orgId ?? null,
        role: payload.role ?? null,
      } satisfies AuthUser;
      return true;
    } catch {
      throw new UnauthorizedException({
        code: 'TOKEN_INVALID',
        message: 'Authentication token is invalid or expired.',
      });
    }
  }
}

@Injectable()
export class OrgContextGuard implements CanActivate {
  constructor(private readonly db: DatabaseService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest();
    const user = req.user as AuthUser | undefined;
    const orgId = req.params.orgId as string | undefined;

    if (!user) throw new UnauthorizedException();
    if (!orgId || !UUID_RE.test(orgId)) {
      throw new NotFoundException('Organization not found.');
    }

    const result = await this.db.query<{ role: OrgRole }>(
      `SELECT role FROM org_members WHERE org_id = $1 AND user_id = $2`,
      [orgId, user.id],
    );
    if (result.rowCount === 0) {
      throw new ForbiddenException({
        code: 'ORG_ACCESS_DENIED',
        message: 'You do not have access to this organization.',
      });
    }

    req.orgId = orgId;
    req.orgRole = result.rows[0].role;
    return true;
  }
}

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<OrgRole[] | undefined>(
      ROLES_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!required || required.length === 0) return true;

    const req = context.switchToHttp().getRequest();
    const role = req.orgRole as OrgRole | undefined;
    if (!role) {
      throw new ForbiddenException('Organization role context missing.');
    }

    const allowed = required.some((r) => hasMinRole(role, r));
    if (!allowed) {
      throw new ForbiddenException({
        code: 'INSUFFICIENT_ROLE',
        message: `Requires one of roles: ${required.join(', ')}.`,
      });
    }
    return true;
  }
}

@Injectable()
export class WorkspaceAccessGuard implements CanActivate {
  constructor(private readonly db: DatabaseService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest();
    const user = req.user as AuthUser | undefined;
    const orgId = req.orgId as string | undefined;
    const orgRole = req.orgRole as OrgRole | undefined;
    const workspaceId = (req.params.wsId ?? req.params.workspaceId) as
      | string
      | undefined;

    if (!user || !orgId || !orgRole) throw new UnauthorizedException();
    if (!workspaceId || !UUID_RE.test(workspaceId)) {
      throw new NotFoundException('Workspace not found.');
    }

    const ws = await this.db.withTenant(orgId, async (client) => {
      const res = await client.query<{
        id: string;
        is_private: boolean;
      }>(`SELECT id, is_private FROM workspaces WHERE id = $1 AND org_id = $2`, [
        workspaceId,
        orgId,
      ]);
      if (res.rowCount === 0) return null;
      const workspace = res.rows[0];
      if (!workspace.is_private || hasMinRole(orgRole, 'admin')) {
        return workspace;
      }
      const member = await client.query(
        `SELECT 1 FROM workspace_members WHERE workspace_id = $1 AND user_id = $2`,
        [workspaceId, user.id],
      );
      if (member.rowCount === 0) {
        throw new ForbiddenException({
          code: 'WORKSPACE_ACCESS_DENIED',
          message: 'You do not have access to this private workspace.',
        });
      }
      return workspace;
    });

    if (!ws) {
      throw new NotFoundException('Workspace not found.');
    }
    req.workspaceId = ws.id;
    return true;
  }
}
