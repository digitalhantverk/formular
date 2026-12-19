// Cloudflares mejltjänst (Email Sending, bindningen send_email) som brevlåda för porten Mailer.
// Avsändare och mottagare kommer från inställningarna, aldrig från besökaren.
import type { Mailer, SendResult } from '../../application/ports';
import type { Message } from '../../domain/message';
import type { OutgoingEmail } from './env';
import type { MailSettings } from './settings';

/**
 * Bara felkoder i Cloudflares format (E_ följt av versaler, t.ex. E_RATE_LIMIT_EXCEEDED) går
 * vidare till loggen. Felmeddelandet loggas aldrig: det kan i värsta fall innehålla inskicket.
 */
function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  const safe = typeof code === 'string' ? code.slice(0, 64) : '';
  return /^E_[A-Z0-9_]+$/.test(safe) ? safe : 'unknown';
}

export function cloudflareMailer(settings: MailSettings): Mailer {
  return {
    async send(message: Message): Promise<SendResult> {
      const email: OutgoingEmail = {
        from: { email: settings.from, name: `${settings.siteName} (formulär)` },
        to: settings.to,
        ...(message.replyTo ? { replyTo: message.replyTo } : {}),
        subject: message.subject,
        text: message.text,
      };
      try {
        await settings.binding.send(email);
        return { ok: true };
      } catch (error) {
        return { ok: false, code: errorCode(error) };
      }
    },
  };
}
