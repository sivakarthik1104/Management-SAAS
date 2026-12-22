import { RagService } from './rag.service';
import type { DatabaseService } from '../../common/db/database.service';
import type { CitationSource } from '@ks/shared';

describe('RagService.extractValidCitations', () => {
  const rag = new RagService({} as DatabaseService);

  const sources: CitationSource[] = [
    {
      index: 1,
      documentId: 'doc-1',
      documentTitle: 'Q3 Report.pdf',
      chunkId: 'chunk-1',
      pageNumber: 4,
      sectionTitle: 'Revenue',
      excerpt: 'Revenue grew 24% YoY.',
      score: 0.032,
    },
    {
      index: 2,
      documentId: 'doc-2',
      documentTitle: 'Handbook.docx',
      chunkId: 'chunk-2',
      pageNumber: null,
      sectionTitle: 'Remote Work',
      excerpt: 'Employees may work remotely up to 3 days.',
      score: 0.025,
    },
  ];

  it('keeps valid unique citations and drops hallucinated indices', () => {
    const answer =
      'Revenue grew 24% YoY [S1] and repeated [S1]. Remote policy allows 3 days [S2]. Fake ref [S99].';
    const result = rag.extractValidCitations(answer, sources);

    expect(result.map((c) => c.index)).toEqual([1, 2]);
    expect(result[0].pageNumber).toBe(4);
    expect(result[1].sectionTitle).toBe('Remote Work');
  });

  it('returns empty array when no citations appear', () => {
    expect(rag.extractValidCitations('No sources cited here.', sources)).toEqual([]);
  });

  it('builds a grounded system prompt including page and section metadata', () => {
    const prompt = rag.buildPrompt(
      [{ role: 'user', content: 'Hi' }],
      'What grew?',
      sources,
    );
    expect(prompt[0].role).toBe('system');
    expect(prompt[0].content).toContain('[S1] Source: "Q3 Report.pdf" | Page: 4');
    expect(prompt[0].content).toContain('[S2] Source: "Handbook.docx" | Section: "Remote Work"');
    expect(prompt[prompt.length - 1]).toEqual({ role: 'user', content: 'What grew?' });
  });
});
