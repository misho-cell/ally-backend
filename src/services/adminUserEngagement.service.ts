import { query } from '../db/postgres/client';
import { NETAI_LIVE_STATUSES } from './netaiMembership';
import { REVERSE_TIE_SOURCE } from './reverseTieSource';
import { SESSION_IDLE_MINUTES } from './appSessions.service';

/**
 * Lika, 23 Dec („მომხმარებლების აქტივობა ადმინკაში"): on any day, who came
 * into Netai and when, what they wrote, what they got back, and where it
 * stopped. The admin user page could not say most of it:
 *
 *   - „მესიჯები" counted every row Netai keeps, its own lines included, so
 *     204 accounts showed messages while having never written one, and the
 *     first/last fields beside it (the person's own) stood empty.
 *   - nothing said when an old Ally account first came into Netai, as
 *     distinct from when the account row was made.
 *   - no sessions, no durations, nothing unanswered.
 *
 * Everything here is counted from the person's side. „Came into Netai" is
 * the earliest thing they did themselves: a message they wrote, a signed-in
 * web visit, or a search. A row Netai wrote on their account is not them.
 */

const QUERY_TIMEOUT_MS = 15_000;
/** A person's line younger than this may still be getting its answer. */
export const UNANSWERED_GRACE_MINUTES = 10;
export const RECENT_SESSIONS_LIMIT = 20;
export const RECENT_THREADS_LIMIT = 20;
export const RECENT_UPLOADS_LIMIT = 10;
export const RECENT_UPLOAD_LINKS_LIMIT = 5;
export const UNANSWERED_LIST_LIMIT = 50;

export interface NetaiPresence {
  readonly firstEntryAt: string | null;
  readonly lastActivityAt: string | null;
  /** The old Ally app's own last sign-in; Netai never writes it. */
  readonly allyLastLoginAt: string | null;
}

export interface MessageCounts {
  readonly userMessages: number;
  readonly assistantMessages: number;
  readonly unanswered: number;
}

export interface ConversationSession {
  readonly startedAt: string;
  readonly endedAt: string;
  readonly minutes: number;
  readonly userMessages: number;
  readonly assistantMessages: number;
}

export interface SessionSummary {
  readonly total: number;
  readonly totalMinutes: number;
  readonly idleMinutes: number;
  readonly recent: readonly ConversationSession[];
}

export interface ThreadDuration {
  readonly threadId: number;
  readonly title: string | null;
  readonly type: string | null;
  readonly startedAt: string;
  readonly endedAt: string;
  readonly minutes: number;
  readonly userMessages: number;
  readonly assistantMessages: number;
}

export enum RegistrationStep {
  Account = 'account',
  Phone = 'phone',
  Name = 'name',
  Subscription = 'subscription',
  Contacts = 'contacts',
  FirstMessage = 'first_message',
}

export interface RegistrationStatus {
  /** Phone, name and a live subscription: what Netai needs to serve them. */
  readonly complete: boolean;
  readonly steps: Readonly<Record<RegistrationStep, boolean>>;
  readonly ownContacts: number;
}

export interface ContactUpload {
  readonly at: string;
  readonly source: string;
  readonly requested: number;
  readonly imported: number;
  readonly skipped: number;
  readonly inProgress: boolean;
}

export interface ContactUploadLink {
  readonly createdAt: string;
  readonly usedAt: string | null;
  readonly expiresAt: string;
}

export interface UserEngagement {
  readonly presence: NetaiPresence;
  readonly messages: MessageCounts;
  readonly sessions: SessionSummary;
  readonly threads: readonly ThreadDuration[];
  readonly registration: RegistrationStatus;
  readonly uploads: readonly ContactUpload[];
  readonly uploadLinks: readonly ContactUploadLink[];
}

export interface UnansweredMessage {
  readonly threadId: number | null;
  readonly content: string;
  readonly createdAt: string;
}

function iso(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  return new Date(String(value)).toISOString();
}

function isoOrThrow(value: unknown): string {
  const out = iso(value);
  if (out === null) throw new Error('a required timestamp was empty');
  return out;
}

function num(value: unknown): number {
  return Number(value ?? 0);
}

/** The earliest (or latest) of several optional instants; null when all are. */
export function pickInstant(values: readonly unknown[], latest: boolean): string | null {
  const times = values
    .map(iso)
    .filter((v): v is string => v !== null)
    .map((v) => new Date(v).getTime());
  if (times.length === 0) return null;
  return new Date(latest ? Math.max(...times) : Math.min(...times)).toISOString();
}

interface PresenceRow {
  first_message: unknown;
  last_message: unknown;
  first_session: unknown;
  last_session: unknown;
  first_search: unknown;
  last_search: unknown;
  ally_last_login: unknown;
}

export async function netaiPresence(userId: number): Promise<NetaiPresence> {
  const result = await query<PresenceRow>(
    `SELECT
       (SELECT MIN(created_at) FROM conversations
         WHERE user_id = $1 AND role = 'user' AND kind = 'message') AS first_message,
       (SELECT MAX(created_at) FROM conversations
         WHERE user_id = $1 AND role = 'user' AND kind = 'message') AS last_message,
       (SELECT MIN(started_at) FROM app_sessions WHERE user_id = $1) AS first_session,
       (SELECT MAX(last_seen_at) FROM app_sessions WHERE user_id = $1) AS last_session,
       (SELECT MIN(created_at) FROM search_activity WHERE user_id = $1::text) AS first_search,
       (SELECT MAX(created_at) FROM search_activity WHERE user_id = $1::text) AS last_search,
       (SELECT MAX("loginDate") FROM "UserDailyLogin" WHERE "userId" = $1) AS ally_last_login`,
    [userId],
    QUERY_TIMEOUT_MS,
  );
  const r = result.rows[0];
  return {
    firstEntryAt: pickInstant([r?.first_message, r?.first_session, r?.first_search], false),
    lastActivityAt: pickInstant([r?.last_message, r?.last_session, r?.last_search], true),
    allyLastLoginAt: iso(r?.ally_last_login),
  };
}

/**
 * A person's line is unanswered when nothing Netai said in that thread came
 * after it. Two lines answered by one reply are both answered; a line the
 * conversation ended on is not.
 */
const UNANSWERED_CTE = `
  WITH m AS (
    SELECT role, thread_id, content, created_at,
           MAX(created_at) FILTER (WHERE role = 'assistant')
             OVER (PARTITION BY thread_id) AS last_answer
      FROM conversations
     WHERE user_id = $1 AND kind = 'message')`;
const IS_UNANSWERED = `role = 'user'
  AND (last_answer IS NULL OR last_answer < created_at)
  AND created_at < NOW() - make_interval(mins => $2)`;

export async function messageCounts(userId: number): Promise<MessageCounts> {
  const result = await query<{
    user_messages: string;
    assistant_messages: string;
    unanswered: string;
  }>(
    `${UNANSWERED_CTE}
     SELECT COUNT(*) FILTER (WHERE role = 'user') AS user_messages,
            COUNT(*) FILTER (WHERE role = 'assistant') AS assistant_messages,
            COUNT(*) FILTER (WHERE ${IS_UNANSWERED}) AS unanswered
       FROM m`,
    [userId, UNANSWERED_GRACE_MINUTES],
    QUERY_TIMEOUT_MS,
  );
  const r = result.rows[0];
  return {
    userMessages: num(r?.user_messages),
    assistantMessages: num(r?.assistant_messages),
    unanswered: num(r?.unanswered),
  };
}

/** Only for an admin the conversation reader admits: these are the person's words. */
export async function unansweredMessages(userId: number): Promise<UnansweredMessage[]> {
  const result = await query<{ thread_id: number | null; content: string; created_at: unknown }>(
    `${UNANSWERED_CTE}
     SELECT thread_id, content, created_at FROM m
      WHERE ${IS_UNANSWERED}
      ORDER BY created_at DESC
      LIMIT $3`,
    [userId, UNANSWERED_GRACE_MINUTES, UNANSWERED_LIST_LIMIT],
    QUERY_TIMEOUT_MS,
  );
  return result.rows.map((r) => ({
    threadId: r.thread_id === null ? null : Number(r.thread_id),
    content: r.content,
    createdAt: isoOrThrow(r.created_at),
  }));
}

interface SessionRow {
  started_at: unknown;
  ended_at: unknown;
  minutes: string;
  user_messages: string;
  assistant_messages: string;
  total: string;
  total_minutes: string;
}

/**
 * A sitting, on any channel: the person's and Netai's messages, split where
 * SESSION_IDLE_MINUTES pass with neither — the same idle rule the web app's
 * own sessions use. A sitting made only of Netai's lines is not theirs.
 */
export async function conversationSessions(userId: number): Promise<SessionSummary> {
  const result = await query<SessionRow>(
    `WITH m AS (
       SELECT role, created_at,
              CASE WHEN LAG(created_at) OVER w IS NULL
                     OR created_at - LAG(created_at) OVER w > make_interval(mins => $2)
                   THEN 1 ELSE 0 END AS starts
         FROM conversations WHERE user_id = $1 AND kind = 'message'
       WINDOW w AS (ORDER BY created_at)),
     g AS (SELECT role, created_at, SUM(starts) OVER (ORDER BY created_at) AS grp FROM m),
     s AS (
       SELECT MIN(created_at) AS started_at, MAX(created_at) AS ended_at,
              ROUND(EXTRACT(EPOCH FROM MAX(created_at) - MIN(created_at)) / 60) AS minutes,
              COUNT(*) FILTER (WHERE role = 'user') AS user_messages,
              COUNT(*) FILTER (WHERE role = 'assistant') AS assistant_messages
         FROM g GROUP BY grp HAVING COUNT(*) FILTER (WHERE role = 'user') > 0)
     SELECT s.*, COUNT(*) OVER () AS total, SUM(minutes) OVER () AS total_minutes
       FROM s ORDER BY started_at DESC LIMIT $3`,
    [userId, SESSION_IDLE_MINUTES, RECENT_SESSIONS_LIMIT],
    QUERY_TIMEOUT_MS,
  );
  const first = result.rows[0];
  return {
    total: num(first?.total),
    totalMinutes: num(first?.total_minutes),
    idleMinutes: SESSION_IDLE_MINUTES,
    recent: result.rows.map(toSession),
  };
}

function toSession(r: SessionRow): ConversationSession {
  return {
    startedAt: isoOrThrow(r.started_at),
    endedAt: isoOrThrow(r.ended_at),
    minutes: num(r.minutes),
    userMessages: num(r.user_messages),
    assistantMessages: num(r.assistant_messages),
  };
}

interface ThreadRow {
  id: number;
  title: string | null;
  type: string | null;
  started_at: unknown;
  ended_at: unknown;
  user_messages: string;
  assistant_messages: string;
}

/** Each conversation (thread) the person wrote in: first to last message, newest first. */
export async function threadDurations(userId: number): Promise<ThreadDuration[]> {
  const result = await query<ThreadRow>(
    `SELECT t.id, t.title, t.type,
            MIN(c.created_at) AS started_at, MAX(c.created_at) AS ended_at,
            COUNT(*) FILTER (WHERE c.role = 'user') AS user_messages,
            COUNT(*) FILTER (WHERE c.role = 'assistant') AS assistant_messages
       FROM threads t JOIN conversations c ON c.thread_id = t.id AND c.kind = 'message'
      WHERE t.user_id = $1
      GROUP BY t.id
     HAVING COUNT(*) FILTER (WHERE c.role = 'user') > 0
      ORDER BY MAX(c.created_at) DESC
      LIMIT $2`,
    [userId, RECENT_THREADS_LIMIT],
    QUERY_TIMEOUT_MS,
  );
  return result.rows.map(toThreadDuration);
}

function toThreadDuration(r: ThreadRow): ThreadDuration {
  const startedAt = isoOrThrow(r.started_at);
  const endedAt = isoOrThrow(r.ended_at);
  const ms = new Date(endedAt).getTime() - new Date(startedAt).getTime();
  return {
    threadId: Number(r.id),
    title: r.title,
    type: r.type,
    startedAt,
    endedAt,
    minutes: Math.round(ms / 60_000),
    userMessages: num(r.user_messages),
    assistantMessages: num(r.assistant_messages),
  };
}

interface RegistrationRow {
  name: string | null;
  subscription_status: string | null;
  has_phone: boolean;
  own_contacts: string;
  wrote: boolean;
}

/** Other people's phonebooks (reverse ties) are not contacts this person uploaded. */
export async function registrationStatus(userId: number): Promise<RegistrationStatus | null> {
  const result = await query<RegistrationRow>(
    `SELECT u.name, u.subscription_status,
            EXISTS (SELECT 1 FROM "UserPhone" p WHERE p."userId" = u.id) AS has_phone,
            (SELECT COUNT(DISTINCT a.phone) FROM "UserAlias" a
              WHERE a."contactId" = u.id AND a.source IS DISTINCT FROM $2) AS own_contacts,
            EXISTS (SELECT 1 FROM conversations c
                     WHERE c.user_id = u.id AND c.role = 'user' AND c.kind = 'message') AS wrote
       FROM "User" u WHERE u.id = $1`,
    [userId, REVERSE_TIE_SOURCE],
    QUERY_TIMEOUT_MS,
  );
  const r = result.rows[0];
  return r === undefined ? null : toRegistration(r);
}

function toRegistration(r: RegistrationRow): RegistrationStatus {
  const ownContacts = num(r.own_contacts);
  const steps: Record<RegistrationStep, boolean> = {
    [RegistrationStep.Account]: true,
    [RegistrationStep.Phone]: r.has_phone,
    [RegistrationStep.Name]: (r.name ?? '').trim() !== '',
    [RegistrationStep.Subscription]: NETAI_LIVE_STATUSES.includes(r.subscription_status ?? ''),
    [RegistrationStep.Contacts]: ownContacts > 0,
    [RegistrationStep.FirstMessage]: r.wrote,
  };
  return {
    complete:
      steps[RegistrationStep.Phone] &&
      steps[RegistrationStep.Name] &&
      steps[RegistrationStep.Subscription],
    steps,
    ownContacts,
  };
}

/** Every contacts upload, with what it brought: asked for, added, skipped. */
export async function contactUploads(userId: number): Promise<ContactUpload[]> {
  const result = await query<{
    created_at: unknown;
    source: string;
    requested: number;
    imported: number;
    skipped: number;
    in_progress: boolean;
  }>(
    `SELECT created_at, source, requested, imported, skipped, in_progress
       FROM import_attempts WHERE user_id = $1
      ORDER BY created_at DESC LIMIT $2`,
    [userId, RECENT_UPLOADS_LIMIT],
    QUERY_TIMEOUT_MS,
  );
  return result.rows.map((r) => ({
    at: isoOrThrow(r.created_at),
    source: r.source,
    requested: num(r.requested),
    imported: num(r.imported),
    skipped: num(r.skipped),
    inProgress: r.in_progress === true,
  }));
}

/** The upload links sent to them (WhatsApp ask, chat), and whether each was used. */
export async function contactUploadLinks(userId: number): Promise<ContactUploadLink[]> {
  const result = await query<{ created_at: unknown; used_at: unknown; expires_at: unknown }>(
    `SELECT created_at, used_at, expires_at FROM contact_upload_links
      WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2`,
    [userId, RECENT_UPLOAD_LINKS_LIMIT],
    QUERY_TIMEOUT_MS,
  );
  return result.rows.map((r) => ({
    createdAt: isoOrThrow(r.created_at),
    usedAt: iso(r.used_at),
    expiresAt: isoOrThrow(r.expires_at),
  }));
}

export async function userEngagement(userId: number): Promise<UserEngagement | null> {
  const registration = await registrationStatus(userId);
  if (registration === null) return null;
  const [presence, messages, sessions, threads, uploads, uploadLinks] = await Promise.all([
    netaiPresence(userId),
    messageCounts(userId),
    conversationSessions(userId),
    threadDurations(userId),
    contactUploads(userId),
    contactUploadLinks(userId),
  ]);
  return { presence, messages, sessions, threads, registration, uploads, uploadLinks };
}
