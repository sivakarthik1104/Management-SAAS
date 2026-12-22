import type { DocumentStatus } from './roles';

/** Redis Streams envelope produced by NestJS and consumed by Python ingest-worker. */
export interface IngestJobEnvelope {
  jobId: string;
  documentId: string;
  orgId: string;
  workspaceId: string;
  uploadedBy: string;
  storageKey: string;
  mimeType: string;
  originalName: string;
  attempt: number;
  enqueuedAt: string;
}

/** Redis Pub/Sub payload broadcast on doc:events:{orgId}. */
export interface DocumentStatusEvent {
  documentId: string;
  orgId: string;
  workspaceId: string;
  status: DocumentStatus;
  pageCount?: number | null;
  chunkCount?: number;
  errorMessage?: string | null;
  updatedAt: string;
}

export interface CitationSource {
  index: number;
  documentId: string;
  documentTitle: string;
  chunkId: string;
  pageNumber: number | null;
  sectionTitle: string | null;
  excerpt: string;
  score: number;
}

export type ChatStreamEvent =
  | { event: 'sources'; data: { sources: CitationSource[] } }
  | { event: 'delta'; data: { text: string } }
  | {
      event: 'done';
      data: {
        messageId: string;
        model: string;
        usage: { promptTokens: number; completionTokens: number };
        latencyMs: number;
        citations: CitationSource[];
      };
    }
  | { event: 'error'; data: { code: string; message: string } };
