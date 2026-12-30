import { Router, Request, Response } from 'express';
import { body, param, validationResult } from 'express-validator';
import {
  authenticateJwt,
  requireUserRole,
  AuthenticatedRequest,
} from '../middleware/auth.middleware';
import { query } from '../../db/postgres/client';
import {
  getDimensions,
  getNextQuestion,
  getAssumptions,
  recordAnswer,
} from '../../services/partH.service';
import { ApiResponse } from '../../types';
import {
  ConsentChoice,
  ConsentSource,
  ConsentTextVersion,
  consentStatusOf,
  postponeWhatsappConsent,
  setWhatsappConsent,
  setWhatsappOnly,
  siteShouldAsk,
  whatsappConsentOf,
} from '../../services/whatsappConsent.service';
import { whatsappChannelOn } from '../../services/whatsappChannel.service';
import { WelcomeStatus, welcomeInWhatsapp } from '../../services/whatsappWelcome.service';
import { matchExistingContacts, ExistingContactMatch } from '../../services/contacts.service';
import { rateLimit } from '../middleware/rateLimit.middleware';
import { inviteLinkForScreen } from '../../services/referralLink.service';
import { blockedListForScreen, unblockByRef } from '../../services/block.service';
import { peopleSettings, removeOwnBoundary } from '../../services/peopleSettings.service';
import { coreQuestions, questionLanguage } from '../../services/coreQuestions.service';
import { MAX_LINK_CHARS, profileLinkRule } from '../validators/profileLinkRule';
import { asRunLanguage } from '../../services/runLanguage';
import {
  getOnboardingStatus,
  markOnboardingSkipped,
  OnboardingStatus,
} from '../../services/onboarding.service';
import {
  listPrivateContext,
  deletePrivateContextKeys,
} from '../../services/userPrivateContext.service';
import {
  getUserNotes,
  deleteUserNotes,
  getTonePreference,
  setTonePreference,
  clearTonePreference,
} from '../../services/userNotes.service';
import { getUserProfile, deleteUserProfileFields } from '../../services/userProfile.service';
import { deleteAnswerRule, listAnswerRules } from '../../services/answerRules.service';

interface ProfileData {
  readonly name: string;
  readonly phone: string | null;
  readonly employer: string | null;
  readonly job_position: string | null;
  readonly city: string | null;
  /** #504: one link the person chose to show — LinkedIn, a website. */
  readonly link: string | null;
  /** The owner's own name for their assistant; null means the default. */
  readonly assistant_name: string | null;
  readonly subscription_tier: string;
  readonly subscription_status: string;
  readonly trial_ends_at: string | null;
  readonly current_period_ends_at: string | null;
  /**
   * When the status last moved. Only interesting while it reads `past_due`:
   * the grace period for a failed card is counted from here, so the screen can
   * say how long is left instead of letting access stop without warning.
   */
  readonly subscription_status_changed_at: string | null;
  /**
   * Row 228 — the subscription is running out rather than renewing. Stripe
   * keeps the STATUS at `trialing` or `active` when somebody cancels at period
   * end, so without this the screen cannot tell a cancelled account from one
   * about to be charged, and account 4511 was told its payment was automatic
   * on the day it cancelled. When true, `cancels_at` is the day it stops and
   * is the date to show instead of a renewal.
   */
  readonly cancel_at_period_end: boolean;
  readonly cancels_at: string | null;
  /** Minted on first read — the invite currency (founder decision F.1). */
  referral_code?: string | null;
}

// The public fields a user may edit about THEMSELVES (Lika's item 9: "the
// user can see and correct what the product knows about them" — a data-access
// right, not a nicety). Photo upload needs a storage decision and is not here.

/** The frontend's item 3: the owner's own name for their assistant (migration 240). */
export const ASSISTANT_NAME_MAX_CHARS = 40;

const EDITABLE_FIELDS = [
  { key: 'name', column: 'name', maxLen: 80 },
  { key: 'employer', column: 'employer', maxLen: 120 },
  { key: 'job_position', column: '"jobPosition"', maxLen: 120 },
  { key: 'city', column: 'city', maxLen: 80 },
  { key: 'link', column: 'profile_link', maxLen: MAX_LINK_CHARS },
  { key: 'assistant_name', column: 'assistant_name', maxLen: ASSISTANT_NAME_MAX_CHARS },
] as const;

/**
 * The value a profile field is written as: trimmed and capped. The name cannot
 * be cleared (undefined: the field is skipped), because asks introduce the
 * sender by it. An empty assistant name means the default, so it is stored as
 * null, never as an empty name the model would be told to answer to.
 */
export function profileFieldValue(
  key: string,
  raw: unknown,
  maxLen: number,
): string | null | undefined {
  const value = raw === null ? null : String(raw).trim().slice(0, maxLen);
  if (key === 'name') return value === null || value === '' ? undefined : value;
  if (key === 'assistant_name' && value === '') return null;
  return value;
}

/** #505: unblocking is a person tidying their own list; a burst is a script. */
const UNBLOCKS_PER_MINUTE = 30;

const profileRouter = Router();

// FT-6: the client had no way to ask "has this person finished the contacts
// step?" and was about to infer it from whether any thread exists — a proxy
// that is wrong in both directions. This is the server's own answer, the same
// rule that decides which prompt mode the person gets, so the two sides can
// never disagree after a refresh.
// Ticket 9 Task 19.3/19.4: the assistant writes to the private-context store
// and the saved notes on its own, and until now nobody — not the person, not
// an admin — could read the store back or remove a line. A memory nobody can
// inspect is not a memory, it is a leak with a long half-life.
// Ticket 11 Task 9 (optional, P2): „how Netai talks to you" — the same tone
// preference the assistant honours when the user says it in chat, readable and
// editable outside the chat. One preference note with a fixed prefix.
//   GET    /profile/tone           → { tone: string | null, note_id }
//   PUT    /profile/tone { tone }  → saves (replaces) it
//   DELETE /profile/tone           → back to the default voice
const INVITE_LINK_PER_MINUTE = 20;

// Row 320: the invite link straight from the server — no model run, no task.
// For a one-tap share button on the screen.
//   GET /profile/invite-link → { link, code, share_text }
profileRouter.get(
  '/invite-link',
  authenticateJwt,
  requireUserRole,
  rateLimit({ windowMs: 60_000, max: INVITE_LINK_PER_MINUTE }),
  async (req: Request, res: Response<ApiResponse<unknown>>): Promise<void> => {
    try {
      const userId = String((req as AuthenticatedRequest).user.userId);
      // The language the person picked in the app, when it says (row 320).
      const out = await inviteLinkForScreen(userId, asRunLanguage(req.get('X-Locale')));
      if (out.status === 404) {
        res.status(404).json({ success: false, error: out.error });
        return;
      }
      res.status(200).json({
        success: true,
        data: { link: out.link, code: out.code, share_text: out.share_text },
      });
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error('[GET /profile/invite-link]', error);
      res.status(500).json({ success: false, error: 'სერვერის შეცდომა' });
    }
  },
);

profileRouter.get(
  '/tone',
  authenticateJwt,
  requireUserRole,
  async (req: Request, res: Response<ApiResponse<unknown>>): Promise<void> => {
    try {
      const userId = String((req as AuthenticatedRequest).user.userId);
      const pref = await getTonePreference(userId);
      res.status(200).json({
        success: true,
        data: { tone: pref?.tone ?? null, note_id: pref?.id ?? null },
      });
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error('[GET /profile/tone]', error);
      res.status(500).json({ success: false, error: 'სერვერის შეცდომა' });
    }
  },
);

profileRouter.put(
  '/tone',
  authenticateJwt,
  requireUserRole,
  async (req: Request, res: Response<ApiResponse<unknown>>): Promise<void> => {
    const body = req.body as { tone?: unknown };
    const tone = typeof body.tone === 'string' ? body.tone.trim() : '';
    if (tone === '') {
      res.status(400).json({ success: false, error: 'tone აუცილებელია' });
      return;
    }
    try {
      const userId = String((req as AuthenticatedRequest).user.userId);
      const saved = await setTonePreference(userId, tone);
      res.status(200).json({ success: true, data: { tone: saved.tone, note_id: saved.id } });
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error('[PUT /profile/tone]', error);
      res.status(500).json({ success: false, error: 'სერვერის შეცდომა' });
    }
  },
);

profileRouter.delete(
  '/tone',
  authenticateJwt,
  requireUserRole,
  async (req: Request, res: Response<ApiResponse<unknown>>): Promise<void> => {
    try {
      const userId = String((req as AuthenticatedRequest).user.userId);
      const { deleted } = await clearTonePreference(userId);
      res.status(200).json({ success: true, data: { deleted } });
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error('[DELETE /profile/tone]', error);
      res.status(500).json({ success: false, error: 'სერვერის შეცდომა' });
    }
  },
);

// Board #505: the people this owner blocked, and unblocking one of them.
// Referred to by the block row's id; no phone number reaches the client.
//   GET    /profile/blocked       → { blocked: [{ ref, name, blocked_at }] }
//   DELETE /profile/blocked/:ref  → { unblocked: true } | 404
// Under /profile rather than /contacts on purpose: the contacts router requires
// a subscription, and seeing or undoing your own blocks must not.
/**
 * The frontend's 14 Oct 14:10Z item 2 („ადამიანების პარამეტრები"): the people
 * kept out of a goal and the topics not to be asked about, each with its id.
 *
 *   GET    /profile/people-settings  { exclusions: [{ id, contact_id, name, excluded_for, reason }],
 *                                       boundaries: [{ id, topic, terms }] }
 *   DELETE /profile/boundaries/:id   the whole topic taken back; 404 if not theirs
 * An exclusion is taken back on the contact: DELETE /contacts/:contact_id/exclusions/:id.
 */
profileRouter.get(
  '/people-settings',
  authenticateJwt,
  requireUserRole,
  async (req: Request, res: Response) => {
    try {
      const userId = Number((req as AuthenticatedRequest).user.userId);
      res.status(200).json({ success: true, data: await peopleSettings(userId) });
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error('[GET /profile/people-settings]', (error as Error).message);
      res.status(500).json({ success: false, error: 'Could not read the settings' });
    }
  },
);

profileRouter.delete(
  '/boundaries/:id',
  authenticateJwt,
  requireUserRole,
  param('id').isInt({ min: 1 }),
  async (req: Request, res: Response) => {
    if (!validationResult(req).isEmpty()) {
      res.status(400).json({ success: false, error: 'id must be a positive integer' });
      return;
    }
    try {
      const userId = Number((req as AuthenticatedRequest).user.userId);
      const removed = await removeOwnBoundary(userId, Number(req.params.id));
      res
        .status(removed ? 200 : 404)
        .json(
          removed
            ? { success: true, data: { removed } }
            : { success: false, error: 'No such boundary' },
        );
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error('[DELETE /profile/boundaries/:id]', (error as Error).message);
      res.status(500).json({ success: false, error: 'Could not remove the boundary' });
    }
  },
);

profileRouter.get(
  '/blocked',
  authenticateJwt,
  requireUserRole,
  async (req: Request, res: Response<ApiResponse<unknown>>): Promise<void> => {
    try {
      const userId = String((req as AuthenticatedRequest).user.userId);
      res
        .status(200)
        .json({ success: true, data: { blocked: await blockedListForScreen(userId) } });
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error('[GET /profile/blocked]', error);
      res.status(500).json({ success: false, error: 'სერვერის შეცდომა' });
    }
  },
);

profileRouter.delete(
  '/blocked/:ref',
  authenticateJwt,
  requireUserRole,
  rateLimit({ windowMs: 60_000, max: UNBLOCKS_PER_MINUTE }),
  param('ref').isInt({ min: 1 }),
  async (req: Request, res: Response<ApiResponse<unknown>>): Promise<void> => {
    if (!validationResult(req).isEmpty()) {
      res.status(400).json({ success: false, error: 'არასწორი ჩანაწერი' });
      return;
    }
    try {
      const userId = String((req as AuthenticatedRequest).user.userId);
      const unblocked = await unblockByRef(userId, Number(req.params.ref));
      if (!unblocked) {
        res.status(404).json({ success: false, error: 'ასეთი დაბლოკილი ადამიანი ვერ მოიძებნა' });
        return;
      }
      res.status(200).json({ success: true, data: { unblocked: true } });
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error('[DELETE /profile/blocked/:ref]', error);
      res.status(500).json({ success: false, error: 'სერვერის შეცდომა' });
    }
  },
);

profileRouter.get(
  '/memory',
  authenticateJwt,
  requireUserRole,
  async (req: Request, res: Response<ApiResponse<unknown>>): Promise<void> => {
    try {
      const userId = String((req as AuthenticatedRequest).user.userId);
      const [context, notes, profile] = await Promise.all([
        listPrivateContext(userId),
        getUserNotes(userId),
        getUserProfile(userId),
      ]);
      res.status(200).json({
        success: true,
        data: { private_context: context, notes, profile },
      });
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error('[GET /profile/memory]', error);
      res.status(500).json({ success: false, error: 'სერვერის შეცდომა' });
    }
  },
);

profileRouter.delete(
  '/memory',
  authenticateJwt,
  requireUserRole,
  async (req: Request, res: Response<ApiResponse<unknown>>): Promise<void> => {
    try {
      const userId = String((req as AuthenticatedRequest).user.userId);
      const body = req.body as {
        context_keys?: unknown;
        note_ids?: unknown;
        profile_keys?: unknown;
      };
      const keys = Array.isArray(body.context_keys) ? body.context_keys.map(String) : [];
      const noteIds = Array.isArray(body.note_ids)
        ? body.note_ids.map(Number).filter((n) => Number.isFinite(n))
        : [];
      const profileKeys = Array.isArray(body.profile_keys) ? body.profile_keys.map(String) : [];
      if (keys.length === 0 && noteIds.length === 0 && profileKeys.length === 0) {
        res.status(400).json({ success: false, error: 'context_keys ან note_ids აუცილებელია' });
        return;
      }
      const [context, notes, profile] = await Promise.all([
        deletePrivateContextKeys(userId, keys),
        deleteUserNotes(userId, noteIds),
        deleteUserProfileFields(userId, profileKeys),
      ]);
      res.status(200).json({
        success: true,
        data: {
          context_deleted: context.deleted,
          notes_deleted: notes.deleted,
          profile_deleted: profile.deleted,
        },
      });
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error('[DELETE /profile/memory]', error);
      res.status(500).json({ success: false, error: 'სერვერის შეცდომა' });
    }
  },
);

profileRouter.get(
  '/onboarding',
  authenticateJwt,
  requireUserRole,
  async (req: Request, res: Response<ApiResponse<OnboardingStatus>>): Promise<void> => {
    try {
      const userId = (req as AuthenticatedRequest).user.userId;
      res.status(200).json({ success: true, data: await getOnboardingStatus(String(userId)) });
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error('[GET /profile/onboarding]', error);
      res.status(500).json({ success: false, error: 'სერვერის შეცდომა' });
    }
  },
);

// A deliberate "skip" was kept only on the client, so "has not done it yet"
// and "decided not to" looked identical on the next device — and re-asking
// read as the app forgetting. Idempotent: the first skip keeps its timestamp.
profileRouter.post(
  '/onboarding/skip',
  authenticateJwt,
  requireUserRole,
  async (req: Request, res: Response<ApiResponse<OnboardingStatus>>): Promise<void> => {
    try {
      const userId = (req as AuthenticatedRequest).user.userId;
      res.status(200).json({ success: true, data: await markOnboardingSkipped(String(userId)) });
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error('[POST /profile/onboarding/skip]', error);
      res.status(500).json({ success: false, error: 'სერვერის შეცდომა' });
    }
  },
);

profileRouter.get(
  '/',
  authenticateJwt,
  requireUserRole,
  async (req: Request, res: Response<ApiResponse<ProfileData>>): Promise<void> => {
    try {
      const userId = (req as AuthenticatedRequest).user.userId;

      const result = await query<ProfileData>(
        `SELECT u.name,
                up.phone,
                u.employer,
                u."jobPosition" AS job_position,
                u.city,
                u.profile_link AS link,
                u.assistant_name,
                u.subscription_tier,
                u.subscription_status,
                u.trial_ends_at,
                u.current_period_ends_at,
                u.subscription_status_changed_at,
                u.cancel_at_period_end,
                u.cancels_at
         FROM "User" u
         LEFT JOIN "UserPhone" up ON up."userId" = u.id
         WHERE u.id = $1
         LIMIT 1`,
        [userId],
      );

      const row = result.rows[0];
      if (!row) {
        res.status(404).json({ success: false, error: 'მომხმარებელი ვერ მოიძებნა' });
        return;
      }

      // Minted on first read (founder decision F.1: invites go by code).
      const { getOrCreateReferralCode } = await import('../../services/referralCode.service');
      const referralCode = await getOrCreateReferralCode(userId).catch(() => null);
      res.status(200).json({ success: true, data: { ...row, referral_code: referralCode } });
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('[GET /profile]', err);
      res.status(500).json({ success: false, error: 'სერვერის შეცდომა' });
    }
  },
);

// Edit the public profile fields. PATCH semantics: only the keys present in
// the body change; an explicit null clears a field (name may not be cleared —
// the ask flow introduces the sender by it).

// Ticket 7 task 16, second half (F6): the user's OWN old-Ally colour counts,
// self-service — the same numbers the admin sees in tiersByColour, scoped to
// the caller. The frontend renders this as the colour table on /profile/data.
profileRouter.get(
  '/network-tiers',
  authenticateJwt,
  requireUserRole,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = (req as AuthenticatedRequest).user.userId;
      const result = await query<{ label: string; count: string }>(
        `SELECT tier AS label, COUNT(*) AS count FROM human_relationship_tiers
         WHERE user_id = $1::int GROUP BY tier ORDER BY COUNT(*) DESC`,
        [userId],
      );
      res.status(200).json({
        success: true,
        data: { tiers: result.rows.map((r) => ({ label: r.label, count: Number(r.count) })) },
      });
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error('[profile network-tiers] error:', error);
      res.status(500).json({ success: false, error: 'სერვერის შეცდომა' });
    }
  },
);

profileRouter.patch(
  '/',
  authenticateJwt,
  requireUserRole,
  body('name').optional().isString().trim().isLength({ min: 1, max: 80 }),
  body('employer').optional({ nullable: true }).isString().trim().isLength({ max: 120 }),
  body('job_position').optional({ nullable: true }).isString().trim().isLength({ max: 120 }),
  body('city').optional({ nullable: true }).isString().trim().isLength({ max: 80 }),
  body('assistant_name')
    .optional({ nullable: true })
    .isString()
    .trim()
    .isLength({ max: ASSISTANT_NAME_MAX_CHARS }),
  profileLinkRule(),
  async (req: Request, res: Response<ApiResponse<unknown>>): Promise<void> => {
    if (!validationResult(req).isEmpty()) {
      res.status(400).json({ success: false, error: 'არასწორი ველები' });
      return;
    }
    try {
      const userId = (req as AuthenticatedRequest).user.userId;
      const bodyData = req.body as Record<string, unknown>;
      const assignments: string[] = [];
      const params: unknown[] = [userId];
      for (const field of EDITABLE_FIELDS) {
        if (!(field.key in bodyData)) continue;
        const value = profileFieldValue(field.key, bodyData[field.key], field.maxLen);
        if (value === undefined) continue;
        params.push(value);
        assignments.push(`${field.column} = $${params.length}`);
      }
      if (assignments.length === 0) {
        res.status(400).json({ success: false, error: 'გადმოეცი ერთი ველი მაინც' });
        return;
      }
      await query(`UPDATE "User" SET ${assignments.join(', ')} WHERE id = $1`, params);
      res.status(200).json({ success: true, data: { updated: assignments.length } });
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('[PATCH /profile]', err);
      res.status(500).json({ success: false, error: 'სერვერის შეცდომა' });
    }
  },
);

// --- Profile photo (Lika's item 9) ------------------------------------------
// Stored in Postgres (migration 058): one image per user, small and capped —
// see the migration comment for why not an object store.
const MAX_AVATAR_BYTES = 300 * 1024;
const ALLOWED_AVATAR_MIME = new Set(['image/jpeg', 'image/png', 'image/webp']);

/**
 * Misho, 25 Oct: Netai's messages in WhatsApp, by the person's own choice.
 *   GET /profile/whatsapp                    → { opted_in, opted_in_at, opted_out_at, channel_on,
 *     status: granted | declined | postponed | none, site_should_ask }
 *   PUT /profile/whatsapp { opted_in: bool } → the same, after the change,
 *     with `welcome_status` (see whatsappWelcome) when the switch went from
 *     off to on, null otherwise
 * `channel_on` says whether Netai is sending through WhatsApp yet; a choice
 * made before it is on is kept and holds the day it is.
 */
profileRouter.get(
  '/whatsapp',
  authenticateJwt,
  requireUserRole,
  async (req: Request, res: Response<ApiResponse<unknown>>): Promise<void> => {
    try {
      const userId = Number((req as AuthenticatedRequest).user.userId);
      const consent = await whatsappConsentOf(userId);
      res.status(200).json({
        success: true,
        data: {
          ...consent,
          status: consentStatusOf(consent),
          site_should_ask: siteShouldAsk(consent),
          channel_on: await whatsappChannelOn(),
        },
      });
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('[GET /profile/whatsapp]', err);
      res.status(500).json({ success: false, error: 'სერვერის შეცდომა' });
    }
  },
);

profileRouter.put(
  '/whatsapp',
  authenticateJwt,
  requireUserRole,
  // A JSON true or false only: a string "true" would otherwise be saved as a no.
  body('opted_in').custom((value: unknown) => typeof value === 'boolean'),
  async (req: Request, res: Response<ApiResponse<unknown>>): Promise<void> => {
    if (!validationResult(req).isEmpty()) {
      res.status(400).json({ success: false, error: 'opted_in უნდა იყოს true ან false' });
      return;
    }
    try {
      const userId = Number((req as AuthenticatedRequest).user.userId);
      const optedIn = req.body.opted_in === true;
      const before = await whatsappConsentOf(userId);
      const changed = await setWhatsappConsent(userId, optedIn, ConsentSource.Profile);
      const turnedOn = optedIn && !before.opted_in;
      const welcome = turnedOn ? await welcomeInWhatsapp(userId) : null;
      const consent = welcome === WelcomeStatus.Sent ? await whatsappConsentOf(userId) : changed;
      res.status(200).json({
        success: true,
        data: { ...consent, channel_on: await whatsappChannelOn(), welcome_status: welcome },
      });
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('[PUT /profile/whatsapp]', err);
      res.status(500).json({ success: false, error: 'სერვერის შეცდომა' });
    }
  },
);

/**
 * Lika's task, 30 Dec: the site's question, after the code and before the
 * chat opens. „ვეთანხმები" records a yes, „მოგვიანებით" records the choice as
 * put off; either way the site then opens the chat. No welcome goes: the
 * person is on their way into the chat already.
 *   PUT /profile/whatsapp/choice { choice: 'granted' | 'postponed' } → as GET /profile/whatsapp
 */
const SITE_CHOICES: readonly string[] = [ConsentChoice.Granted, ConsentChoice.Postponed];

profileRouter.put(
  '/whatsapp/choice',
  authenticateJwt,
  requireUserRole,
  body('choice').isIn(SITE_CHOICES),
  async (req: Request, res: Response<ApiResponse<unknown>>): Promise<void> => {
    if (!validationResult(req).isEmpty()) {
      res.status(400).json({ success: false, error: 'choice უნდა იყოს granted ან postponed' });
      return;
    }
    try {
      const userId = Number((req as AuthenticatedRequest).user.userId);
      const consent =
        req.body.choice === ConsentChoice.Granted
          ? await setWhatsappConsent(userId, true, ConsentSource.Site, ConsentTextVersion.Site)
          : await postponeWhatsappConsent(userId, ConsentSource.Site, ConsentTextVersion.Site);
      res.status(200).json({
        success: true,
        data: { ...consent, status: consentStatusOf(consent), site_should_ask: false },
      });
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('[PUT /profile/whatsapp/choice]', err);
      res.status(500).json({ success: false, error: 'სერვერის შეცდომა' });
    }
  },
);

/**
 * #8713 part 2 (Tornike, 4 Nov): notifications on WhatsApp only, not the app's
 * as well. Only for a member who has chosen WhatsApp (409 otherwise).
 */
const WHATSAPP_ONLY_NOT_CHOSEN = 'ჯერ ჩართე შეტყობინებები WhatsApp-ში';

profileRouter.put(
  '/whatsapp/only',
  authenticateJwt,
  requireUserRole,
  body('whatsapp_only').custom((value: unknown) => typeof value === 'boolean'),
  async (req: Request, res: Response<ApiResponse<unknown>>): Promise<void> => {
    if (!validationResult(req).isEmpty()) {
      res.status(400).json({ success: false, error: 'whatsapp_only უნდა იყოს true ან false' });
      return;
    }
    try {
      const userId = Number((req as AuthenticatedRequest).user.userId);
      const consent = await setWhatsappOnly(userId, req.body.whatsapp_only === true);
      if (consent === null) {
        res.status(409).json({ success: false, error: WHATSAPP_ONLY_NOT_CHOSEN });
        return;
      }
      res
        .status(200)
        .json({ success: true, data: { ...consent, channel_on: await whatsappChannelOn() } });
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('[PUT /profile/whatsapp/only]', err);
      res.status(500).json({ success: false, error: 'სერვერის შეცდომა' });
    }
  },
);

profileRouter.put(
  '/photo',
  authenticateJwt,
  requireUserRole,
  body('mime').isString().trim(),
  body('data_base64').isString().isLength({ min: 1 }),
  async (req: Request, res: Response<ApiResponse<unknown>>): Promise<void> => {
    if (!validationResult(req).isEmpty()) {
      res.status(400).json({ success: false, error: 'mime და data_base64 აუცილებელია' });
      return;
    }
    try {
      const userId = (req as AuthenticatedRequest).user.userId;
      const { mime, data_base64: dataBase64 } = req.body as { mime: string; data_base64: string };
      if (!ALLOWED_AVATAR_MIME.has(mime)) {
        res.status(400).json({ success: false, error: 'დაშვებულია: JPEG, PNG, WebP' });
        return;
      }
      const data = Buffer.from(dataBase64, 'base64');
      if (data.length === 0 || data.length > MAX_AVATAR_BYTES) {
        res.status(400).json({
          success: false,
          error: `ფოტო უნდა იყოს 1 ბაიტიდან ${Math.floor(MAX_AVATAR_BYTES / 1024)}KB-მდე`,
        });
        return;
      }
      await query(
        `INSERT INTO user_avatars (user_id, mime, data)
         VALUES ($1::int, $2, $3)
         ON CONFLICT (user_id) DO UPDATE SET mime = $2, data = $3, updated_at = NOW()`,
        [userId, mime, data],
      );
      res.status(200).json({ success: true, data: { bytes: data.length } });
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('[PUT /profile/photo]', err);
      res.status(500).json({ success: false, error: 'სერვერის შეცდომა' });
    }
  },
);

profileRouter.get(
  '/photo',
  authenticateJwt,
  requireUserRole,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = (req as AuthenticatedRequest).user.userId;
      const result = await query<{ mime: string; data: Buffer }>(
        'SELECT mime, data FROM user_avatars WHERE user_id = $1::int LIMIT 1',
        [userId],
      );
      const row = result.rows[0];
      if (!row) {
        res.status(404).json({ success: false, error: 'ფოტო არ არის' });
        return;
      }
      res.status(200).set('Content-Type', row.mime).set('Cache-Control', 'private, max-age=300');
      res.send(row.data);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('[GET /profile/photo]', err);
      res.status(500).json({ success: false, error: 'სერვერის შეცდომა' });
    }
  },
);

profileRouter.delete(
  '/photo',
  authenticateJwt,
  requireUserRole,
  async (req: Request, res: Response<ApiResponse<unknown>>): Promise<void> => {
    try {
      const userId = (req as AuthenticatedRequest).user.userId;
      await query('DELETE FROM user_avatars WHERE user_id = $1::int', [userId]);
      res.status(200).json({ success: true, data: { deleted: true } });
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('[DELETE /profile/photo]', err);
      res.status(500).json({ success: false, error: 'სერვერის შეცდომა' });
    }
  },
);

// ─── The user's standing answer rules (Ticket 10 Task 22, D120) ──────────────
// Theirs to see and delete — the data page reads these. A rule is created only
// from the confirm turn of an incoming ask, never here.
profileRouter.get(
  '/answer-rules',
  authenticateJwt,
  requireUserRole,
  async (req: Request, res: Response<ApiResponse<unknown>>): Promise<void> => {
    try {
      const userId = (req as AuthenticatedRequest).user.userId;
      const rules = await listAnswerRules(userId);
      res.status(200).json({
        success: true,
        data: rules.map((r) => ({
          id: r.id,
          kind: r.kind,
          sample_question: r.sample_question,
          answer: r.answer,
          uses: r.uses,
          last_used_at: r.last_used_at,
          created_at: r.created_at,
        })),
      });
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('[GET /profile/answer-rules]', err);
      res.status(500).json({ success: false, error: 'სერვერის შეცდომა' });
    }
  },
);

profileRouter.delete(
  '/answer-rules/:id',
  authenticateJwt,
  requireUserRole,
  async (req: Request, res: Response<ApiResponse<unknown>>): Promise<void> => {
    const ruleId = Number(req.params.id);
    if (!Number.isInteger(ruleId) || ruleId <= 0) {
      res.status(400).json({ success: false, error: 'არასწორი id' });
      return;
    }
    try {
      const userId = (req as AuthenticatedRequest).user.userId;
      const deleted = await deleteAnswerRule(userId, ruleId);
      if (!deleted) {
        res.status(404).json({ success: false, error: 'ასეთი წესი არ არის' });
        return;
      }
      res.status(200).json({ success: true, data: { deleted: true } });
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('[DELETE /profile/answer-rules/:id]', err);
      res.status(500).json({ success: false, error: 'სერვერის შეცდომა' });
    }
  },
);

// ─── PART H (ticket 6 task 25): the personalisation surface ─────────────────
// Selector + dimensions + assumptions + answer recording, over migrations
// 061 + 069. All behave correctly on an empty bank.

profileRouter.get(
  '/dimensions',
  authenticateJwt,
  requireUserRole,
  async (req: Request, res: Response<ApiResponse<unknown>>): Promise<void> => {
    try {
      const userId = (req as AuthenticatedRequest).user.userId;
      res.status(200).json({ success: true, data: { dimensions: await getDimensions(userId) } });
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('[GET /profile/dimensions]', err);
      res.status(500).json({ success: false, error: 'სერვერის შეცდომა' });
    }
  },
);

/**
 * The frontend's 14 Oct 14:10Z item 4 (task 1917): the core questions together,
 * with which are answered. An answer goes through POST /profile/feedback
 * { question_id, free_text }.
 *
 *   GET /profile/questions?lang=ka|en|es
 *   200 { questions: [{ question_id, text, reason, answered, answer }] }
 */
profileRouter.get(
  '/questions',
  authenticateJwt,
  requireUserRole,
  async (req: Request, res: Response<ApiResponse<unknown>>): Promise<void> => {
    try {
      const userId = Number((req as AuthenticatedRequest).user.userId);
      const questions = await coreQuestions(userId, questionLanguage(req.query.lang));
      res.status(200).json({ success: true, data: { questions } });
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('[GET /profile/questions]', (err as Error).message);
      res.status(500).json({ success: false, error: 'სერვერის შეცდომა' });
    }
  },
);

profileRouter.get(
  '/next-question',
  authenticateJwt,
  requireUserRole,
  async (req: Request, res: Response<ApiResponse<unknown>>): Promise<void> => {
    try {
      const userId = (req as AuthenticatedRequest).user.userId;
      const surface = typeof req.query.surface === 'string' ? req.query.surface : 'any';
      const lang = typeof req.query.lang === 'string' ? req.query.lang : 'ka';
      const result = await getNextQuestion(userId, surface, lang);
      res.status(200).json({ success: true, data: result });
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('[GET /profile/next-question]', err);
      res.status(500).json({ success: false, error: 'სერვერის შეცდომა' });
    }
  },
);

profileRouter.get(
  '/assumptions',
  authenticateJwt,
  requireUserRole,
  async (req: Request, res: Response<ApiResponse<unknown>>): Promise<void> => {
    try {
      const userId = (req as AuthenticatedRequest).user.userId;
      res.status(200).json({ success: true, data: await getAssumptions(userId) });
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('[GET /profile/assumptions]', err);
      res.status(500).json({ success: false, error: 'სერვერის შეცდომა' });
    }
  },
);

profileRouter.post(
  '/feedback',
  authenticateJwt,
  requireUserRole,
  async (req: Request, res: Response<ApiResponse<unknown>>): Promise<void> => {
    try {
      const userId = (req as AuthenticatedRequest).user.userId;
      const body = req.body as {
        question_id?: string;
        option_ids?: unknown;
        free_text?: string;
        skipped?: boolean;
        surface?: string;
      };
      if (!body.question_id || typeof body.question_id !== 'string') {
        res.status(400).json({ success: false, error: 'question_id აუცილებელია' });
        return;
      }
      const optionIds = Array.isArray(body.option_ids) ? body.option_ids.map(String) : [];
      const outcome = await recordAnswer(userId, {
        questionId: body.question_id,
        optionIds,
        freeText: typeof body.free_text === 'string' ? body.free_text : undefined,
        skipped: body.skipped === true,
        surface: typeof body.surface === 'string' ? body.surface : undefined,
      });
      res
        .status(outcome.recorded ? 200 : 400)
        .json(
          outcome.recorded
            ? { success: true, data: outcome }
            : { success: false, error: outcome.error ?? 'ჩაწერა ვერ მოხერხდა' },
        );
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('[POST /profile/feedback]', err);
      res.status(500).json({ success: false, error: 'სერვერის შეცდომა' });
    }
  },
);

// Engine T4: "your people are here" — during sign-up, right after contact
// permission and BEFORE the full structured import, the registration
// screen checks which phones already belong to a member. No subscription
// gate (unlike /contacts/*) — a brand-new account has not chosen one yet.
//
// This is, in shape, a membership directory: send a phone, learn whether
// its owner is a member and what they're called. Live-caught (24 Aug): 200
// invented numbers in one call answered in under a second with no cap and
// no rate limit — exactly the input a purchased contact list would be, and
// this is the one route that could map it to real names, one account, one
// loop. Three independent guards, since this is a registration feature
// that never needs to run more than a handful of times per account:
//   1. a hard per-request cap (100, generous for a phonebook page);
//   2. a rate limit, keyed per account (the default 'auto' mode);
//   3. reachable only in the window right after an account is created —
//      an account past that window gets a plain refusal, not data.
const MATCH_EXISTING_CONTACTS_MAX_PHONES = 100;
const MATCH_EXISTING_CONTACTS_WINDOW_MS = 24 * 60 * 60_000;

profileRouter.post(
  '/match-existing-contacts',
  authenticateJwt,
  requireUserRole,
  rateLimit({ windowMs: 60 * 60_000, max: 10 }),
  body('phones')
    .isArray({ min: 1, max: MATCH_EXISTING_CONTACTS_MAX_PHONES })
    .withMessage(`phones must be an array of 1-${MATCH_EXISTING_CONTACTS_MAX_PHONES} items`),
  body('phones.*').isString(),
  async (req: Request, res: Response<ApiResponse<{ matches: ExistingContactMatch[] }>>) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      res.status(400).json({
        success: false,
        error: `phones must be a non-empty array of at most ${MATCH_EXISTING_CONTACTS_MAX_PHONES} items`,
      });
      return;
    }
    try {
      const userId = (req as AuthenticatedRequest).user.userId;
      const created = await query<{ createdAt: string }>(
        'SELECT "createdAt" FROM "User" WHERE id = $1 LIMIT 1',
        [userId],
      );
      const createdAt = created.rows[0]?.createdAt;
      const withinWindow =
        createdAt &&
        Date.now() - new Date(createdAt).getTime() <= MATCH_EXISTING_CONTACTS_WINDOW_MS;
      if (!withinWindow) {
        res.status(403).json({
          success: false,
          error: 'ეს ფუნქცია მხოლოდ რეგისტრაციის დროს არის ხელმისაწვდომი.',
        });
        return;
      }
      const { phones } = req.body as { phones: string[] };
      const matches = await matchExistingContacts(phones);
      res.status(200).json({ success: true, data: { matches } });
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('[POST /profile/match-existing-contacts]', err);
      res.status(500).json({ success: false, error: 'სერვერის შეცდომა' });
    }
  },
);

export default profileRouter;
