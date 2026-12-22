'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  BarChart3,
  BookOpen,
  CreditCard,
  ExternalLink,
  FileText,
  LogOut,
  MessageSquare,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  Share2,
  Trash2,
  Upload,
} from 'lucide-react';
import type { CitationSource, DocumentStatus, OrgRole } from '@ks/shared';
import {
  apiFetch,
  setAccessToken,
  streamChatMessage,
  subscribeDocumentEvents,
} from '@/lib/api';
import { RichMessage } from '@/components/RichMessage';
import { DocumentViewerModal } from '@/components/DocumentViewerModal';

interface OrgItem {
  id: string;
  name: string;
  slug: string;
  role: OrgRole;
}

interface WorkspaceItem {
  id: string;
  name: string;
  slug: string;
  documentCount: number;
}

interface DocumentItem {
  id: string;
  title: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  pageCount: number | null;
  chunkCount: number;
  status: DocumentStatus;
  errorMessage: string | null;
}

interface ConversationItem {
  id: string;
  title: string;
}

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  citations: CitationSource[];
}

interface AnalyticsOverview {
  tokens: { input: number; output: number; quota: number };
  estimatedCostUsd: number;
  documents: { total: number; ready: number; processing: number; failed: number };
  storageBytes: { used: number; quota: number };
  chat: { messages: number; avgLatencyMs: number };
  plan: { id: string; status: string };
}

interface MemberItem {
  id: string;
  email: string;
  fullName: string;
  role: OrgRole;
  joinedAt: string;
}

interface ModelRow {
  model: string;
  eventType: string;
  requests: number;
  inputTokens: string;
  outputTokens: string;
  costUsd: string;
}

interface TopUserRow {
  userId: string | null;
  fullName: string;
  email: string | null;
  chatRequests: number;
  totalTokens: string;
  costUsd: string;
}

interface AuditLogRow {
  id: string;
  action: string;
  targetType: string | null;
  actorEmail: string | null;
  createdAt: string;
}

type Tab = 'chat' | 'documents' | 'analytics' | 'billing';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export default function WorkspaceAppPage() {
  const router = useRouter();
  const [tab, setTab] = useState<Tab>('chat');
  const [user, setUser] = useState<{ id: string; email: string; fullName: string } | null>(null);
  const [orgs, setOrgs] = useState<OrgItem[]>([]);
  const [activeOrgId, setActiveOrgId] = useState<string>('');
  const [workspaces, setWorkspaces] = useState<WorkspaceItem[]>([]);
  const [activeWsId, setActiveWsId] = useState<string>('');

  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [liveConnected, setLiveConnected] = useState(false);
  const [conversations, setConversations] = useState<ConversationItem[]>([]);
  const [activeConvId, setActiveConvId] = useState<string>('');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [activeCitation, setActiveCitation] = useState<CitationSource | null>(null);
  const [docFilterIds, setDocFilterIds] = useState<string[]>([]);
  const [viewerState, setViewerState] = useState<{
    url: string;
    fileName: string;
    mimeType: string;
    pageNumber?: number | null;
    highlightExcerpt?: string | null;
  } | null>(null);

  const [question, setQuestion] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [bannerNotice, setBannerNotice] = useState<string | null>(null);

  // Analytics state
  const [overview, setOverview] = useState<AnalyticsOverview | null>(null);
  const [usageSeries, setUsageSeries] = useState<
    Array<{ day: string; inputTokens: string; outputTokens: string; costUsd: string }>
  >([]);
  const [models, setModels] = useState<ModelRow[]>([]);
  const [topUsers, setTopUsers] = useState<TopUserRow[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogRow[]>([]);

  // Billing & team state
  const [plans, setPlans] = useState<
    Array<{ id: string; name: string; monthlyPriceCents: number; maxMonthlyTokens: number; maxStorageBytes: number }>
  >([]);
  const [members, setMembers] = useState<MemberItem[]>([]);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<'admin' | 'member' | 'viewer'>('member');
  const [inviteLink, setInviteLink] = useState<string | null>(null);
  const [newOrgName, setNewOrgName] = useState('');
  const [newWsName, setNewWsName] = useState('');

  const activeOrg = orgs.find((o) => o.id === activeOrgId) ?? null;
  const canAdmin = activeOrg?.role === 'owner' || activeOrg?.role === 'admin';

  const loadBootstrap = useCallback(async () => {
    try {
      const me = await apiFetch<{
        user: { id: string; email: string; fullName: string } | null;
        organizations: OrgItem[];
      }>('/auth/me');
      if (!me.user) {
        router.push('/login');
        return;
      }
      setUser(me.user);
      setOrgs(me.organizations);
      if (me.organizations.length > 0) {
        setActiveOrgId((prev) => prev || me.organizations[0].id);
      }
    } catch {
      router.push('/login');
    }
  }, [router]);

  useEffect(() => {
    void loadBootstrap();
  }, [loadBootstrap]);

  const loadWorkspaces = useCallback(async (orgId: string) => {
    const res = await apiFetch<{ data: WorkspaceItem[] }>(`/orgs/${orgId}/workspaces`);
    setWorkspaces(res.data);
    setActiveWsId((prev) =>
      res.data.some((w) => w.id === prev) ? prev : res.data[0]?.id ?? '',
    );
  }, []);

  useEffect(() => {
    if (!activeOrgId) return;
    void loadWorkspaces(activeOrgId).catch((err) => setBannerError(err.message));
  }, [activeOrgId, loadWorkspaces]);

  const loadDocuments = useCallback(async () => {
    if (!activeOrgId || !activeWsId) return;
    const res = await apiFetch<{ data: DocumentItem[] }>(
      `/orgs/${activeOrgId}/workspaces/${activeWsId}/documents`,
    );
    setDocuments(res.data);
  }, [activeOrgId, activeWsId]);

  const loadConversations = useCallback(async () => {
    if (!activeOrgId || !activeWsId) return;
    const res = await apiFetch<{ data: ConversationItem[] }>(
      `/orgs/${activeOrgId}/workspaces/${activeWsId}/conversations`,
    );
    setConversations(res.data);
    setActiveConvId((prev) =>
      res.data.some((c) => c.id === prev) ? prev : res.data[0]?.id ?? '',
    );
  }, [activeOrgId, activeWsId]);

  useEffect(() => {
    if (!activeOrgId || !activeWsId) return;
    void loadDocuments();
    void loadConversations();
  }, [activeOrgId, activeWsId, loadDocuments, loadConversations]);

  // Live SSE subscription for document ingestion status transitions.
  useEffect(() => {
    if (!activeOrgId || !activeWsId) return;
    const controller = new AbortController();
    setLiveConnected(true);
    void subscribeDocumentEvents(
      `/orgs/${activeOrgId}/workspaces/${activeWsId}/documents/events`,
      (evt) => {
        setDocuments((prev) =>
          prev.map((d) =>
            d.id === evt.documentId
              ? {
                  ...d,
                  status: evt.status as DocumentStatus,
                  pageCount: evt.pageCount ?? d.pageCount,
                  chunkCount: evt.chunkCount ?? d.chunkCount,
                  errorMessage: evt.errorMessage ?? d.errorMessage,
                }
              : d,
          ),
        );
      },
      controller.signal,
    ).finally(() => setLiveConnected(false));

    return () => controller.abort();
  }, [activeOrgId, activeWsId]);

  useEffect(() => {
    if (!activeOrgId || !activeWsId || !activeConvId) {
      setMessages([]);
      return;
    }
    void apiFetch<{ messages: ChatMessage[] }>(
      `/orgs/${activeOrgId}/workspaces/${activeWsId}/conversations/${activeConvId}`,
    )
      .then((res) => setMessages(res.messages))
      .catch((err) => setBannerError(err.message));
  }, [activeOrgId, activeWsId, activeConvId]);

  const loadAnalytics = useCallback(async () => {
    if (!activeOrgId) return;
    const [ov, series, md, tu, logs] = await Promise.all([
      apiFetch<AnalyticsOverview>(`/orgs/${activeOrgId}/admin/analytics/overview`),
      apiFetch<{ data: typeof usageSeries }>(
        `/orgs/${activeOrgId}/admin/analytics/usage?days=14`,
      ),
      apiFetch<{ data: ModelRow[] }>(`/orgs/${activeOrgId}/admin/analytics/models`),
      apiFetch<{ data: TopUserRow[] }>(`/orgs/${activeOrgId}/admin/analytics/top-users`),
      apiFetch<{ data: AuditLogRow[] }>(`/orgs/${activeOrgId}/admin/audit-logs?limit=20`),
    ]);
    setOverview(ov);
    setUsageSeries(series.data);
    setModels(md.data);
    setTopUsers(tu.data);
    setAuditLogs(logs.data);
  }, [activeOrgId]);

  useEffect(() => {
    if (tab !== 'analytics' || !activeOrgId) return;
    void loadAnalytics().catch((err) => setBannerError(err.message));
  }, [tab, activeOrgId, loadAnalytics]);

  const loadBillingAndTeam = useCallback(async () => {
    if (!activeOrgId) return;
    const [plansRes, memRes] = await Promise.all([
      apiFetch<{ data: typeof plans }>('/plans'),
      apiFetch<{ data: MemberItem[] }>(`/orgs/${activeOrgId}/members`),
    ]);
    setPlans(plansRes.data);
    setMembers(memRes.data);
    if (canAdmin) {
      const ov = await apiFetch<AnalyticsOverview>(
        `/orgs/${activeOrgId}/admin/analytics/overview`,
      );
      setOverview(ov);
    }
  }, [activeOrgId, canAdmin]);

  useEffect(() => {
    if (tab !== 'billing' || !activeOrgId) return;
    void loadBillingAndTeam().catch((err) => setBannerError(err.message));
  }, [tab, activeOrgId, loadBillingAndTeam]);

  async function handleLogout() {
    await apiFetch('/auth/logout', { method: 'POST' }).catch(() => undefined);
    setAccessToken(null);
    router.push('/login');
  }

  async function handleCreateOrg(e: React.FormEvent) {
    e.preventDefault();
    if (!newOrgName.trim()) return;
    try {
      const created = await apiFetch<OrgItem>('/orgs', {
        method: 'POST',
        body: JSON.stringify({ name: newOrgName.trim() }),
      });
      setOrgs((prev) => [...prev, created]);
      setActiveOrgId(created.id);
      setNewOrgName('');
      setBannerNotice(`Created organization "${created.name}".`);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Unable to create org.');
    }
  }

  async function handleCreateWorkspace(e: React.FormEvent) {
    e.preventDefault();
    if (!newWsName.trim() || !activeOrgId) return;
    try {
      const created = await apiFetch<WorkspaceItem>(`/orgs/${activeOrgId}/workspaces`, {
        method: 'POST',
        body: JSON.stringify({ name: newWsName.trim() }),
      });
      setWorkspaces((prev) => [...prev, created]);
      setActiveWsId(created.id);
      setNewWsName('');
      setBannerNotice(`Created workspace "${created.name}".`);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Unable to create workspace.');
    }
  }

  async function handleNewConversation() {
    if (!activeOrgId || !activeWsId) return;
    const conv = await apiFetch<ConversationItem>(
      `/orgs/${activeOrgId}/workspaces/${activeWsId}/conversations`,
      { method: 'POST', body: JSON.stringify({}) },
    );
    setConversations((prev) => [conv, ...prev]);
    setActiveConvId(conv.id);
    setMessages([]);
    setShareUrl(null);
  }

  async function handleRenameConversation(conv: ConversationItem) {
    const nextTitle = window.prompt('Rename conversation:', conv.title);
    if (!nextTitle?.trim() || nextTitle === conv.title) return;
    const updated = await apiFetch<ConversationItem>(
      `/orgs/${activeOrgId}/workspaces/${activeWsId}/conversations/${conv.id}`,
      { method: 'PATCH', body: JSON.stringify({ title: nextTitle.trim() }) },
    );
    setConversations((prev) =>
      prev.map((c) => (c.id === conv.id ? { ...c, title: updated.title } : c)),
    );
  }

  async function handleDeleteConversation(convId: string) {
    await apiFetch(
      `/orgs/${activeOrgId}/workspaces/${activeWsId}/conversations/${convId}`,
      { method: 'DELETE' },
    );
    setConversations((prev) => {
      const next = prev.filter((c) => c.id !== convId);
      if (activeConvId === convId) setActiveConvId(next[0]?.id ?? '');
      return next;
    });
  }

  async function handleSend(e: React.FormEvent) {
    e.preventDefault();
    if (!question.trim() || !activeOrgId || !activeWsId || streaming) return;
    setBannerError(null);
    let convId = activeConvId;

    if (!convId) {
      const conv = await apiFetch<ConversationItem>(
        `/orgs/${activeOrgId}/workspaces/${activeWsId}/conversations`,
        { method: 'POST', body: JSON.stringify({}) },
      );
      setConversations((prev) => [conv, ...prev]);
      setActiveConvId(conv.id);
      convId = conv.id;
    }

    const userText = question.trim();
    setQuestion('');
    setStreaming(true);

    const tempAssistantId = `temp-${Date.now()}`;
    setMessages((prev) => [
      ...prev,
      { id: `u-${Date.now()}`, role: 'user', content: userText, citations: [] },
      { id: tempAssistantId, role: 'assistant', content: '', citations: [] },
    ]);

    let retrievedSources: CitationSource[] = [];
    await streamChatMessage(
      `/orgs/${activeOrgId}/workspaces/${activeWsId}/conversations/${convId}/messages`,
      userText,
      docFilterIds.length ? docFilterIds : undefined,
      {
        onSources: (sources) => {
          retrievedSources = sources;
          setMessages((prev) =>
            prev.map((m) =>
              m.id === tempAssistantId ? { ...m, citations: sources } : m,
            ),
          );
        },
        onDelta: (delta) => {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === tempAssistantId
                ? { ...m, content: m.content + delta }
                : m,
            ),
          );
        },
        onDone: (payload) => {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === tempAssistantId
                ? {
                    ...m,
                    id: payload.messageId,
                    citations:
                      payload.citations.length > 0
                        ? payload.citations
                        : retrievedSources,
                  }
                : m,
            ),
          );
          void loadConversations();
        },
        onError: (msg) => setBannerError(msg),
      },
    );
    setStreaming(false);
  }

  async function handleFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file || !activeOrgId || !activeWsId) return;
    setUploading(true);
    setBannerError(null);

    try {
      const mimeType =
        file.type ||
        (file.name.endsWith('.md') ? 'text/markdown' : 'text/plain');
      const presign = await apiFetch<{
        documentId: string;
        uploadUrl: string;
        headers: Record<string, string>;
      }>(`/orgs/${activeOrgId}/workspaces/${activeWsId}/documents/presign`, {
        method: 'POST',
        body: JSON.stringify({
          fileName: file.name,
          mimeType,
          sizeBytes: file.size,
        }),
      });

      const putRes = await fetch(presign.uploadUrl, {
        method: 'PUT',
        headers: presign.headers,
        body: file,
      });
      if (!putRes.ok) throw new Error('Direct storage upload failed.');

      await apiFetch(
        `/orgs/${activeOrgId}/workspaces/${activeWsId}/documents/${presign.documentId}/confirm`,
        { method: 'POST' },
      );
      await loadDocuments();
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setUploading(false);
      e.target.value = '';
    }
  }

  async function handleRetryDocument(docId: string) {
    try {
      await apiFetch(
        `/orgs/${activeOrgId}/workspaces/${activeWsId}/documents/${docId}/retry`,
        { method: 'POST' },
      );
      await loadDocuments();
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Retry failed.');
    }
  }

  async function handlePreviewDocument(
    docId: string,
    pageNumber?: number | null,
    highlightExcerpt?: string | null,
  ) {
    try {
      const res = await apiFetch<{ url: string; mimeType: string; fileName: string }>(
        `/orgs/${activeOrgId}/workspaces/${activeWsId}/documents/${docId}/download`,
      );
      setViewerState({
        url: res.url,
        fileName: res.fileName,
        mimeType: res.mimeType,
        pageNumber,
        highlightExcerpt,
      });
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Cannot open file.');
    }
  }

  async function handleDeleteDocument(docId: string) {
    await apiFetch(
      `/orgs/${activeOrgId}/workspaces/${activeWsId}/documents/${docId}`,
      { method: 'DELETE' },
    );
    await loadDocuments();
  }

  async function handleShareConversation() {
    if (!activeConvId || !activeOrgId || !activeWsId) return;
    const res = await apiFetch<{ sharePath: string }>(
      `/orgs/${activeOrgId}/workspaces/${activeWsId}/conversations/${activeConvId}/shares`,
      { method: 'POST', body: JSON.stringify({ scope: 'public_link', expiresInDays: 7 }) },
    );
    setShareUrl(`${window.location.origin}${res.sharePath}`);
  }

  async function handleRefreshRollups() {
    try {
      await apiFetch(`/orgs/${activeOrgId}/admin/analytics/rollups/refresh`, {
        method: 'POST',
      });
      await loadAnalytics();
      setBannerNotice('Daily usage rollups refreshed.');
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Rollup refresh failed.');
    }
  }

  async function handleSelectPlan(planId: string) {
    if (!activeOrgId) return;
    const res = await apiFetch<{ mode: string; checkoutUrl?: string }>(
      `/orgs/${activeOrgId}/billing/checkout`,
      { method: 'POST', body: JSON.stringify({ planId }) },
    );
    if (res.mode === 'stripe' && res.checkoutUrl) {
      window.location.href = res.checkoutUrl;
      return;
    }
    setBannerNotice(`Switched plan to ${planId} (sandbox mode).`);
    await loadBillingAndTeam();
  }

  async function handleOpenPortal() {
    const res = await apiFetch<{ mode: string; url: string }>(
      `/orgs/${activeOrgId}/billing/portal`,
      { method: 'POST' },
    );
    if (res.mode === 'stripe' && res.url) {
      window.location.href = res.url;
    } else {
      setBannerNotice('Stripe portal is available once STRIPE_SECRET_KEY is configured.');
    }
  }

  async function handleInvite(e: React.FormEvent) {
    e.preventDefault();
    if (!inviteEmail.trim() || !activeOrgId) return;
    try {
      const res = await apiFetch<{ inviteToken: string }>(
        `/orgs/${activeOrgId}/invitations`,
        {
          method: 'POST',
          body: JSON.stringify({ email: inviteEmail, role: inviteRole }),
        },
      );
      setInviteLink(`${window.location.origin}/invite/${res.inviteToken}`);
      setInviteEmail('');
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Invite failed.');
    }
  }

  async function handleChangeMemberRole(memberId: string, role: OrgRole) {
    await apiFetch(`/orgs/${activeOrgId}/members/${memberId}`, {
      method: 'PATCH',
      body: JSON.stringify({ role }),
    });
    await loadBillingAndTeam();
  }

  async function handleRemoveMember(memberId: string) {
    await apiFetch(`/orgs/${activeOrgId}/members/${memberId}`, {
      method: 'DELETE',
    });
    await loadBillingAndTeam();
  }

  return (
    <div className="flex h-screen overflow-hidden bg-slate-50">
      {/* Sidebar */}
      <aside className="flex w-64 shrink-0 flex-col border-r border-slate-200 bg-white">
        <div className="flex items-center gap-2 border-b border-slate-200 px-4 py-4 font-semibold text-slate-900">
          <BookOpen className="h-5 w-5 text-emerald-600" />
          <span>KnowledgeOS</span>
        </div>

        <div className="space-y-3 border-b border-slate-200 p-3">
          <div>
            <label className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              Organization
            </label>
            <select
              value={activeOrgId}
              onChange={(e) => setActiveOrgId(e.target.value)}
              className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm"
            >
              {orgs.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name} ({o.role})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              Workspace
            </label>
            <select
              value={activeWsId}
              onChange={(e) => setActiveWsId(e.target.value)}
              className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm"
            >
              {workspaces.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name} ({w.documentCount} docs)
                </option>
              ))}
            </select>
          </div>
        </div>

        <nav className="space-y-1 p-2">
          {[
            { id: 'chat', label: 'AI Chat', icon: MessageSquare },
            { id: 'documents', label: 'Documents', icon: FileText },
            { id: 'analytics', label: 'Admin Analytics', icon: BarChart3 },
            { id: 'billing', label: 'Team & Billing', icon: CreditCard },
          ].map((item) => (
            <button
              key={item.id}
              onClick={() => setTab(item.id as Tab)}
              className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition ${
                tab === item.id
                  ? 'bg-emerald-50 text-emerald-700'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <item.icon className="h-4 w-4" />
              {item.label}
            </button>
          ))}
        </nav>

        {tab === 'chat' && (
          <div className="flex-1 overflow-y-auto border-t border-slate-200 p-2">
            <button
              onClick={handleNewConversation}
              className="mb-2 flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-slate-300 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <Plus className="h-3.5 w-3.5" /> New chat
            </button>
            <div className="space-y-1">
              {conversations.map((c) => (
                <div
                  key={c.id}
                  className={`group flex items-center gap-1 rounded-md px-2 py-1.5 text-xs ${
                    activeConvId === c.id
                      ? 'bg-slate-200 font-medium text-slate-900'
                      : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  <button
                    onClick={() => {
                      setActiveConvId(c.id);
                      setShareUrl(null);
                    }}
                    className="flex-1 truncate text-left"
                  >
                    {c.title}
                  </button>
                  <button
                    onClick={() => handleRenameConversation(c)}
                    className="hidden text-slate-500 hover:text-slate-900 group-hover:block"
                    title="Rename"
                  >
                    <Pencil className="h-3 w-3" />
                  </button>
                  <button
                    onClick={() => handleDeleteConversation(c.id)}
                    className="hidden text-red-400 hover:text-red-700 group-hover:block"
                    title="Delete"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="mt-auto border-t border-slate-200 p-3 text-xs text-slate-600">
          <div className="truncate font-medium text-slate-800">{user?.fullName}</div>
          <div className="truncate text-slate-500">{user?.email}</div>
          <button
            onClick={handleLogout}
            className="mt-2 inline-flex items-center gap-1 text-slate-600 hover:text-red-600"
          >
            <LogOut className="h-3.5 w-3.5" /> Sign out
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex flex-1 flex-col overflow-hidden">
        {bannerError && (
          <div className="flex items-center justify-between border-b border-red-200 bg-red-50 px-6 py-2 text-sm text-red-700">
            <span>{bannerError}</span>
            <button onClick={() => setBannerError(null)} className="text-xs underline">
              Dismiss
            </button>
          </div>
        )}
        {bannerNotice && (
          <div className="flex items-center justify-between border-b border-emerald-200 bg-emerald-50 px-6 py-2 text-sm text-emerald-800">
            <span>{bannerNotice}</span>
            <button onClick={() => setBannerNotice(null)} className="text-xs underline">
              Dismiss
            </button>
          </div>
        )}

        {tab === 'chat' && (
          <div className="flex flex-1 overflow-hidden">
            <div className="flex flex-1 flex-col overflow-hidden">
              <header className="flex items-center justify-between border-b border-slate-200 bg-white px-6 py-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-semibold text-slate-800">
                    Ask your workspace
                  </span>
                  {documents
                    .filter((d) => d.status === 'ready')
                    .slice(0, 4)
                    .map((d) => {
                      const active = docFilterIds.includes(d.id);
                      return (
                        <button
                          key={d.id}
                          onClick={() =>
                            setDocFilterIds((prev) =>
                              active ? prev.filter((id) => id !== d.id) : [...prev, d.id],
                            )
                          }
                          className={`rounded-full border px-2.5 py-0.5 text-xs transition ${
                            active
                              ? 'border-emerald-500 bg-emerald-50 text-emerald-700'
                              : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                          }`}
                        >
                          {d.title}
                        </button>
                      );
                    })}
                </div>
                {activeConvId && (
                  <button
                    onClick={handleShareConversation}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    <Share2 className="h-3.5 w-3.5" /> Share
                  </button>
                )}
              </header>

              {shareUrl && (
                <div className="border-b border-emerald-200 bg-emerald-50 px-6 py-2 text-xs text-emerald-800">
                  Public link (7 days):{' '}
                  <a href={shareUrl} target="_blank" rel="noreferrer" className="underline">
                    {shareUrl}
                  </a>
                </div>
              )}

              <div className="flex-1 space-y-5 overflow-y-auto px-6 py-6">
                {messages.length === 0 && (
                  <div className="mx-auto mt-16 max-w-md text-center text-sm text-slate-500">
                    Upload PDF, DOCX, or TXT files in the <strong>Documents</strong> tab, then
                    ask questions here to get grounded answers with clickable page citations.
                  </div>
                )}

                {messages.map((m) => (
                  <div
                    key={m.id}
                    className={`max-w-3xl rounded-2xl border p-4 ${
                      m.role === 'user'
                        ? 'ml-auto border-emerald-200 bg-emerald-50'
                        : 'border-slate-200 bg-white'
                    }`}
                  >
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                      {m.role === 'user' ? 'You' : 'Assistant'}
                    </div>
                    {m.role === 'assistant' ? (
                      m.content ? (
                        <RichMessage
                          content={m.content}
                          citations={m.citations ?? []}
                          onSelectCitation={setActiveCitation}
                        />
                      ) : (
                        <div className="mt-1.5 text-sm text-slate-400">
                          {streaming ? 'Thinking...' : ''}
                        </div>
                      )
                    ) : (
                      <div className="mt-1.5 whitespace-pre-wrap text-sm leading-relaxed text-slate-800">
                        {m.content}
                      </div>
                    )}
                    {m.citations?.length > 0 && (
                      <div className="mt-3 flex flex-wrap gap-1.5">
                        {m.citations.map((c) => (
                          <button
                            key={`${m.id}-${c.index}`}
                            onClick={() => setActiveCitation(c)}
                            className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-xs text-slate-700 hover:border-emerald-400 hover:bg-emerald-50"
                          >
                            <FileText className="h-3 w-3 text-emerald-600" />
                            [S{c.index}] {c.documentTitle}
                            {c.pageNumber ? ` · p.${c.pageNumber}` : ''}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>

              <form
                onSubmit={handleSend}
                className="flex gap-2 border-t border-slate-200 bg-white p-4"
              >
                <input
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                  placeholder="Ask a question across your workspace documents..."
                  className="flex-1 rounded-lg border border-slate-300 px-3 py-2.5 text-sm focus:border-emerald-500 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={streaming || !question.trim()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                >
                  <Send className="h-4 w-4" /> Send
                </button>
              </form>
            </div>

            {activeCitation && (
              <aside className="w-80 shrink-0 overflow-y-auto border-l border-slate-200 bg-white p-4">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                    Citation [S{activeCitation.index}]
                  </span>
                  <button
                    onClick={() => setActiveCitation(null)}
                    className="text-xs text-slate-500 hover:text-slate-900"
                  >
                    Close
                  </button>
                </div>
                <h3 className="mt-2 font-semibold text-slate-900">
                  {activeCitation.documentTitle}
                </h3>
                <p className="text-xs text-slate-500">
                  {activeCitation.pageNumber
                    ? `Page ${activeCitation.pageNumber}`
                    : activeCitation.sectionTitle ?? 'Document excerpt'}
                </p>
                <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs leading-relaxed text-slate-700">
                  {activeCitation.excerpt}
                </div>
                <button
                  onClick={() =>
                    handlePreviewDocument(
                      activeCitation.documentId,
                      activeCitation.pageNumber,
                      activeCitation.excerpt,
                    )
                  }
                  className="mt-4 inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-slate-900 py-2 text-xs font-medium text-white hover:bg-slate-800"
                >
                  <ExternalLink className="h-3.5 w-3.5" /> Preview source file
                </button>
              </aside>
            )}
          </div>
        )}

        {tab === 'documents' && (
          <div className="flex-1 overflow-y-auto p-6">
            <div className="flex items-center justify-between">
              <div>
                <div className="flex items-center gap-2">
                  <h1 className="text-xl font-bold text-slate-900">Documents</h1>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                      liveConnected
                        ? 'bg-emerald-100 text-emerald-700'
                        : 'bg-slate-200 text-slate-600'
                    }`}
                  >
                    {liveConnected ? 'Live updates' : 'Offline'}
                  </span>
                </div>
                <p className="text-sm text-slate-500">
                  PDF, DOCX, TXT, and Markdown files uploaded directly to S3/MinIO.
                </p>
              </div>
              <div className="flex gap-2">
                <button
                  onClick={() => void loadDocuments()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 hover:bg-slate-50"
                >
                  <RefreshCw className="h-4 w-4" /> Refresh
                </button>
                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-500">
                  <Upload className="h-4 w-4" />
                  {uploading ? 'Uploading...' : 'Upload file'}
                  <input
                    type="file"
                    accept=".pdf,.docx,.txt,.md"
                    className="hidden"
                    onChange={handleFileUpload}
                    disabled={uploading}
                  />
                </label>
              </div>
            </div>

            <div className="mt-6 overflow-hidden rounded-xl border border-slate-200 bg-white">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Document</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Size</th>
                    <th className="px-4 py-3">Pages / Chunks</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {documents.length === 0 && (
                    <tr>
                      <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                        No documents yet. Upload your first PDF, DOCX, or TXT file.
                      </td>
                    </tr>
                  )}
                  {documents.map((d) => (
                    <tr key={d.id}>
                      <td className="px-4 py-3">
                        <div className="font-medium text-slate-900">{d.title}</div>
                        <div className="text-xs text-slate-500">{d.originalName}</div>
                        {d.errorMessage && (
                          <div className="mt-0.5 text-xs text-red-600">{d.errorMessage}</div>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                            d.status === 'ready'
                              ? 'bg-emerald-100 text-emerald-700'
                              : d.status === 'failed'
                                ? 'bg-red-100 text-red-700'
                                : 'bg-amber-100 text-amber-700'
                          }`}
                        >
                          {d.status}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-slate-600">
                        {formatBytes(Number(d.sizeBytes))}
                      </td>
                      <td className="px-4 py-3 text-slate-600">
                        {d.pageCount ?? '—'} / {d.chunkCount}
                      </td>
                      <td className="space-x-2 px-4 py-3 text-right">
                        {d.status === 'failed' && (
                          <button
                            onClick={() => handleRetryDocument(d.id)}
                            className="inline-flex items-center gap-1 text-xs text-amber-700 hover:underline"
                          >
                            <RotateCcw className="h-3.5 w-3.5" /> Retry
                          </button>
                        )}
                        <button
                          onClick={() => handlePreviewDocument(d.id)}
                          className="text-xs text-slate-600 hover:text-emerald-700"
                        >
                          Preview
                        </button>
                        <button
                          onClick={() => handleDeleteDocument(d.id)}
                          className="text-red-500 hover:text-red-700"
                          title="Delete"
                        >
                          <Trash2 className="inline h-4 w-4" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === 'analytics' && (
          <div className="flex-1 space-y-6 overflow-y-auto p-6">
            <div className="flex items-center justify-between">
              <div>
                <h1 className="text-xl font-bold text-slate-900">Admin Analytics</h1>
                <p className="text-sm text-slate-500">
                  30-day usage, tokens, cost estimates, and ingestion health for {activeOrg?.name}.
                </p>
              </div>
              <button
                onClick={handleRefreshRollups}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <RefreshCw className="h-3.5 w-3.5" /> Refresh rollups
              </button>
            </div>

            {overview && (
              <div className="grid gap-4 md:grid-cols-4">
                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <div className="text-xs text-slate-500">Tokens used</div>
                  <div className="mt-1 text-2xl font-bold text-slate-900">
                    {(overview.tokens.input + overview.tokens.output).toLocaleString()}
                  </div>
                  <div className="text-xs text-slate-500">
                    Quota: {overview.tokens.quota.toLocaleString()}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <div className="text-xs text-slate-500">Estimated spend</div>
                  <div className="mt-1 text-2xl font-bold text-slate-900">
                    ${overview.estimatedCostUsd.toFixed(4)}
                  </div>
                  <div className="text-xs text-slate-500">Plan: {overview.plan.id}</div>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <div className="text-xs text-slate-500">Storage</div>
                  <div className="mt-1 text-2xl font-bold text-slate-900">
                    {formatBytes(overview.storageBytes.used)}
                  </div>
                  <div className="text-xs text-slate-500">
                    of {formatBytes(overview.storageBytes.quota)}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <div className="text-xs text-slate-500">Documents &amp; Latency</div>
                  <div className="mt-1 text-2xl font-bold text-slate-900">
                    {overview.documents.ready} / {overview.documents.total}
                  </div>
                  <div className="text-xs text-slate-500">
                    Avg answer: {overview.chat.avgLatencyMs}ms
                  </div>
                </div>
              </div>
            )}

            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <h2 className="text-sm font-semibold text-slate-800">Daily Token Usage (14d)</h2>
              {usageSeries.length === 0 ? (
                <p className="mt-4 text-sm text-slate-500">No usage recorded yet.</p>
              ) : (
                <div className="mt-4 space-y-2">
                  {usageSeries.map((row) => {
                    const total = Number(row.inputTokens) + Number(row.outputTokens);
                    const max = Math.max(
                      1,
                      ...usageSeries.map((r) => Number(r.inputTokens) + Number(r.outputTokens)),
                    );
                    return (
                      <div key={row.day} className="flex items-center gap-3 text-xs">
                        <span className="w-24 text-slate-500">{row.day}</span>
                        <div className="h-3 flex-1 rounded-full bg-slate-100">
                          <div
                            className="h-3 rounded-full bg-emerald-500"
                            style={{ width: `${Math.max(2, (total / max) * 100)}%` }}
                          />
                        </div>
                        <span className="w-20 text-right font-medium text-slate-700">
                          {total.toLocaleString()}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="grid gap-6 lg:grid-cols-2">
              <div className="rounded-xl border border-slate-200 bg-white p-4">
                <h2 className="text-sm font-semibold text-slate-800">Usage by Model</h2>
                <table className="mt-3 w-full text-left text-xs">
                  <thead className="border-b border-slate-200 text-slate-500">
                    <tr>
                      <th className="py-2">Model</th>
                      <th className="py-2">Type</th>
                      <th className="py-2 text-right">Requests</th>
                      <th className="py-2 text-right">Cost</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {models.length === 0 && (
                      <tr>
                        <td colSpan={4} className="py-4 text-center text-slate-400">
                          No model events yet.
                        </td>
                      </tr>
                    )}
                    {models.map((m) => (
                      <tr key={`${m.model}-${m.eventType}`}>
                        <td className="py-2 font-medium text-slate-800">{m.model}</td>
                        <td className="py-2 text-slate-500">{m.eventType}</td>
                        <td className="py-2 text-right">{m.requests}</td>
                        <td className="py-2 text-right">${Number(m.costUsd).toFixed(4)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="rounded-xl border border-slate-200 bg-white p-4">
                <h2 className="text-sm font-semibold text-slate-800">Top Users (30d)</h2>
                <table className="mt-3 w-full text-left text-xs">
                  <thead className="border-b border-slate-200 text-slate-500">
                    <tr>
                      <th className="py-2">User</th>
                      <th className="py-2 text-right">Chats</th>
                      <th className="py-2 text-right">Tokens</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {topUsers.length === 0 && (
                      <tr>
                        <td colSpan={3} className="py-4 text-center text-slate-400">
                          No user activity yet.
                        </td>
                      </tr>
                    )}
                    {topUsers.map((u, idx) => (
                      <tr key={u.userId ?? idx}>
                        <td className="py-2">
                          <div className="font-medium text-slate-800">{u.fullName}</div>
                          <div className="text-slate-400">{u.email ?? ''}</div>
                        </td>
                        <td className="py-2 text-right">{u.chatRequests}</td>
                        <td className="py-2 text-right">
                          {Number(u.totalTokens).toLocaleString()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <h2 className="text-sm font-semibold text-slate-800">Recent Audit Logs</h2>
              <div className="mt-3 space-y-2 text-xs">
                {auditLogs.length === 0 && (
                  <p className="text-slate-400">No audit entries recorded yet.</p>
                )}
                {auditLogs.map((a) => (
                  <div
                    key={a.id}
                    className="flex items-center justify-between border-b border-slate-100 pb-2 last:border-0"
                  >
                    <div>
                      <span className="font-mono font-semibold text-slate-800">{a.action}</span>
                      <span className="ml-2 text-slate-500">
                        by {a.actorEmail ?? 'system'}
                      </span>
                    </div>
                    <span className="text-slate-400">
                      {new Date(a.createdAt).toLocaleString()}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {tab === 'billing' && (
          <div className="flex-1 space-y-8 overflow-y-auto p-6">
            <div>
              <div className="flex items-center justify-between">
                <div>
                  <h1 className="text-xl font-bold text-slate-900">Subscription Plans</h1>
                  <p className="text-sm text-slate-500">
                    Current plan:{' '}
                    <strong className="capitalize">{overview?.plan.id ?? 'free'}</strong>
                  </p>
                </div>
                {canAdmin && (
                  <button
                    onClick={handleOpenPortal}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    Manage billing portal
                  </button>
                )}
              </div>
              <div className="mt-4 grid gap-4 md:grid-cols-3">
                {plans.map((p) => (
                  <div
                    key={p.id}
                    className={`rounded-xl border bg-white p-5 ${
                      overview?.plan.id === p.id
                        ? 'border-emerald-500 ring-1 ring-emerald-500'
                        : 'border-slate-200'
                    }`}
                  >
                    <div className="text-lg font-semibold text-slate-900">{p.name}</div>
                    <div className="mt-1 text-2xl font-bold">
                      ${(p.monthlyPriceCents / 100).toFixed(0)}
                      <span className="text-sm font-normal text-slate-500">/mo</span>
                    </div>
                    <ul className="mt-4 space-y-1 text-xs text-slate-600">
                      <li>{Number(p.maxMonthlyTokens).toLocaleString()} tokens / month</li>
                      <li>{formatBytes(Number(p.maxStorageBytes))} storage</li>
                    </ul>
                    <button
                      onClick={() => handleSelectPlan(p.id)}
                      disabled={overview?.plan.id === p.id}
                      className="mt-4 w-full rounded-lg bg-slate-900 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:bg-emerald-600"
                    >
                      {overview?.plan.id === p.id ? 'Active plan' : `Switch to ${p.name}`}
                    </button>
                  </div>
                ))}
              </div>
            </div>

            <div className="grid gap-6 lg:grid-cols-2">
              <div className="rounded-xl border border-slate-200 bg-white p-5">
                <h2 className="text-base font-semibold text-slate-900">Team Members</h2>
                <div className="mt-3 divide-y divide-slate-100 text-sm">
                  {members.map((m) => (
                    <div key={m.id} className="flex items-center justify-between py-2.5">
                      <div>
                        <div className="font-medium text-slate-900">{m.fullName}</div>
                        <div className="text-xs text-slate-500">{m.email}</div>
                      </div>
                      <div className="flex items-center gap-2">
                        {canAdmin && m.role !== 'owner' && m.id !== user?.id ? (
                          <>
                            <select
                              value={m.role}
                              onChange={(e) =>
                                handleChangeMemberRole(m.id, e.target.value as OrgRole)
                              }
                              className="rounded border border-slate-300 px-1.5 py-1 text-xs"
                            >
                              <option value="admin">admin</option>
                              <option value="member">member</option>
                              <option value="viewer">viewer</option>
                            </select>
                            <button
                              onClick={() => handleRemoveMember(m.id)}
                              className="text-red-500 hover:text-red-700"
                              title="Remove member"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </>
                        ) : (
                          <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-600">
                            {m.role}
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>

                {canAdmin && (
                  <form onSubmit={handleInvite} className="mt-4 flex gap-2 border-t border-slate-100 pt-4">
                    <input
                      required
                      type="email"
                      value={inviteEmail}
                      onChange={(e) => setInviteEmail(e.target.value)}
                      placeholder="teammate@company.com"
                      className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-xs"
                    />
                    <select
                      value={inviteRole}
                      onChange={(e) => setInviteRole(e.target.value as 'admin' | 'member' | 'viewer')}
                      className="rounded-lg border border-slate-300 px-2 py-2 text-xs"
                    >
                      <option value="member">member</option>
                      <option value="viewer">viewer</option>
                      <option value="admin">admin</option>
                    </select>
                    <button
                      type="submit"
                      className="rounded-lg bg-emerald-600 px-3 py-2 text-xs font-medium text-white hover:bg-emerald-500"
                    >
                      Invite
                    </button>
                  </form>
                )}
                {inviteLink && (
                  <div className="mt-2 rounded bg-emerald-50 p-2 text-xs text-emerald-800 break-all">
                    Invite link:{' '}
                    <a href={inviteLink} className="underline">
                      {inviteLink}
                    </a>
                  </div>
                )}
              </div>

              <div className="space-y-4">
                <div className="rounded-xl border border-slate-200 bg-white p-5">
                  <h2 className="text-base font-semibold text-slate-900">Create Workspace</h2>
                  <form onSubmit={handleCreateWorkspace} className="mt-3 flex gap-2">
                    <input
                      required
                      value={newWsName}
                      onChange={(e) => setNewWsName(e.target.value)}
                      placeholder="Engineering Docs"
                      className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                    <button
                      type="submit"
                      className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800"
                    >
                      Add
                    </button>
                  </form>
                </div>

                <div className="rounded-xl border border-slate-200 bg-white p-5">
                  <h2 className="text-base font-semibold text-slate-900">Create Organization</h2>
                  <form onSubmit={handleCreateOrg} className="mt-3 flex gap-2">
                    <input
                      required
                      value={newOrgName}
                      onChange={(e) => setNewOrgName(e.target.value)}
                      placeholder="New Company LLC"
                      className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                    <button
                      type="submit"
                      className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800"
                    >
                      Create
                    </button>
                  </form>
                </div>
              </div>
            </div>
          </div>
        )}
      </main>

      {viewerState && (
        <DocumentViewerModal
          {...viewerState}
          onClose={() => setViewerState(null)}
        />
      )}
    </div>
  );
}
