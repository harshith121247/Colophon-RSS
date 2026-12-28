import type { Metadata, Viewport } from 'next';
import { cookies } from 'next/headers';
import type { ReactNode } from 'react';
import '@fontsource-variable/inter/opsz.css';
import '@fontsource-variable/inter/opsz-italic.css';
import '@fontsource-variable/source-serif-4/opsz.css';
import '@fontsource-variable/source-serif-4/opsz-italic.css';
import '../styles/tokens.css';
import '../styles/app.css';
import '../styles/forms.css';
import '../styles/reader.css';
import '../styles/front.css';
import { LOOK_COOKIE, decodeLook, lookAttributes } from '../lib/appearance';
import { site } from '../lib/site';
import { Providers } from './providers';

export const metadata: Metadata = {
  title: { default: site.name, template: `%s · ${site.name}` },
  description: site.description,
};

// The paper colours from tokens.css; browsers can't read CSS variables here.
const LIGHT = '#ffffff';
const DARK = '#17181a';

export async function generateViewport(): Promise<Viewport> {
  const { theme } = decodeLook((await cookies()).get(LOOK_COOKIE)?.value);
  if (theme !== 'system') return { themeColor: theme === 'dark' ? DARK : LIGHT };
  return {
    themeColor: [
      { media: '(prefers-color-scheme: light)', color: LIGHT },
      { media: '(prefers-color-scheme: dark)', color: DARK },
    ],
  };
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Reading the request makes every page render per request, so each gets its own CSP nonce.
  const look = decodeLook((await cookies()).get(LOOK_COOKIE)?.value);
  return (
    <html lang="en" {...lookAttributes(look)}>
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
