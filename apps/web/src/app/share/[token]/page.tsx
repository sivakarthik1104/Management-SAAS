'use client';

import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { BookOpen, FileText } from 'lucide-react';
import { API_URL } from '@/lib/api';

interface SharedPayload {
  title: string;
  createdAt: string | null;
  messages: Array<{
    id: string;
    role: 'user' | 'assistant';
    content: string;
    citations: Array<{
      index: number;
      documentTitle: string;
      pageNumber: number | null;
      sectionTitle: string | null;
      excerpt: string;
    }>;
  }>;
}

export default function SharePage() {
  const params = useParams<{ token: string }>();
  const [data, setData] = useState<SharedPayload | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!params?.token) return;
    fetch(`${API_URL}/shares/${params.token}`)
      .then(async (res) => {
        if (!res.ok) throw new Error('This share link is invalid or has expired.');
        return (await res.json()) as SharedPayload;
      })
      .then(setData)
      .catch((err) => setError(err instanceof Error ? err.message : 'Load failed'));
  }, [params?.token]);

  return (
    <main className="min-h-screen bg-slate-50 px-4 py-12">
      <div className="mx-auto max-w-3xl">
        <div className="flex items-center justify-between border-b border-slate-200 pb-4">
          <div className="flex items-center gap-2 font-semibold text-slate-900">
            <BookOpen className="h-5 w-5 text-emerald-600" />
            <span>Shared Conversation</span>
          </div>
          <Link href="/" className="text-sm text-emerald-700 hover:underline">
            KnowledgeOS
          </Link>
        </div>

        {error && (
          <div className="mt-8 rounded-xl border border-red-200 bg-red-50 p-6 text-sm text-red-700">
            {error}
          </div>
        )}

        {!error && !data && (
          <p className="mt-8 text-sm text-slate-500">Loading shared thread...</p>
        )}

        {data && (
          <div className="mt-6 space-y-6">
            <h1 className="text-2xl font-bold text-slate-900">{data.title}</h1>
            {data.messages.map((m) => (
              <div
                key={m.id}
                className={`rounded-xl border p-4 ${
                  m.role === 'user'
                    ? 'border-emerald-200 bg-emerald-50/70'
                    : 'border-slate-200 bg-white'
                }`}
              >
                <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                  {m.role === 'user' ? 'Question' : 'Answer'}
                </div>
                <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-slate-800">
                  {m.content}
                </p>
                {m.citations?.length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {m.citations.map((c) => (
                      <span
                        key={c.index}
                        className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-1 text-xs text-slate-700"
                        title={c.excerpt}
                      >
                        <FileText className="h-3 w-3 text-emerald-600" />
                        [S{c.index}] {c.documentTitle}
                        {c.pageNumber ? ` · p.${c.pageNumber}` : c.sectionTitle ? ` · ${c.sectionTitle}` : ''}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </main>
  );
}
