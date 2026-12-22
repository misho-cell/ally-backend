import { GRAPH_URL } from './whatsappChannel.service';

/**
 * Misho, 22 Dec: after the site confirms a number by OTP it sends the person
 * straight into Netai's WhatsApp chat, carrying what they typed on the site.
 * The site needs the business number for its wa.me link. The number is the
 * server's (the one WHATSAPP_PHONE_ID sends from), so the site reads it here
 * instead of anyone copying it into the frontend host.
 *
 * Meta's own record is the source: GET /{phone-id}?fields=display_phone_number.
 * It is public by nature (people write to it), and it changes only when the
 * WhatsApp account does, so one answer is kept for an hour.
 */
const CACHE_MS = 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 5_000;
/** E.164 without the plus: country code first, 8 to 15 digits in all. */
const E164_DIGITS = /^[1-9]\d{7,14}$/;

interface GraphPhone {
  readonly display_phone_number?: string;
  readonly error?: { readonly message?: string };
}

interface Cached {
  readonly digits: string;
  readonly at: number;
}

let cached: Cached | null = null;

/** Only digits, or null when the text is not a whole international number. */
export function toWaDigits(display: string): string | null {
  const digits = display.replace(/\D/g, '');
  return E164_DIGITS.test(digits) ? digits : null;
}

async function readFromMeta(): Promise<string | null> {
  const phoneId = process.env.WHATSAPP_PHONE_ID;
  const token = process.env.WHATSAPP_TOKEN;
  if (!phoneId || !token) return null;
  const response = await fetch(`${GRAPH_URL}/${phoneId}?fields=display_phone_number`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  const body = (await response.json()) as GraphPhone;
  if (!response.ok) {
    throw new Error(`WhatsApp ${response.status}: ${body.error?.message ?? 'unknown error'}`);
  }
  return toWaDigits(body.display_phone_number ?? '');
}

/**
 * The business number as wa.me wants it (digits only), or null when the
 * channel is not configured. Throws only when Meta could not be read and no
 * earlier answer is held.
 */
export async function whatsappPublicNumber(now: number = Date.now()): Promise<string | null> {
  if (cached && now - cached.at < CACHE_MS) return cached.digits;
  try {
    const digits = await readFromMeta();
    if (digits !== null) cached = { digits, at: now };
    return digits;
  } catch (error) {
    if (cached) return cached.digits;
    throw error;
  }
}

/** Tests only. */
export function resetWhatsappPublicNumberCache(): void {
  cached = null;
}
