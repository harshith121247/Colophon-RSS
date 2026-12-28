import type { OutgoingMail } from './mailer';

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${String(c.charCodeAt(0))};`);

function layout(
  to: string,
  subject: string,
  paragraphs: string[],
  link?: { label: string; url: string },
): OutgoingMail {
  const text = [...paragraphs, ...(link ? [`${link.label}: ${link.url}`] : []), '— Colophon'].join(
    '\n\n',
  );
  const html = [
    '<div style="font-family:system-ui,sans-serif;max-width:32rem;line-height:1.6;color:#1f2326">',
    ...paragraphs.map((p) => `<p>${escape(p)}</p>`),
    link ? `<p><a href="${escape(link.url)}">${escape(link.label)}</a></p>` : '',
    '<p style="color:#666d74">— Colophon</p>',
    '</div>',
  ].join('');
  return { to, subject, text, html };
}

export function verificationEmail(to: string, url: string): OutgoingMail {
  return layout(
    to,
    'Confirm your email for Colophon',
    [
      'Welcome to Colophon. Please confirm your email address to finish creating your account.',
      'This link works once and expires in 24 hours. If you did not sign up, you can ignore this email.',
    ],
    { label: 'Confirm my email', url },
  );
}

/** Sent when someone signs up with an address that already has an account. */
export function alreadyRegisteredEmail(to: string, signInUrl: string): OutgoingMail {
  return layout(
    to,
    'You already have a Colophon account',
    [
      'Someone (hopefully you) tried to create a Colophon account with this email address, but you already have one.',
      'You can sign in, or reset your password if you have forgotten it. If this was not you, no action is needed.',
    ],
    { label: 'Sign in to Colophon', url: signInUrl },
  );
}

export function passwordResetEmail(to: string, url: string): OutgoingMail {
  return layout(
    to,
    'Reset your Colophon password',
    [
      'We received a request to reset your password.',
      'This link works once and expires in 1 hour. Resetting signs you out on every device. If you did not ask for this, ignore this email; your password stays the same.',
    ],
    { label: 'Choose a new password', url },
  );
}

/** The same for somebody new and for a returning reader. */
export function signInEmail(to: string, url: string): OutgoingMail {
  return layout(
    to,
    'Your link to sign in to Colophon',
    [
      'Open this link to sign in to Colophon. If you are new here, it also creates your account.',
      'It works once, for the next 15 minutes. If you did not ask for it, you can ignore this email: nobody can sign in without it.',
    ],
    { label: 'Sign in to Colophon', url },
  );
}

/** Sent instead of a sign-in link when a new account can't be opened. */
export function fullEmail(to: string): OutgoingMail {
  return layout(to, 'Colophon is full at the moment', [
    'You asked to join Colophon. We are full at the moment, so we can’t open new accounts. Please try again in a few weeks.',
    'If you did not ask, you can ignore this email.',
  ]);
}

export function deleteAccountEmail(to: string, url: string): OutgoingMail {
  return layout(
    to,
    'Delete your Colophon account?',
    [
      'You asked to delete your Colophon account. Open this link to finish. Your feeds, folders, tags, stars and saved articles are then deleted, and this can’t be undone.',
      'The link works once, for the next hour. If you did not ask for this, ignore this email and your account stays as it is.',
    ],
    { label: 'Continue to delete my account', url },
  );
}
