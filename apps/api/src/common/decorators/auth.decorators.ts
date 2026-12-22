import {
  createParamDecorator,
  ExecutionContext,
  SetMetadata,
} from '@nestjs/common';
import type { OrgRole } from '@ks/shared';

export interface AuthUser {
  id: string;
  email: string;
  activeOrgId: string | null;
  role: OrgRole | null;
}

export const ROLES_KEY = 'ks_required_roles';
export const Roles = (...roles: OrgRole[]) => SetMetadata(ROLES_KEY, roles);

export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthUser => {
    const req = ctx.switchToHttp().getRequest();
    return req.user as AuthUser;
  },
);

export const CurrentOrgRole = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): OrgRole => {
    const req = ctx.switchToHttp().getRequest();
    return req.orgRole as OrgRole;
  },
);
