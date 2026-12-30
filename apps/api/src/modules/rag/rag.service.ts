import { Injectable } from '@nestjs/common';
import type { CitationSource } from '@ks/shared';
import { DatabaseService } from '../../common/db/database.service';
import type { ChatTurn } from '../../llm/llm.service';

@Injectable()
export class RagService {
  constructor(private readonly db: DatabaseService) {}

  /**
   * Hybrid vector (pgvector cosine) + full-text (tsvector) search merged via
   * Reciprocal Rank Fusion (RRF, k = 60). Strictly scoped to orgId + workspaceId.
   */
  async hybridSearch(params: {
    orgId: string;
    workspaceId: string;
    queryText: string;
    queryEmbedding: number[];
    documentFilterIds?: string[] | null;
    limit?: number;
  }): Promise<CitationSource[]> {
    const vectorLiteral = `[${params.queryEmbedding.join(',')}]`;
    const filterIds =
      params.documentFilterIds && params.documentFilterIds.length > 0
        ? params.documentFilterIds
        : null;
    const limit = params.limit ?? 8;

    const rows = await this.db.withTenant(params.orgId, async (client) => {
      const res = await client.query<{
        id: string;
        document_id: string;
        document_title: string;
        page_number: number | null;
        section_title: string | null;
        content: string;
        score: number;
      }>(
        `WITH vec AS (
           SELECT id, ROW_NUMBER() OVER (ORDER BY embedding <=> $1::vector) AS rnk
           FROM document_chunks
           WHERE org_id = $2
             AND workspace_id = $3
             AND ($4::uuid[] IS NULL OR document_id = ANY($4))
           ORDER BY embedding <=> $1::vector
           LIMIT 25
         ),
         kw AS (
           SELECT id,
                  ROW_NUMBER() OVER (
                    ORDER BY ts_rank_cd(tsv, websearch_to_tsquery('english', $5)) DESC
                  ) AS rnk
           FROM document_chunks
           WHERE org_id = $2
             AND workspace_id = $3
             AND ($4::uuid[] IS NULL OR document_id = ANY($4))
             AND tsv @@ websearch_to_tsquery('english', $5)
           ORDER BY ts_rank_cd(tsv, websearch_to_tsquery('english', $5)) DESC
           LIMIT 25
         ),
         rrf AS (
           SELECT COALESCE(vec.id, kw.id) AS id,
                  (COALESCE(1.0 / (60 + vec.rnk), 0) +
                   COALESCE(1.0 / (60 + kw.rnk), 0))::real AS score
           FROM vec
           FULL OUTER JOIN kw ON vec.id = kw.id
           ORDER BY score DESC
           LIMIT $6
         )
         SELECT c.id, c.document_id, d.title AS document_title,
                c.page_number, c.section_title, c.content, rrf.score
         FROM rrf
         JOIN document_chunks c ON c.id = rrf.id
         JOIN documents d ON d.id = c.document_id
         ORDER BY rrf.score DESC`,
        [
          vectorLiteral,
          params.orgId,
          params.workspaceId,
          filterIds,
          params.queryText,
          limit,
        ],
      );
      return res.rows;
    });

    return rows.map((row, idx) => ({
      index: idx + 1,
      documentId: row.document_id,
      documentTitle: row.document_title,
      chunkId: row.id,
      pageNumber: row.page_number,
      sectionTitle: row.section_title,
      excerpt: row.content.slice(0, 2400),
      score: Number(row.score),
    }));
  }

  /** Builds a grounded system prompt + recent conversation turns. */
  buildPrompt(
    history: ChatTurn[],
    question: string,
    sources: CitationSource[],
  ): ChatTurn[] {
    const contextBlock =
      sources.length === 0
        ? '(No matching document excerpts were found.)'
        : sources
            .map((s) => {
              const loc = s.pageNumber
                ? `Page: ${s.pageNumber}`
                : s.sectionTitle
                  ? `Section: "${s.sectionTitle}"`
                  : 'Excerpt';
              return `[S${s.index}] Source: "${s.documentTitle}" | ${loc}\n${s.excerpt}`;
            })
            .join('\n\n---\n\n');

    const systemPrompt = [
      'You are a precise knowledge-base assistant for a team workspace.',
      'Answer ONLY using facts grounded in the provided document excerpts.',
      'When making a factual claim, cite its source inline using [S1], [S2], etc.',
      'Never invent source numbers or page numbers.',
      'If the excerpts do not contain enough information, state that clearly.',
      '',
      '=== CONTEXT EXCERPTS ===',
      contextBlock,
    ].join('\n');

    const recent = history.slice(-6);
    return [
      { role: 'system', content: systemPrompt },
      ...recent,
      { role: 'user', content: question },
    ];
  }

  /**
   * Extracts [S1], [S2] references from model output and filters out any
   * hallucinated indices not present in the retrieved source list.
   */
  extractValidCitations(
    answerText: string,
    sources: CitationSource[],
  ): CitationSource[] {
    const sourceMap = new Map(sources.map((s) => [s.index, s]));
    const seen = new Set<number>();
    const valid: CitationSource[] = [];
    const re = /\[S(\d+)\]/g;
    let match: RegExpExecArray | null;

    while ((match = re.exec(answerText)) !== null) {
      const idx = Number(match[1]);
      if (seen.has(idx)) continue;
      const src = sourceMap.get(idx);
      if (src) {
        seen.add(idx);
        valid.push(src);
      }
    }
    return valid;
  }
}
