import { LlmService } from './llm.service';
import type { CitationSource } from '@ks/shared';

describe('LlmService.streamChat (mock extractive mode)', () => {
  const llm = new LlmService();
  const resumeSource: CitationSource[] = [
    {
      index: 1,
      documentId: 'doc-resume',
      documentTitle: 'Abhilash Resume',
      chunkId: 'c1',
      pageNumber: 1,
      sectionTitle: null,
      excerpt: [
        'Abhilash Kumar',
        'Email: abhilash@example.com | Phone: +91 98765 43210',
        'Education: B.Tech in Computer Science, VIT University, CGPA 8.9',
        'Skills: Python, TypeScript, React, Next.js, PostgreSQL, Docker',
        'Projects: Built KnowledgeOS AI RAG SaaS using NestJS and pgvector.',
      ].join('\n'),
      score: 0.03,
    },
  ];

  async function ask(question: string): Promise<string> {
    let out = '';
    await llm.streamChat(
      [{ role: 'user', content: question }],
      resumeSource,
      (delta) => {
        out += delta;
      },
    );
    return out;
  }

  it('returns distinct targeted answers for different resume questions', async () => {
    const skills = await ask('What are his skills?');
    const edu = await ask('Where did he study education?');
    const contact = await ask('What is his email?');

    expect(skills).toContain('Python, TypeScript, React');
    expect(edu).toContain('B.Tech in Computer Science');
    expect(contact).toContain('abhilash@example.com');
    expect(skills).not.toEqual(edu);
    expect(edu).not.toEqual(contact);
  });
});
