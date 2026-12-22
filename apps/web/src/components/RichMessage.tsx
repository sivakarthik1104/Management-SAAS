'use client';

import type { CitationSource } from '@ks/shared';

interface Props {
  content: string;
  citations: CitationSource[];
  onSelectCitation: (citation: CitationSource) => void;
}

/**
 * Safely renders assistant text with inline clickable [S1], [S2] citation pills
 * and basic bold (**text**) formatting without dangerouslySetInnerHTML.
 */
export function RichMessage({ content, citations, onSelectCitation }: Props) {
  const byIndex = new Map(citations.map((c) => [c.index, c]));
  const parts = content.split(/(\[S\d+\]|\*\*[^*]+\*\*)/g);

  return (
    <div className="mt-1.5 whitespace-pre-wrap text-sm leading-relaxed text-slate-800">
      {parts.map((part, idx) => {
        const citeMatch = /^\[S(\d+)\]$/.exec(part);
        if (citeMatch) {
          const num = Number(citeMatch[1]);
          const target = byIndex.get(num);
          if (target) {
            return (
              <button
                key={idx}
                type="button"
                onClick={() => onSelectCitation(target)}
                title={`${target.documentTitle}${target.pageNumber ? ` · p.${target.pageNumber}` : ''}`}
                className="mx-0.5 inline-flex items-center rounded bg-emerald-100 px-1.5 py-0.5 align-baseline text-[11px] font-semibold text-emerald-800 hover:bg-emerald-200 transition"
              >
                {num}
              </button>
            );
          }
        }

        if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
          return (
            <strong key={idx} className="font-semibold text-slate-900">
              {part.slice(2, -2)}
            </strong>
          );
        }

        return <span key={idx}>{part}</span>;
      })}
    </div>
  );
}
