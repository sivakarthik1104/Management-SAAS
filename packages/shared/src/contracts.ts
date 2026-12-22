import { z } from 'zod';
import { ALLOWED_UPLOAD_MIME_TYPES } from './roles';

export const registerSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8).max(128),
  fullName: z.string().min(2).max(100),
  orgName: z.string().min(2).max(100).optional(),
});

export const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

export const switchOrgSchema = z.object({
  orgId: z.string().uuid(),
});

export const createOrgSchema = z.object({
  name: z.string().min(2).max(100),
});

export const inviteMemberSchema = z.object({
  email: z.string().email(),
  role: z.enum(['admin', 'member', 'viewer']).default('member'),
});

export const createWorkspaceSchema = z.object({
  name: z.string().min(2).max(100),
  description: z.string().max(500).optional(),
  isPrivate: z.boolean().optional().default(false),
});

export const presignUploadSchema = z.object({
  fileName: z.string().min(1).max(255),
  mimeType: z.enum(ALLOWED_UPLOAD_MIME_TYPES),
  sizeBytes: z.number().int().positive(),
  title: z.string().min(1).max(200).optional(),
});

export const createConversationSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  documentFilterIds: z.array(z.string().uuid()).optional(),
});

export const sendMessageSchema = z.object({
  content: z.string().min(1).max(8000),
  documentFilterIds: z.array(z.string().uuid()).optional(),
});

export const createShareSchema = z.object({
  scope: z.enum(['org', 'public_link']).default('public_link'),
  expiresInDays: z.number().int().min(1).max(365).optional(),
});

export interface ApiErrorEnvelope {
  error: {
    code: string;
    message: string;
    requestId: string;
    details?: Record<string, unknown>;
  };
}
