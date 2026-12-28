import { createTransport, type Transporter } from 'nodemailer';

export interface OutgoingMail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

/**
 * Where the app drops outgoing email. Swappable: an in-memory mailer in tests, SMTP for real
 * use (Mailpit in development, a provider such as Postmark or SES in production).
 */
export interface Mailer {
  send(mail: OutgoingMail): Promise<void>;
}

/** Keeps messages in memory so tests can read them (e.g. to click a verification link). */
export class MemoryMailer implements Mailer {
  readonly sent: OutgoingMail[] = [];

  send(mail: OutgoingMail): Promise<void> {
    this.sent.push(mail);
    return Promise.resolve();
  }

  /** The newest message sent to `to`, if any. */
  lastTo(to: string): OutgoingMail | undefined {
    return this.sent.findLast((m) => m.to.toLowerCase() === to.toLowerCase());
  }
}

export class SmtpMailer implements Mailer {
  readonly #transport: Transporter;

  constructor(
    smtpUrl: string,
    private readonly from: string,
  ) {
    this.#transport = createTransport(smtpUrl);
  }

  async send(mail: OutgoingMail): Promise<void> {
    await this.#transport.sendMail({ from: this.from, ...mail });
  }
}
