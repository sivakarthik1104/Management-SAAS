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

@Injectable()
export class LlmService {
  /** Generates a query embedding vector matching EMBEDDING_DIM. */
  async embedText(text: string): Promise<{
    embedding: number[];
    model: string;
    tokens: number;
  }> {
    if (env.llmProvider === 'mock' || !env.openaiApiKey) {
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
      const top = sources.slice(0, 2);
      const summaryLines = top.map((s) => {
        const loc = s.pageNumber
          ? `p.${s.pageNumber}`
          : s.sectionTitle ?? 'excerpt';
        return `- Based on **${s.documentTitle}** (${loc}): "${s.excerpt.slice(0, 180)}" [S${s.index}]`;
      });
      answer = `[Mock LLM Mode] Here is what your documents say about *"${question.slice(0, 120)}"*:\n\n${summaryLines.join('\n')}`;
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
