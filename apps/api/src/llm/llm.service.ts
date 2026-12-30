import { Injectable } from '@nestjs/common';
import crypto from 'node:crypto';
import type { CitationSource } from '@ks/shared';
import { env } from '../config/env';

export interface ChatTurn {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface StreamCompletionResult {
  text: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
}

const STOP_WORDS = new Set([
  'the', 'is', 'are', 'was', 'were', 'what', 'which', 'who', 'where', 'when',
  'how', 'why', 'tell', 'give', 'list', 'show', 'about', 'from', 'with', 'this',
  'that', 'your', 'their', 'his', 'her', 'its', 'have', 'has', 'had', 'does',
  'did', 'can', 'could', 'would', 'should', 'and', 'for', 'into', 'resume',
  'document', 'file', 'pdf', 'please', 'explain', 'describe', 'find', 'me', 'my',
]);

const SECTION_SYNONYMS: Record<string, string[]> = {
  skill: ['skills', 'technologies', 'tools', 'languages', 'frameworks', 'stack', 'python', 'java', 'sql', 'react', 'node', 'javascript', 'typescript'],
  education: ['education', 'degree', 'university', 'college', 'btech', 'bsc', 'msc', 'gpa', 'cgpa', 'graduated', 'school', 'academic'],
  experience: ['experience', 'work', 'intern', 'internship', 'company', 'role', 'engineer', 'developer', 'worked', 'responsibilities'],
  project: ['project', 'projects', 'built', 'developed', 'created', 'app', 'system', 'github', 'deployed'],
  contact: ['email', 'phone', 'linkedin', 'github', 'address', 'location', 'contact', 'gmail', 'number'],
  certification: ['certificate', 'certification', 'certifications', 'award', 'awards', 'achievement', 'course'],
};

@Injectable()
export class LlmService {
  /** Generates a query embedding vector matching EMBEDDING_DIM. */
  async embedText(text: string): Promise<{
    embedding: number[];
    model: string;
    tokens: number;
  }> {
    const embedProvider = (
      process.env.EMBEDDING_PROVIDER ?? env.llmProvider
    )
      .trim()
      .toLowerCase();

    if (embedProvider === 'mock' || !env.openaiApiKey) {
      return {
        embedding: this.deterministicEmbedding(text, env.embeddingDim),
        model: 'mock-embed',
        tokens: Math.max(1, Math.ceil(text.length / 4)),
      };
    }

    const res = await fetch(`${env.openaiBaseUrl}/embeddings`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${env.openaiApiKey}`,
      },
      body: JSON.stringify({
        model: env.embeddingModel,
        input: text,
      }),
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Embedding API error (${res.status}): ${errText}`);
    }
    const json = (await res.json()) as {
      data: Array<{ embedding: number[] }>;
      usage?: { prompt_tokens?: number; total_tokens?: number };
    };
    return {
      embedding: json.data[0].embedding,
      model: env.embeddingModel,
      tokens: json.usage?.total_tokens ?? json.usage?.prompt_tokens ?? 10,
    };
  }

  /** Streams a chat completion token-by-token, invoking onDelta for each chunk. */
  async streamChat(
    messages: ChatTurn[],
    sources: CitationSource[],
    onDelta: (text: string) => void,
  ): Promise<StreamCompletionResult> {
    if (env.llmProvider === 'mock' || !env.openaiApiKey) {
      return this.streamMockChat(messages, sources, onDelta);
    }

    const res = await fetch(`${env.openaiBaseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${env.openaiApiKey}`,
      },
      body: JSON.stringify({
        model: env.chatModel,
        messages,
        temperature: 0.2,
        stream: true,
        stream_options: { include_usage: true },
      }),
    });
    if (!res.ok || !res.body) {
      const errText = await res.text();
      throw new Error(`Chat API error (${res.status}): ${errText}`);
    }

    const decoder = new TextDecoder();
    let buffer = '';
    let fullText = '';
    let promptTokens = 0;
    let completionTokens = 0;

    for await (const raw of res.body as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(raw, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const data = trimmed.slice(5).trim();
        if (data === '[DONE]') continue;
        try {
          const parsed = JSON.parse(data) as {
            choices?: Array<{ delta?: { content?: string } }>;
            usage?: { prompt_tokens?: number; completion_tokens?: number };
          };
          const delta = parsed.choices?.[0]?.delta?.content;
          if (delta) {
            fullText += delta;
            onDelta(delta);
          }
          if (parsed.usage) {
            promptTokens = parsed.usage.prompt_tokens ?? promptTokens;
            completionTokens = parsed.usage.completion_tokens ?? completionTokens;
          }
        } catch {
          // ignore malformed keepalive fragments
        }
      }
    }

    if (promptTokens === 0) {
      promptTokens = Math.ceil(
        messages.reduce((sum, m) => sum + m.content.length, 0) / 4,
      );
    }
    if (completionTokens === 0) {
      completionTokens = Math.ceil(fullText.length / 4);
    }

    return {
      text: fullText,
      model: env.chatModel,
      promptTokens,
      completionTokens,
    };
  }

  /**
   * Question-aware extractive fallback for zero-cost mock mode.
   * Scores individual lines/sentences against query terms and section synonyms
   * instead of always repeating the first 180 characters of the document.
   */
  private async streamMockChat(
    messages: ChatTurn[],
    sources: CitationSource[],
    onDelta: (text: string) => void,
  ): Promise<StreamCompletionResult> {
    const question = messages[messages.length - 1]?.content ?? '';
    let answer: string;

    if (sources.length === 0) {
      answer =
        'I could not find relevant passages in your uploaded workspace documents to answer that question. Upload a PDF, DOCX, or TXT file first, then try again.';
    } else {
      const queryTerms = this.extractExpandedTerms(question);
      const candidates: Array<{ line: string; score: number; src: CitationSource }> = [];

      for (const src of sources) {
        const lines = src.excerpt
          .split(/\n+|(?<=[.!?])\s+/)
          .map((l) => l.replace(/\s+/g, ' ').trim())
          .filter((l) => l.length >= 6);

        for (let i = 0; i < lines.length; i += 1) {
          const line = lines[i];
          const lower = line.toLowerCase();
          let score = 0;
          for (const term of queryTerms) {
            if (lower.includes(term)) score += term.length >= 5 ? 2 : 1;
          }
          // Bonus for email/phone regex when asking for contact info
          if (
            queryTerms.includes('email') &&
            /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i.test(line)
          ) {
            score += 4;
          }
          if (
            queryTerms.includes('phone') &&
            /(\+?\d[\d\s\-()]{8,}\d)/.test(line)
          ) {
            score += 4;
          }
          if (score > 0) {
            candidates.push({ line: line.slice(0, 260), score, src });
          }
        }
      }

      candidates.sort((a, b) => b.score - a.score);
      const seen = new Set<string>();
      const topMatches = candidates.filter((c) => {
        const k = c.line.toLowerCase();
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      }).slice(0, 4);

      if (topMatches.length > 0) {
        const bullets = topMatches.map((m) => {
          const loc = m.src.pageNumber
            ? `p.${m.src.pageNumber}`
            : m.src.sectionTitle ?? 'excerpt';
          return `- ${m.line} **(${m.src.documentTitle}, ${loc})** [S${m.src.index}]`;
        });
        answer = `Here is what I found for **"${question.slice(0, 100)}"** *(extractive free mode — add a free Groq/Gemini API key in Render for full AI answers)*:\n\n${bullets.join('\n')}`;
      } else {
        const fallback = sources[0];
        const loc = fallback.pageNumber
          ? `p.${fallback.pageNumber}`
          : fallback.sectionTitle ?? 'excerpt';
        answer = `I didn't find an exact keyword match for **"${question.slice(0, 100)}"** in free extractive mode. Closest excerpt from **${fallback.documentTitle}** (${loc}):\n\n> ${fallback.excerpt.slice(0, 320)} [S${fallback.index}]\n\n*Tip: Add a free Groq or Gemini API key (` + '`LLM_PROVIDER=openai`' + `) in Render for full conversational AI answers.*`;
      }
    }

    const words = answer.split(/(\s+)/);
    for (const part of words) {
      onDelta(part);
    }

    const promptTokens = Math.max(
      1,
      Math.ceil(messages.reduce((s, m) => s + m.content.length, 0) / 4),
    );
    const completionTokens = Math.max(1, Math.ceil(answer.length / 4));
    return {
      text: answer,
      model: 'mock-chat',
      promptTokens,
      completionTokens,
    };
  }

  private extractExpandedTerms(question: string): string[] {
    const rawTokens = (question.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter(
      (t) => t.length >= 2 && !STOP_WORDS.has(t),
    );
    const expanded = new Set<string>(rawTokens);

    for (const token of rawTokens) {
      for (const [root, syns] of Object.entries(SECTION_SYNONYMS)) {
        if (token.startsWith(root) || syns.includes(token)) {
          expanded.add(root);
          for (const s of syns) expanded.add(s);
        }
      }
    }
    return [...expanded];
  }

  /**
   * Produces a deterministic unit vector from text for local testing without API keys.
   * Mirrors the Python worker's mock_embedding function so cosine search stays consistent.
   */
  private deterministicEmbedding(text: string, dim: number): number[] {
    const vec = new Array<number>(dim).fill(0);
    const tokens = text.toLowerCase().match(/[a-z0-9]+/g) ?? ['empty'];
    for (const token of tokens) {
      const digest = crypto.createHash('sha256').update(token).digest();
      const idx = digest.readUInt16BE(0) % dim;
      const sign = (digest[2] & 1) === 0 ? 1 : -1;
      vec[idx] += sign * (1 + digest[3] / 255);
    }
    const norm = Math.sqrt(vec.reduce((s, v) => s + v * v, 0)) || 1;
    return vec.map((v) => Number((v / norm).toFixed(6)));
  }
}
