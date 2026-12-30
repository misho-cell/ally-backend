import { query } from '../db/postgres/client';

/**
 * Misho, 25 Oct: users struggle to see the app's notifications and use
 * WhatsApp more, so a person may choose to get Netai's messages there. The
 * choice is theirs alone; nothing Netai starts goes to WhatsApp for anyone who
 * has not chosen it.
 *
 * Lika's task, 30 Dec (through Misho): the choice is asked once, on the site
 * before the chat opens or in the chat at the first message, and both read and
 * write this one status per person. Besides yes and no a person may put it off
 * („მოგვიანებით"); every choice is kept in whatsapp_consent_events, with the
 * wording it answered.
 */
const QUERY_TIMEOUT_MS = 4_000;

export enum ConsentSource {
  Profile = 'profile',
  WhatsAppStop = 'whatsapp_stop',
  /** #8713 part 3: the box on the sign-up form, ticked when the member signed up. */
  Signup = 'signup',
  /** Lika, 30 Dec: the question on the site, after the code and before the chat. */
  Site = 'site',
  /** Lika, 30 Dec: the chat's own question, answered with its button. */
  WhatsAppButton = 'whatsapp_button',
  /** Lika, 30 Dec: the chat's own question, answered in words. */
  WhatsAppText = 'whatsapp_text',
  /** The chat's question was asked; no choice yet. */
  WhatsAppQuestion = 'whatsapp_question',
}

/** The wording each question showed, kept with the answer to it. */
export enum ConsentTextVersion {
  Site = 'site-2026-12-30',
  Chat = 'chat-2026-12-30',
}

export enum ConsentChoice {
  Granted = 'granted',
  Declined = 'declined',
  Postponed = 'postponed',
}

/** Where a person stands: chose yes, chose no (or took it back), put it off, or never answered. */
export enum ConsentStatus {
  Granted = 'granted',
  Declined = 'declined',
  Postponed = 'postponed',
  None = 'none',
}

export interface WhatsAppConsent {
  readonly opted_in: boolean;
  readonly opted_in_at: string | null;
  readonly opted_out_at: string | null;
  /** When Netai's welcome went out in WhatsApp; null when it never has. */
  readonly welcome_sent_at: string | null;
  /** #8713: notifications go to WhatsApp only, not to the app as well. */
  readonly whatsapp_only: boolean;
  readonly postponed_at: string | null;
  readonly chat_asked_at: string | null;
  readonly chat_answered_at: string | null;
}

const NEVER_CHOSEN: WhatsAppConsent = {
  opted_in: false,
  opted_in_at: null,
  opted_out_at: null,
  welcome_sent_at: null,
  whatsapp_only: false,
  postponed_at: null,
  chat_asked_at: null,
  chat_answered_at: null,
};

const CONSENT_COLUMNS =
  'opted_in, opted_in_at, opted_out_at, welcome_sent_at, whatsapp_only, postponed_at, chat_asked_at, chat_answered_at';

/** Pure: the status a stored row stands for. */
export function consentStatusOf(consent: WhatsAppConsent): ConsentStatus {
  if (consent.opted_in) return ConsentStatus.Granted;
  if (consent.opted_out_at !== null) return ConsentStatus.Declined;
  if (consent.postponed_at !== null) return ConsentStatus.Postponed;
  return ConsentStatus.None;
}

/** Pure: the site asks only a person who has made no choice anywhere. */
export function siteShouldAsk(consent: WhatsAppConsent): boolean {
  return consentStatusOf(consent) === ConsentStatus.None;
}

/**
 * Pure: the chat asks once, a person who has neither said yes nor no — one
 * who never chose, or put it off on the site.
 */
export function chatShouldAsk(consent: WhatsAppConsent): boolean {
  const status = consentStatusOf(consent);
  const open = status === ConsentStatus.None || status === ConsentStatus.Postponed;
  return open && consent.chat_asked_at === null;
}

/** Pure: the chat's question was asked and nothing has come back to it yet. */
export function chatQuestionWaiting(consent: WhatsAppConsent): boolean {
  return (
    consent.chat_asked_at !== null &&
    consent.chat_answered_at === null &&
    !consent.opted_in &&
    consent.opted_out_at === null
  );
}

export async function whatsappConsentOf(userId: number): Promise<WhatsAppConsent> {
  const result = await query<WhatsAppConsent>(
    `SELECT ${CONSENT_COLUMNS} FROM whatsapp_consent WHERE user_id = $1 LIMIT 1`,
    [userId],
    QUERY_TIMEOUT_MS,
  );
  return result.rows[0] ?? NEVER_CHOSEN;
}

/**
 * Records a yes or a no, with when, where and to which wording, and writes it
 * into the history in the same statement.
 */
export async function setWhatsappConsent(
  userId: number,
  optedIn: boolean,
  source: ConsentSource,
  textVersion: ConsentTextVersion | null = null,
): Promise<WhatsAppConsent> {
  const result = await query<WhatsAppConsent>(
    `WITH saved AS (
       INSERT INTO whatsapp_consent
              (user_id, opted_in, opted_in_at, opted_out_at, source, text_version, updated_at)
       VALUES ($1, $2, CASE WHEN $2 THEN NOW() END, CASE WHEN NOT $2 THEN NOW() END, $3, $4, NOW())
       ON CONFLICT (user_id) DO UPDATE SET
         opted_in     = EXCLUDED.opted_in,
         opted_in_at  = CASE WHEN EXCLUDED.opted_in THEN NOW() ELSE whatsapp_consent.opted_in_at END,
         opted_out_at = CASE WHEN EXCLUDED.opted_in THEN whatsapp_consent.opted_out_at ELSE NOW() END,
         source       = EXCLUDED.source,
         text_version = COALESCE(EXCLUDED.text_version, whatsapp_consent.text_version),
         updated_at   = NOW()
       RETURNING ${CONSENT_COLUMNS}
     ), logged AS (
       INSERT INTO whatsapp_consent_events (user_id, choice, source, text_version)
       VALUES ($1, CASE WHEN $2 THEN $5 ELSE $6 END, $3, $4)
     )
     SELECT * FROM saved`,
    [userId, optedIn, source, textVersion, ConsentChoice.Granted, ConsentChoice.Declined],
    QUERY_TIMEOUT_MS,
  );
  return result.rows[0];
}

/** Records „later": no yes, no no, and the site does not ask again. */
export async function postponeWhatsappConsent(
  userId: number,
  source: ConsentSource,
  textVersion: ConsentTextVersion,
): Promise<WhatsAppConsent> {
  const result = await query<WhatsAppConsent>(
    `WITH saved AS (
       INSERT INTO whatsapp_consent (user_id, opted_in, postponed_at, source, text_version, updated_at)
       VALUES ($1, FALSE, NOW(), $2, $3, NOW())
       ON CONFLICT (user_id) DO UPDATE SET
         postponed_at = NOW(), source = EXCLUDED.source,
         text_version = EXCLUDED.text_version, updated_at = NOW()
       RETURNING ${CONSENT_COLUMNS}
     ), logged AS (
       INSERT INTO whatsapp_consent_events (user_id, choice, source, text_version)
       VALUES ($1, $4, $2, $3)
     )
     SELECT * FROM saved`,
    [userId, source, textVersion, ConsentChoice.Postponed],
    QUERY_TIMEOUT_MS,
  );
  return result.rows[0];
}

/** True only for a person who has chosen WhatsApp and not taken it back. Fails towards false. */
export async function hasWhatsappConsent(userId: number): Promise<boolean> {
  try {
    return (await whatsappConsentOf(userId)).opted_in;
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn(`[whatsapp] consent of ${userId} not read:`, (err as Error).message);
    return false;
  }
}

/**
 * #8713 part 2 (Tornike, 4 Nov): WhatsApp only, or the app as well. Null when
 * the member has not chosen WhatsApp: there is nothing to make „only".
 */
export async function setWhatsappOnly(
  userId: number,
  only: boolean,
): Promise<WhatsAppConsent | null> {
  const result = await query<WhatsAppConsent>(
    `UPDATE whatsapp_consent SET whatsapp_only = $2, updated_at = NOW()
      WHERE user_id = $1 AND opted_in = TRUE
      RETURNING ${CONSENT_COLUMNS}`,
    [userId, only],
    QUERY_TIMEOUT_MS,
  );
  return result.rows[0] ?? null;
}

/** True for a member who chose WhatsApp and WhatsApp only. Fails towards false (the app keeps notifying). */
export async function notifiesOnlyInWhatsapp(userId: number): Promise<boolean> {
  try {
    const consent = await whatsappConsentOf(userId);
    return consent.opted_in && consent.whatsapp_only;
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn(`[whatsapp] only-setting of ${userId} not read:`, (err as Error).message);
    return false;
  }
}
