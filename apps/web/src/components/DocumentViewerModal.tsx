'use client';

import { useEffect, useState } from 'react';
import { ExternalLink, FileText, X } from 'lucide-react';

interface Props {
  url: string;
  fileName: string;
  mimeType: string;
  pageNumber?: number | null;
  highlightExcerpt?: string | null;
  onClose: () => void;
}

export function DocumentViewerModal({
  url,
  fileName,
  mimeType,
  pageNumber,
  highlightExcerpt,
  onClose,
}: Props) {
  const isPdf = mimeType === 'application/pdf' || fileName.toLowerCase().endsWith('.pdf');
  const isText =
    mimeType.startsWith('text/') ||
    fileName.toLowerCase().endsWith('.txt') ||
    fileName.toLowerCase().endsWith('.md');

  const [textContent, setTextContent] = useState<string | null>(null);
  const targetUrl = isPdf && pageNumber ? `${url}#page=${pageNumber}` : url;

  useEffect(() => {
    if (!isText) return;
    fetch(url)
      .then((res) => res.text())
      .then(setTextContent)
      .catch(() => setTextContent('Unable to preview text file inline.'));
  }, [isText, url]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm">
      <div className="flex h-[88vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3">
          <div className="flex items-center gap-2 min-w-0">
            <FileText className="h-4 w-4 shrink-0 text-emerald-600" />
            <span className="truncate font-semibold text-slate-900">{fileName}</span>
            {pageNumber && (
              <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700">
                Page {pageNumber}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <a
              href={targetUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <ExternalLink className="h-3.5 w-3.5" /> Open tab
            </a>
            <button
              onClick={onClose}
              className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
              aria-label="Close viewer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {highlightExcerpt && (
          <div className="border-b border-amber-200 bg-amber-50 px-5 py-2.5 text-xs text-amber-900">
            <span className="font-semibold">Cited excerpt: </span>
            {highlightExcerpt}
          </div>
        )}

        <div className="flex-1 overflow-auto bg-slate-100">
          {isPdf ? (
            <iframe
              src={targetUrl}
              title={fileName}
              className="h-full w-full border-0"
            />
          ) : isText ? (
            <pre className="whitespace-pre-wrap p-6 font-mono text-xs leading-relaxed text-slate-800">
              {textContent ?? 'Loading preview...'}
            </pre>
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
              <FileText className="h-10 w-10 text-slate-400" />
              <p className="text-sm text-slate-600">
                Inline preview is available for PDF, TXT, and Markdown files.
              </p>
              <a
                href={targetUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800"
              >
                <ExternalLink className="h-3.5 w-3.5" /> Download / Open {fileName}
              </a>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
