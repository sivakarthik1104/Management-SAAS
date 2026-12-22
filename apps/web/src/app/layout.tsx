import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'KnowledgeOS — AI Knowledge Management SaaS',
  description:
    'Upload PDFs, DOCX, and notes, then chat with cited answers across multi-tenant team workspaces.',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body className="min-h-screen">{children}</body>
    </html>
  );
}
