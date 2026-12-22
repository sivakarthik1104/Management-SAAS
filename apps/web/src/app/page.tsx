import Link from 'next/link';
import { ArrowRight, BookOpen, ShieldCheck, Sparkles, BarChart3 } from 'lucide-react';

export default function HomePage() {
  return (
    <main className="min-h-screen bg-gradient-to-b from-slate-950 via-slate-900 to-slate-950 text-white">
      <div className="mx-auto max-w-6xl px-6 py-20">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 font-semibold tracking-tight text-lg">
            <BookOpen className="h-6 w-6 text-emerald-400" />
            <span>KnowledgeOS</span>
          </div>
          <Link
            href="/login"
            className="rounded-lg bg-emerald-500 px-4 py-2 text-sm font-medium text-slate-950 hover:bg-emerald-400 transition"
          >
            Sign in
          </Link>
        </div>

        <section className="mt-24 max-w-3xl">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/30 bg-emerald-400/10 px-3 py-1 text-xs font-medium text-emerald-300">
            <Sparkles className="h-3.5 w-3.5" />
            Multi-tenant RAG Knowledge Platform
          </span>
          <h1 className="mt-6 text-5xl font-bold tracking-tight leading-tight">
            Chat with your team&apos;s documents — with verified page citations.
          </h1>
          <p className="mt-6 text-lg text-slate-300 leading-relaxed">
            Upload PDFs, DOCX, and Markdown notes into isolated team workspaces.
            Hybrid vector + full-text retrieval via PostgreSQL <code className="text-emerald-300">pgvector</code>,
            Python ingestion workers, live streaming answers, shareable links, and token analytics.
          </p>
          <div className="mt-8 flex items-center gap-4">
            <Link
              href="/login?mode=register"
              className="inline-flex items-center gap-2 rounded-lg bg-emerald-500 px-6 py-3 font-medium text-slate-950 hover:bg-emerald-400 transition"
            >
              Create workspace
              <ArrowRight className="h-4 w-4" />
            </Link>
            <Link
              href="/app"
              className="inline-flex items-center gap-2 rounded-lg border border-slate-700 px-6 py-3 font-medium text-slate-200 hover:bg-slate-800 transition"
            >
              Open dashboard
            </Link>
          </div>
        </section>

        <section className="mt-24 grid gap-6 md:grid-cols-3">
          {[
            {
              icon: ShieldCheck,
              title: 'Multi-tenant & RLS isolated',
              body: 'Organizations, team workspaces, RBAC roles, rotating refresh cookies, and PostgreSQL Row-Level Security.',
            },
            {
              icon: Sparkles,
              title: 'Hybrid RAG with citations',
              body: 'Combines pgvector cosine similarity and tsvector FTS with RRF fusion and validates every cited page server-side.',
            },
            {
              icon: BarChart3,
              title: 'Usage, quotas & billing',
              body: 'Append-only token ledger, cost estimation per model, plan quotas, and admin analytics dashboard.',
            },
          ].map((item) => (
            <div
              key={item.title}
              className="rounded-xl border border-slate-800 bg-slate-900/60 p-6"
            >
              <item.icon className="h-6 w-6 text-emerald-400" />
              <h2 className="mt-4 text-lg font-semibold">{item.title}</h2>
              <p className="mt-2 text-sm text-slate-400 leading-relaxed">{item.body}</p>
            </div>
          ))}
        </section>
      </div>
    </main>
  );
}
