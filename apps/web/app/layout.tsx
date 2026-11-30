import './globals.css';
import type { ReactNode } from 'react';

export const metadata = { title: 'StageLedger — Admin & CA', description: 'Band admin, CA and promoter pages' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
