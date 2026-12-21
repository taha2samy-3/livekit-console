import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'LiveKit Test Voice',
  description: 'Minimal Next.js + Keycloak voice test app for validating self-hosted LiveKit.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
