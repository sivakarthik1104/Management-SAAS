export type OrgRole = 'owner' | 'admin' | 'member' | 'viewer';
export type WorkspaceRole = 'editor' | 'viewer';

export const ORG_ROLE_RANK: Record<OrgRole, number> = {
  viewer: 1,
  member: 2,
  admin: 3,
  owner: 4,
};

export function hasMinRole(actual: OrgRole, required: OrgRole): boolean {
  return ORG_ROLE_RANK[actual] >= ORG_ROLE_RANK[required];
}

export type DocumentStatus =
  | 'pending_upload'
  | 'queued'
  | 'processing'
  | 'ready'
  | 'failed';

export const ALLOWED_UPLOAD_MIME_TYPES = [
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/plain',
  'text/markdown',
] as const;

export type AllowedMimeType = (typeof ALLOWED_UPLOAD_MIME_TYPES)[number];
