import type { CitationSource } from '@ks/shared';

export const API_URL =
  process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000/api/v1';

const ACCESS_TOKEN_KEY = 'ks_access_token';

export function getAccessToken(): string | null {
  if (typeof window === 'undefined') return null;
  return window.localStorage.getItem(ACCESS_TOKEN_KEY);
}

export function setAccessToken(token: string | null): void {
  if (typeof window === 'undefined') return;
  if (token) window.localStorage.setItem(ACCESS_TOKEN_KEY, token);
  else window.localStorage.removeItem(ACCESS_TOKEN_KEY);
}

async function tryRefreshToken(): Promise<string | null> {
  try {
    const res = await fetch(`${API_URL}/auth/refresh`, {
      method: 'POST',
      credentials: 'include',
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { accessToken?: string };
    if (data.accessToken) {
      setAccessToken(data.accessToken);
      return data.accessToken;
    }
    return null;
  } catch {
    return null;
  }
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit = {},
  retry = true,
): Promise<T> {
  const token = getAccessToken();
  const headers = new Headers(options.headers);
  if (
    options.body &&
    !headers.has('Content-Type') &&
    !(options.body instanceof FormData)
  ) {
    headers.set('Content-Type', 'application/json');
  }
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const res = await fetch(`${API_URL}${path}`, {
    ...options,
    headers,
    credentials: 'include',
  });

  if (res.status === 401 && retry && !path.startsWith('/auth/')) {
    const refreshed = await tryRefreshToken();
    if (refreshed) {
      return apiFetch<T>(path, options, false);
    }
  }

  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const errBody = (await res.json()) as {
        error?: { message?: string };
        message?: string;
      };
      message = errBody.error?.message ?? errBody.message ?? message;
    } catch {
      // ignore non-JSON error
    }
    throw new Error(message);
  }

  return (await res.json()) as T;
}

export async function streamChatMessage(
  path: string,
  content: string,
  documentFilterIds: string[] | undefined,
  handlers: {
    onSources: (sources: CitationSource[]) => void;
    onDelta: (text: string) => void;
    onDone: (payload: {
      messageId: string;
      citations: CitationSource[];
      latencyMs: number;
      model: string;
      usage: { promptTokens: number; completionTokens: number };
    }) => void;
    onError: (message: string) => void;
  },
): Promise<void> {
  const token = getAccessToken();
  const res = await fetch(`${API_URL}${path}`, {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({
      content,
      ...(documentFilterIds?.length ? { documentFilterIds } : {}),
    }),
  });

  if (!res.ok || !res.body) {
    handlers.onError(`Stream failed (${res.status})`);
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const frames = buffer.split('\n\n');
    buffer = frames.pop() ?? '';

    for (const frame of frames) {
      let eventName = 'message';
      let dataStr = '';
      for (const line of frame.split('\n')) {
        if (line.startsWith('event:')) eventName = line.slice(6).trim();
        else if (line.startsWith('data:')) dataStr += line.slice(5).trim();
      }
      if (!dataStr) continue;
      try {
        const payload = JSON.parse(dataStr);
        if (eventName === 'sources') handlers.onSources(payload.sources ?? []);
        else if (eventName === 'delta') handlers.onDelta(payload.text ?? '');
        else if (eventName === 'done') handlers.onDone(payload);
        else if (eventName === 'error')
          handlers.onError(payload.message ?? 'Streaming error');
      } catch {
        // ignore malformed frame
      }
    }
  }
}

export async function subscribeDocumentEvents(
  path: string,
  onStatus: (event: {
    documentId: string;
    status: string;
    pageCount?: number | null;
    chunkCount?: number;
    errorMessage?: string | null;
  }) => void,
  signal: AbortSignal,
): Promise<void> {
  const token = getAccessToken();
  const res = await fetch(`${API_URL}${path}`, {
    method: 'GET',
    credentials: 'include',
    signal,
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!res.ok || !res.body) return;

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (!signal.aborted) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const frames = buffer.split('\n\n');
    buffer = frames.pop() ?? '';

    for (const frame of frames) {
      let dataStr = '';
      for (const line of frame.split('\n')) {
        if (line.startsWith('data:')) dataStr += line.slice(5).trim();
      }
      if (!dataStr) continue;
      try {
        onStatus(JSON.parse(dataStr));
      } catch {
        // ignore keepalives / malformed frames
      }
    }
  }
}
