'use client';

import { useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { BookOpen, CheckCircle2 } from 'lucide-react';
import { apiFetch } from '@/lib/api';

export default function AcceptInvitePage() {
  const params = useParams<{ token: string }>();
  const router = useRouter();
  const [status, setStatus] = useState<'idle' | 'loading' | 'accepted' | 'error'>('idle');
  const [message, setMessage] = useState<string>('');

  async function accept() {
    if (!params?.token) return;
    setStatus('loading');
    try {
      await apiFetch(`/invitations/${params.token}/accept`, { method: 'POST' });
      setStatus('accepted');
      setMessage('Invitation accepted! Redirecting to your workspace...');
      setTimeout(() => router.push('/app'), 1200);
    } catch (err) {
      setStatus('error');
      setMessage(
        err instanceof Error
          ? err.message
          : 'Please sign in first, then accept this invitation.',
      );
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-100 px-4">
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
        <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-emerald-100 text-emerald-700">
          {status === 'accepted' ? (
            <CheckCircle2 className="h-5 w-5" />
          ) : (
            <BookOpen className="h-5 w-5" />
          )}
        </div>
        <h1 className="mt-4 text-xl font-bold text-slate-900">Team Invitation</h1>
        <p className="mt-2 text-sm text-slate-600">
          Accept this invite to join the organization workspace on KnowledgeOS.
        </p>

        {message && (
          <div
            className={`mt-4 rounded-lg px-3 py-2 text-xs ${
              status === 'accepted'
                ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                : 'bg-red-50 text-red-700 border border-red-200'
            }`}
          >
            {message}
          </div>
        )}

        <div className="mt-6 flex flex-col gap-2">
          <button
            onClick={accept}
            disabled={status === 'loading' || status === 'accepted'}
            className="w-full rounded-lg bg-emerald-600 py-2.5 text-sm font-medium text-white hover:bg-emerald-500 disabled:opacity-60"
          >
            {status === 'loading' ? 'Accepting...' : 'Accept invitation'}
          </button>
          <Link
            href="/login"
            className="text-xs text-slate-500 hover:text-slate-900 hover:underline"
          >
            Need to sign in or create an account first?
          </Link>
        </div>
      </div>
    </main>
  );
}
