import bcrypt from 'bcrypt';
import { suggestedFullName } from './fullNameFromLabels';
import { query } from '../db/postgres/client';
import { joinedNetai, NETAI_LIVE_STATUSES } from './netaiMembership';
import { getSession } from '../db/neo4j/client';
import { getCompositeKeyForUser } from './neo4j.keys';
import {
  BlockDiagnostic,
  DailyCount,
  LabeledCount,
  RecentSearch,
  UserAccount,
  UserActivity,
  UserContextEntry,
  UserDevice,
  UserDevices,
  UserListItem,
  UserMemory,
  UserNetwork,
  UserOutcomes,
  UserCosts,
  UserProfile,
  UserAccountStates,
  UserReferral,
  UserWallet,
  UserSearches,
  UserTimelineEvent,
  UserUsage,
} from '../types';
import { describeAskBudget } from './askBudget.service';
import { answerStatsOf } from './answerStats.service';
import { offersForAdmin } from './offers.service';
import { getUserAsks } from './adminUserAsks.service';
import { cohortForUser } from './inviteCohorts.service';
import { paymentHistory } from './payments.service';
import { isStaffUser } from './staff';
import { REVERSE_TIE_SOURCE } from './reverseTieSource';
import { userEngagement } from './adminUserEngagement.service';

const TREND_WINDOW_DAYS = 30;
const RECENT_SEARCH_LIMIT = 10;
const DEFAULT_LIST_LIMIT = 50;
const MAX_LIST_LIMIT = 100;
const NEO4J_TIMEOUT_MS = 10_000;
// Per-user reads can scan large tables (UserAlias, conversations), so give them
// more headroom than the 5s default used for light user-facing queries.
const PROFILE_QUERY_TIMEOUT_MS = 15_000;
// subscription_status values that count as an active paying/trialing subscriber.
const SUBSCRIBED_STATUSES = ['active', 'trialing'];

function toNumber(value: unknown): number {
  return Number(value ?? 0);
}

// Postgres returns timestamp columns as JS Date objects; normalise to an ISO
// string so timeline events can be compared/sorted as strings.
function toIso(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function toLabeledCounts(rows: { label: string | null; count: string }[]): LabeledCount[] {
  return rows.map((r) => ({ label: r.label ?? 'unknown', count: toNumber(r.count) }));
}

interface Neo4jInteger {
  toNumber: () => number;
}

function isNeo4jInteger(value: unknown): value is Neo4jInteger {
  return typeof value === 'object' && value !== null && 'toNumber' in value;
}

function toNeoNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (isNeo4jInteger(value)) return value.toNumber();
  return Number(value);
}

/** A first-entry filter, in Tbilisi days; either side may be open. */
export interface FirstEntryRange {
  readonly from: string | null;
  readonly to: string | null;
}

export interface ListUsersOptions {
  readonly query: string;
  readonly limit: number;
  readonly subscribedOnly: boolean;
  readonly firstEntry: FirstEntryRange | null;
}

export const ADMIN_DAY_ZONE = 'Asia/Tbilisi';

interface ListRow {
  id: number;
  name: string | null;
  city: string | null;
  subscription_status: string;
  created_at: string | null;
  last_active: string | null;
  first_entry: unknown;
  contacts_count: string;
  phones: string[];
}

// Lika, 23 Dec: contacts are the ones this person uploaded — a reverse tie is
// somebody else's phonebook naming them, and counting it showed contacts on
// accounts that never uploaded any ($6).
const LIST_COLUMNS = `u.id, u.name, u.city, u.subscription_status,
            u."createdAt" AS created_at,
            (SELECT MAX(c.created_at) FROM conversations c
              WHERE c.user_id = u.id AND c.role = 'user' AND c.kind = 'message') AS last_active,
            (SELECT COUNT(DISTINCT ua.phone) FROM "UserAlias" ua
              WHERE ua."contactId" = u.id AND ua.source IS DISTINCT FROM $6) AS contacts_count,
            ARRAY(SELECT phone FROM "UserPhone" up WHERE up."userId" = u.id ORDER BY phone) AS phones`;
const LIST_MATCH = `u."deletedAt" IS NULL
       AND ($1 = ''
            OR LOWER(u.name) LIKE $2
            OR EXISTS (SELECT 1 FROM "UserPhone" up WHERE up."userId" = u.id AND up.phone LIKE $2))
       AND (NOT $4 OR u.subscription_status = ANY($5))`;
/** The earliest thing the person did in Netai themselves — see adminUserEngagement. */
const FIRST_ENTRY_OF_ROW = `LEAST(
         (SELECT MIN(c.created_at) AT TIME ZONE 'UTC' FROM conversations c
           WHERE c.user_id = u.id AND c.role = 'user' AND c.kind = 'message'),
         (SELECT MIN(s.started_at) FROM app_sessions s WHERE s.user_id = u.id),
         (SELECT MIN(sa.created_at) FROM search_activity sa WHERE sa.user_id = u.id::text))`;

const LIST_SQL = `SELECT ${LIST_COLUMNS}, ${FIRST_ENTRY_OF_ROW} AS first_entry
     FROM "User" u
     WHERE ${LIST_MATCH}
     ORDER BY u."createdAt" DESC NULLS LAST
     LIMIT $3`;

// Filtering on first entry reads it for everybody, so it is gathered once per
// source (one grouped scan each) rather than three lookups per account.
const LIST_BY_FIRST_ENTRY_SQL = `WITH fe AS (
       SELECT user_id, MIN(at) AS first_at FROM (
         SELECT user_id, MIN(created_at) AT TIME ZONE 'UTC' AS at FROM conversations
          WHERE role = 'user' AND kind = 'message' GROUP BY user_id
         UNION ALL
         SELECT user_id, MIN(started_at) FROM app_sessions GROUP BY user_id
         UNION ALL
         SELECT user_id::int, MIN(created_at) FROM search_activity
          WHERE user_id ~ '^[0-9]+$' GROUP BY user_id) x
       GROUP BY user_id)
     SELECT ${LIST_COLUMNS}, fe.first_at AS first_entry
     FROM fe JOIN "User" u ON u.id = fe.user_id
     WHERE ${LIST_MATCH}
       AND ($8::date IS NULL OR (fe.first_at AT TIME ZONE $7)::date >= $8::date)
       AND ($9::date IS NULL OR (fe.first_at AT TIME ZONE $7)::date <= $9::date)
     ORDER BY fe.first_at DESC
     LIMIT $3`;

export async function listUsers(options: ListUsersOptions): Promise<UserListItem[]> {
  const q = options.query.trim().toLowerCase();
  const limit = Math.min(
    Math.max(Math.floor(options.limit) || DEFAULT_LIST_LIMIT, 1),
    MAX_LIST_LIMIT,
  );
  const base = [
    q,
    `%${q}%`,
    limit,
    options.subscribedOnly,
    SUBSCRIBED_STATUSES,
    REVERSE_TIE_SOURCE,
  ];
  const range = options.firstEntry;
  const result =
    range === null
      ? await query<ListRow>(LIST_SQL, base, PROFILE_QUERY_TIMEOUT_MS)
      : await query<ListRow>(
          LIST_BY_FIRST_ENTRY_SQL,
          [...base, ADMIN_DAY_ZONE, range.from, range.to],
          PROFILE_QUERY_TIMEOUT_MS,
        );
  return result.rows.map(toListItem);
}

function toListItem(r: ListRow): UserListItem {
  return {
    id: Number(r.id),
    name: r.name,
    phones: r.phones ?? [],
    city: r.city,
    subscriptionStatus: r.subscription_status,
    createdAt: r.created_at,
    lastActiveAt: r.last_active,
    netaiFirstEntryAt: toIso(r.first_entry),
    contactsCount: toNumber(r.contacts_count),
  };
}

async function getAccount(userId: number): Promise<UserAccount | null> {
  const [userResult, phoneResult, inviterResult, invitedResult] = await Promise.all([
    query<{
      id: number;
      name: string | null;
      email: string | null;
      employer: string | null;
      jobPosition: string | null;
      city: string | null;
      createdAt: string | null;
      deletedAt: string | null;
      subscription_tier: string;
      subscription_status: string;
      trial_ends_at: string | null;
      current_period_ends_at: string | null;
      paddle_customer_id: string | null;
    }>(
      `SELECT id, name, email, employer, "jobPosition", city,
              "createdAt", "deletedAt",
              subscription_tier, subscription_status,
              trial_ends_at, current_period_ends_at, paddle_customer_id
       FROM "User" WHERE id = $1`,
      [userId],
      PROFILE_QUERY_TIMEOUT_MS,
    ),
    query<{ phone: string }>(
      'SELECT phone FROM "UserPhone" WHERE "userId" = $1 ORDER BY phone',
      [userId],
      PROFILE_QUERY_TIMEOUT_MS,
    ),
    query<{ id: number; name: string | null }>(
      `SELECT inviter.id, inviter.name
       FROM "User" me
       JOIN "User" inviter ON inviter.id = me."inviterReferralUserId"
       WHERE me.id = $1`,
      [userId],
      PROFILE_QUERY_TIMEOUT_MS,
    ),
    query<{ count: string }>(
      'SELECT COUNT(*) AS count FROM "User" WHERE "inviterReferralUserId" = $1 AND "deletedAt" IS NULL',
      [userId],
      PROFILE_QUERY_TIMEOUT_MS,
    ),
  ]);

  const u = userResult.rows[0];
  if (!u) return null;

  const inviter = inviterResult.rows[0];

  return {
    id: Number(u.id),
    name: u.name,
    email: u.email,
    employer: u.employer,
    jobPosition: u.jobPosition,
    city: u.city,
    phones: phoneResult.rows.map((r) => r.phone),
    createdAt: u.createdAt,
    deletedAt: u.deletedAt,
    subscriptionTier: u.subscription_tier,
    subscriptionStatus: u.subscription_status,
    trialEndsAt: u.trial_ends_at,
    currentPeriodEndsAt: u.current_period_ends_at,
    paddleCustomerId: u.paddle_customer_id,
    invitedBy: inviter ? { id: Number(inviter.id), name: inviter.name } : null,
    invitedCount: toNumber(invitedResult.rows[0]?.count),
  };
}

async function getNeo4jReach(
  userId: number,
): Promise<{ firstDegree: number | null; secondDegree: number | null }> {
  let userKey: string;
  try {
    userKey = await getCompositeKeyForUser(userId);
  } catch {
    return { firstDegree: null, secondDegree: null };
  }

  const session = getSession();
  try {
    const result = await session.run(
      `MATCH (me:AllyNode {phoneKey: $userKey})-[:CONTACT]->(friend:AllyNode)
       OPTIONAL MATCH (friend)-[:CONTACT]->(target:AllyNode)
       WHERE target.phoneKey <> me.phoneKey
       WITH friend, COUNT(DISTINCT target) AS fc
       RETURN COUNT(friend) AS first_degree, SUM(fc) AS second_degree`,
      { userKey },
      { timeout: NEO4J_TIMEOUT_MS },
    );
    const row = result.records[0];
    return {
      firstDegree: toNeoNumber(row?.get('first_degree')),
      secondDegree: toNeoNumber(row?.get('second_degree')),
    };
  } catch {
    return { firstDegree: null, secondDegree: null };
  } finally {
    await session.close();
  }
}

async function countWhere(sql: string, userId: number): Promise<number> {
  const result = await query<{ count: string }>(sql, [userId], PROFILE_QUERY_TIMEOUT_MS);
  return toNumber(result.rows[0]?.count);
}

async function getNetwork(userId: number): Promise<UserNetwork> {
  // Separate statements (each its own timeout) so the large UserAlias/UserTags
  // scans don't share one budget and time out the way a bundled query would.
  const [contacts, tags, blocked, deceased, reach, tiers] = await Promise.all([
    // DR11 (#8624): people, not labels — the count the model gives the owner.
    countWhere(
      'SELECT COUNT(DISTINCT phone) AS count FROM "UserAlias" WHERE "contactId" = $1',
      userId,
    ),
    countWhere('SELECT COUNT(*) AS count FROM "UserTags" WHERE "contactId" = $1', userId),
    countWhere('SELECT COUNT(*) AS count FROM "UserBlock" WHERE "blockerId" = $1', userId),
    countWhere('SELECT COUNT(*) AS count FROM "ContactDeceased" WHERE "userId" = $1', userId),
    getNeo4jReach(userId),
    // Ticket 7 task 16: the tier backfill counted by colour — comparable
    // against the founder's own old-Ally 69 green + 150 blue (D38).
    query<{ label: string; count: string }>(
      `SELECT tier AS label, COUNT(*) AS count FROM human_relationship_tiers
       WHERE user_id = $1 GROUP BY tier ORDER BY COUNT(*) DESC`,
      [userId],
      PROFILE_QUERY_TIMEOUT_MS,
    ),
  ]);

  return {
    contactsCount: contacts,
    tagsCount: tags,
    blockedCount: blocked,
    deceasedCount: deceased,
    firstDegree: reach.firstDegree,
    secondDegree: reach.secondDegree,
    tiersByColour: toLabeledCounts(tiers.rows),
  };
}

async function getActivity(userId: number): Promise<UserActivity> {
  // Lika, 23 Dec: these counted every row Netai keeps on the account — its own
  // lines, captions, engine events — so 204 accounts that never wrote a word
  // showed threads and messages beside empty first/last fields (which were
  // already the person's own). Threads and days are now the ones the person
  // wrote in; messages are the conversation itself, both sides, and the
  // engagement block splits them by who wrote.
  const [summary, byDay] = await Promise.all([
    query<{ threads: string; messages: string; first_at: string | null; last_at: string | null }>(
      `SELECT
         COUNT(DISTINCT thread_id) FILTER (WHERE role = 'user')            AS threads,
         COUNT(*)                                                          AS messages,
         -- Tester 75679: Netai's own messages are not the person's activity.
         MIN(created_at) FILTER (WHERE role = 'user')                      AS first_at,
         MAX(created_at) FILTER (WHERE role = 'user')                      AS last_at
       FROM conversations
       WHERE user_id = $1 AND kind = 'message'`,
      [userId],
      PROFILE_QUERY_TIMEOUT_MS,
    ),
    query<{ day: string; count: string }>(
      `SELECT TO_CHAR(DATE(created_at), 'YYYY-MM-DD') AS day, COUNT(*) AS count
       FROM conversations
       WHERE user_id = $1 AND role = 'user' AND kind = 'message'
         AND created_at > NOW() - ($2 || ' days')::INTERVAL
       GROUP BY DATE(created_at)
       ORDER BY DATE(created_at)`,
      [userId, TREND_WINDOW_DAYS],
      PROFILE_QUERY_TIMEOUT_MS,
    ),
  ]);

  const row = summary.rows[0];
  const activityByDay: DailyCount[] = byDay.rows.map((r) => ({
    day: r.day,
    count: toNumber(r.count),
  }));
  return {
    threadsCount: toNumber(row?.threads),
    messageCount: toNumber(row?.messages),
    firstActivityAt: row?.first_at ?? null,
    lastActivityAt: row?.last_at ?? null,
    activityByDay,
  };
}

async function getSearches(userId: number): Promise<UserSearches> {
  const id = String(userId);
  const [totals, byType, recent] = await Promise.all([
    // D39 (ticket 7 task 5): "successful" is a recorded outcome at accepted
    // or beyond, never result_count > 0 — a returned name proves nothing.
    query<{ total: string; flagged: string; successful: string }>(
      `SELECT COUNT(*) AS total,
              COUNT(*) FILTER (WHERE flagged) AS flagged,
              COUNT(*) FILTER (WHERE outcome IN ('accepted', 'sent', 'replied', 'followed_up'))
                AS successful
       FROM search_activity WHERE user_id = $1`,
      [id],
    ),
    query<{ label: string | null; count: string }>(
      `SELECT tool AS label, COUNT(*) AS count
       FROM search_activity WHERE user_id = $1
       GROUP BY tool ORDER BY COUNT(*) DESC`,
      [id],
    ),
    query<{
      query: string;
      tool: string | null;
      flagged: boolean;
      result_count: number | null;
      outcome: string | null;
      outcome_reason: string | null;
      outcome_worked: boolean | null;
      created_at: string;
    }>(
      `SELECT query, tool, flagged, result_count, outcome, outcome_reason, outcome_worked,
              created_at
       FROM search_activity WHERE user_id = $1
       ORDER BY created_at DESC LIMIT $2`,
      [id, RECENT_SEARCH_LIMIT],
    ),
  ]);

  const recentSearches: RecentSearch[] = recent.rows.map((r) => ({
    query: r.query,
    tool: r.tool,
    flagged: r.flagged,
    resultCount: r.result_count,
    outcome: r.outcome,
    outcomeReason: r.outcome_reason,
    outcomeWorked: r.outcome_worked,
    createdAt: r.created_at,
  }));
  return {
    totalSearches: toNumber(totals.rows[0]?.total),
    byType: toLabeledCounts(byType.rows),
    flaggedCount: toNumber(totals.rows[0]?.flagged),
    successfulSearches: toNumber(totals.rows[0]?.successful),
    recent: recentSearches,
  };
}

async function getOutcomes(userId: number): Promise<UserOutcomes> {
  const id = String(userId);
  const [byStatus, mediated, insights, facts, searchRungs] = await Promise.all([
    query<{ label: string | null; count: string }>(
      `SELECT status AS label, COUNT(*) AS count
       FROM introduction_requests WHERE requester_user_id = $1
       GROUP BY status ORDER BY COUNT(*) DESC`,
      [userId],
    ),
    query<{ count: string }>(
      'SELECT COUNT(*) AS count FROM introduction_requests WHERE mediator_user_id = $1',
      [userId],
    ),
    query<{ count: string }>('SELECT COUNT(*) AS count FROM contact_insights WHERE user_id = $1', [
      id,
    ]),
    // Ticket 16 Task 92 (D168): the counter only ever rose. A retracted fact is
    // gone for every reader — the count that proves „this conversation wrote
    // nothing" must fall when one is taken back. What is still stored is shown
    // beside it, so nothing is hidden either.
    query<{ live: string; retracted: string }>(
      `SELECT COUNT(*) FILTER (WHERE retracted_at IS NULL) AS live,
              COUNT(*) FILTER (WHERE retracted_at IS NOT NULL) AS retracted
       FROM contact_facts WHERE submitted_by_user_id = $1`,
      [userId],
    ),
    // Ticket 7 task 5: the ladder counted per rung; 'none' = still unrecorded.
    query<{ label: string; count: string }>(
      `SELECT COALESCE(outcome, 'none') AS label, COUNT(*) AS count
       FROM search_activity WHERE user_id = $1
       GROUP BY COALESCE(outcome, 'none') ORDER BY COUNT(*) DESC`,
      [id],
    ),
  ]);

  const introRequestsByStatus = toLabeledCounts(byStatus.rows);
  const introRequestsMade = introRequestsByStatus.reduce((sum, s) => sum + s.count, 0);
  return {
    introRequestsMade,
    introRequestsByStatus,
    introRequestsMediated: toNumber(mediated.rows[0]?.count),
    insightsSaved: toNumber(insights.rows[0]?.count),
    factsSubmitted: toNumber(facts.rows[0]?.live),
    factsRetracted: toNumber(facts.rows[0]?.retracted),
    searchOutcomesByRung: toLabeledCounts(searchRungs.rows),
  };
}

function toContextEntries(
  rows: { key: string; value: string; updated_at: string }[],
): UserContextEntry[] {
  return rows.map((r) => ({ key: r.key, value: r.value, updatedAt: r.updated_at }));
}

async function getMemory(userId: number): Promise<UserMemory> {
  const id = String(userId);
  const [profile, privateCtx, nudges, settings] = await Promise.all([
    query<{ key: string; value: string; updated_at: string }>(
      'SELECT key, value, updated_at FROM user_profile_kv WHERE user_id = $1 ORDER BY key',
      [id],
    ),
    query<{ key: string; value: string; updated_at: string }>(
      'SELECT key, value, updated_at FROM user_private_context WHERE user_id = $1 ORDER BY key',
      [id],
    ),
    query<{ count: string }>(
      'SELECT COUNT(*) AS count FROM ai_notification_log WHERE user_id = $1',
      [id],
    ),
    query<{
      frequency_days: number | null;
      last_sent_at: string | null;
      consecutive_no_opens: number | null;
      paused_until: string | null;
      distress_until: string | null;
    }>(
      `SELECT frequency_days, last_sent_at, consecutive_no_opens, paused_until, distress_until
       FROM ai_notification_settings WHERE user_id = $1`,
      [id],
    ),
  ]);

  const s = settings.rows[0];
  return {
    profile: toContextEntries(profile.rows),
    privateContext: toContextEntries(privateCtx.rows),
    nudgesSent: toNumber(nudges.rows[0]?.count),
    notificationFrequencyDays: s?.frequency_days ?? null,
    consecutiveNoOpens: s?.consecutive_no_opens ?? null,
    lastNudgeAt: s?.last_sent_at ?? null,
    pausedUntil: s?.paused_until ?? null,
    distressUntil: s?.distress_until ?? null,
  };
}

async function getDevices(userId: number): Promise<UserDevices> {
  const [devices, push] = await Promise.all([
    query<{
      device_id: string;
      user_agent: string | null;
      ip: string | null;
      request_count: number;
      first_seen: string;
      last_seen: string;
    }>(
      `SELECT device_id, user_agent, ip, request_count, first_seen, last_seen
       FROM device_fingerprints WHERE user_id = $1 ORDER BY last_seen DESC`,
      [String(userId)],
    ),
    query<{ count: string }>(
      'SELECT COUNT(*) AS count FROM push_subscriptions WHERE user_id = $1',
      [userId],
    ),
  ]);

  const deviceList: UserDevice[] = devices.rows.map((r) => ({
    deviceId: r.device_id,
    userAgent: r.user_agent,
    ip: r.ip,
    requestCount: Number(r.request_count),
    firstSeen: r.first_seen,
    lastSeen: r.last_seen,
  }));
  return { devices: deviceList, pushSubscriptionsCount: toNumber(push.rows[0]?.count) };
}

async function getTimeline(userId: number): Promise<UserTimelineEvent[]> {
  const id = String(userId);
  const result = await query<{
    signup: string | null;
    first_search: string | null;
    first_intro: string | null;
    first_nudge: string | null;
    last_active: string | null;
  }>(
    `SELECT
       (SELECT "createdAt" FROM "User" WHERE id = $1)                                   AS signup,
       (SELECT MIN(created_at) FROM search_activity WHERE user_id = $2)                 AS first_search,
       (SELECT MIN(created_at) FROM introduction_requests WHERE requester_user_id = $1) AS first_intro,
       (SELECT MIN(created_at) FROM ai_notification_log WHERE user_id = $2)             AS first_nudge,
       -- Lika, 23 Dec: the person's own last line, not Netai's last write.
       (SELECT MAX(created_at) FROM conversations
          WHERE user_id = $1 AND role = 'user' AND kind = 'message')                    AS last_active`,
    [userId, id],
    PROFILE_QUERY_TIMEOUT_MS,
  );

  const row = result.rows[0];
  const candidates: { type: UserTimelineEvent['type']; at: string | null }[] = [
    { type: 'signup', at: toIso(row?.signup) },
    { type: 'first_search', at: toIso(row?.first_search) },
    { type: 'first_intro_request', at: toIso(row?.first_intro) },
    { type: 'first_nudge', at: toIso(row?.first_nudge) },
    { type: 'last_active', at: toIso(row?.last_active) },
  ];

  return candidates
    .filter((e): e is { type: UserTimelineEvent['type']; at: string } => e.at !== null)
    .map((e) => ({ type: e.type, at: e.at }))
    .sort((a, b) => a.at.localeCompare(b.at));
}

async function getCosts(userId: number): Promise<UserCosts> {
  const id = String(userId);
  const [totals, byKind] = await Promise.all([
    query<{ last30d: string | null; total: string | null }>(
      `SELECT SUM(cost_usd) FILTER (WHERE created_at > NOW() - INTERVAL '30 days') AS last30d,
              SUM(cost_usd)                                                        AS total
       FROM usage_events WHERE user_id = $1`,
      [id],
      PROFILE_QUERY_TIMEOUT_MS,
    ),
    query<{ label: string; total: string }>(
      `SELECT kind AS label, SUM(cost_usd) AS total
       FROM usage_events
       WHERE user_id = $1 AND created_at > NOW() - INTERVAL '30 days'
       GROUP BY kind ORDER BY SUM(cost_usd) DESC`,
      [id],
      PROFILE_QUERY_TIMEOUT_MS,
    ),
  ]);

  return {
    last30dUsd: toNumber(totals.rows[0]?.last30d),
    totalUsd: toNumber(totals.rows[0]?.total),
    byKind: byKind.rows.map((r) => ({ label: r.label, costUsd: toNumber(r.total) })),
  };
}

const EMPTY_COSTS: UserCosts = { last30dUsd: 0, totalUsd: 0, byKind: [] };
const EMPTY_WALLET: UserWallet = { balance: 0, grantedThisMonth: 0, spentThisMonth: 0 };

async function getWallet(userId: number): Promise<UserWallet> {
  const result = await query<{
    balance: string | null;
    granted: string | null;
    spent: string | null;
  }>(
    `SELECT SUM(amount) AS balance,
            SUM(amount) FILTER (WHERE amount > 0
              AND created_at >= date_trunc('month', NOW())) AS granted,
            -SUM(amount) FILTER (WHERE amount < 0 AND reason <> 'grant_expiry'
              AND created_at >= date_trunc('month', NOW())) AS spent
     FROM token_transactions
     WHERE user_id = $1`,
    [String(userId)],
    PROFILE_QUERY_TIMEOUT_MS,
  );
  const row = result.rows[0];
  return {
    balance: toNumber(row?.balance),
    grantedThisMonth: toNumber(row?.granted),
    spentThisMonth: toNumber(row?.spent),
  };
}

const EMPTY_REFERRAL: UserReferral = {
  balanceUsd: 0,
  totalEarnedUsd: 0,
  totalSpentUsd: 0,
  earningsCount: 0,
  invitedCount: 0,
};

async function getReferral(userId: number): Promise<UserReferral> {
  const [totals, invited] = await Promise.all([
    query<{
      balance: string | null;
      earned: string | null;
      spent: string | null;
      earnings_count: string | null;
    }>(
      `SELECT SUM(amount_usd) AS balance,
              SUM(amount_usd)  FILTER (WHERE amount_usd > 0) AS earned,
              -SUM(amount_usd) FILTER (WHERE amount_usd < 0) AS spent,
              COUNT(*)         FILTER (WHERE reason = 'earn') AS earnings_count
       FROM referral_transactions
       WHERE user_id = $1`,
      [String(userId)],
      PROFILE_QUERY_TIMEOUT_MS,
    ),
    query<{ count: string }>(
      `SELECT COUNT(*) AS count FROM "User"
       WHERE "inviterReferralUserId" = $1 AND "deletedAt" IS NULL`,
      [userId],
      PROFILE_QUERY_TIMEOUT_MS,
    ),
  ]);
  const row = totals.rows[0];
  return {
    balanceUsd: toNumber(row?.balance),
    totalEarnedUsd: toNumber(row?.earned),
    totalSpentUsd: toNumber(row?.spent),
    earningsCount: toNumber(row?.earnings_count),
    invitedCount: toNumber(invited.rows[0]?.count),
  };
}

const EMPTY_NETWORK: UserNetwork = {
  contactsCount: 0,
  tagsCount: 0,
  blockedCount: 0,
  deceasedCount: 0,
  firstDegree: null,
  secondDegree: null,
  tiersByColour: [],
};
const EMPTY_ACTIVITY: UserActivity = {
  threadsCount: 0,
  messageCount: 0,
  firstActivityAt: null,
  lastActivityAt: null,
  activityByDay: [],
};
const EMPTY_SEARCHES: UserSearches = {
  totalSearches: 0,
  byType: [],
  flaggedCount: 0,
  successfulSearches: 0,
  recent: [],
};
const EMPTY_OUTCOMES: UserOutcomes = {
  introRequestsMade: 0,
  introRequestsByStatus: [],
  introRequestsMediated: 0,
  insightsSaved: 0,
  factsSubmitted: 0,
  factsRetracted: 0,
  searchOutcomesByRung: [],
};
const EMPTY_MEMORY: UserMemory = {
  profile: [],
  privateContext: [],
  nudgesSent: 0,
  notificationFrequencyDays: null,
  consecutiveNoOpens: null,
  lastNudgeAt: null,
  pausedUntil: null,
  distressUntil: null,
};
const EMPTY_DEVICES: UserDevices = { devices: [], pushSubscriptionsCount: 0 };

// Isolate a block so a single failing query degrades it to its empty shape and
// records the reason, instead of failing the whole profile request.
async function runBlock<T>(
  block: string,
  fn: () => Promise<T>,
  fallback: T,
  diagnostics: BlockDiagnostic[],
): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    const message = err instanceof Error ? err.message : 'unknown error';
    // eslint-disable-next-line no-console
    console.error(`[user-profile] block "${block}" failed:`, message);
    diagnostics.push({ block, message });
    return fallback;
  }
}

/**
 * The three states on the admin's own user page (Ticket 10 Task 9 (1)): the
 * same reading the connector gives on a search row, so a tester can check one
 * against the other. Old-Ally paid is read from the premium-map stamps — the
 * old app sold one thing and left two timestamps behind.
 */
/**
 * ⚠️ THE SAME LIST AND THE SAME TEST AS EVERY OTHER READER NOW. This page and
 * the referral tree disagreed about Sofo (172497) because each had written its
 * own rule honestly; `netaiMembership` is the one both read, so the next
 * person to add a third screen inherits the definition instead of inventing
 * one.
 */
async function getStates(userId: number): Promise<UserAccountStates> {
  const result = await query<{
    netai_user: boolean;
    netai_subscriber: boolean | null;
    old_ally_paid: boolean | null;
  }>(
    `SELECT ${joinedNetai('u')} AS netai_user,
            (u.subscription_status = ANY($2::text[])) AS netai_subscriber,
            (u."boughtPremiumMapAt" IS NOT NULL AND u."cancelledPremiumMapAt" IS NULL)
              AS old_ally_paid
     FROM "User" u WHERE u.id = $1`,
    [userId, NETAI_LIVE_STATUSES],
  );
  const row = result.rows[0];
  return {
    account_state: row?.netai_user === true ? 'netai_user' : 'ally_account',
    netai_subscriber: row?.netai_subscriber === true,
    old_ally_paid: row?.old_ally_paid === true,
    staff: isStaffUser(userId),
    old_ally_paid_source: 'boughtPremiumMapAt IS NOT NULL AND cancelledPremiumMapAt IS NULL',
  };
}

/**
 * Usage as the founder defined it (Ticket 10 Task 28 (b)): the first goal on
 * which a question actually went out — a goal nobody was ever asked about is a
 * note, not usage — the goals this person helped OTHERS on, counted apart, the
 * feedback answers, and the payment history.
 */
async function getUsage(userId: number): Promise<UserUsage> {
  const id = String(userId);
  const [counts, first, payments] = await Promise.all([
    query<{
      own_tasks: string;
      tasks_with_action: string;
      asks_received: string;
      asks_answered: string;
      tasks_helped: string;
      feedback_answers: string;
    }>(
      `SELECT
         (SELECT COUNT(*) FROM tasks WHERE user_id = $1) AS own_tasks,
         (SELECT COUNT(*) FROM tasks t WHERE t.user_id = $1
            AND (t.permission_granted OR EXISTS (SELECT 1 FROM task_asks a WHERE a.task_id = t.id)))
           AS tasks_with_action,
         (SELECT COUNT(*) FROM task_asks WHERE to_user_id = $2) AS asks_received,
         (SELECT COUNT(*) FROM task_asks WHERE to_user_id = $2 AND status = 'answered')
           AS asks_answered,
         (SELECT COUNT(DISTINCT task_id) FROM task_asks WHERE to_user_id = $2 AND status = 'answered')
           AS tasks_helped,
         (SELECT COUNT(*) FROM answer_events ae JOIN question_bank qb ON qb.question_id = ae.question_id
            WHERE ae.user_id = $2 AND qb.category = 'feedback' AND ae.answered_at IS NOT NULL
              AND NOT ae.skipped) AS feedback_answers`,
      [id, userId],
      PROFILE_QUERY_TIMEOUT_MS,
    ),
    query<{ task_id: number; title: string; created_at: Date; first_action_at: Date }>(
      `SELECT t.id AS task_id, t.title, t.created_at, MIN(a.created_at) AS first_action_at
       FROM tasks t JOIN task_asks a ON a.task_id = t.id
       WHERE t.user_id = $1
       GROUP BY t.id, t.title, t.created_at
       ORDER BY MIN(a.created_at)
       LIMIT 1`,
      [id],
      PROFILE_QUERY_TIMEOUT_MS,
    ),
    paymentHistory(id),
  ]);
  const c = counts.rows[0];
  const f = first.rows[0];
  return {
    first_real_task: f
      ? {
          task_id: f.task_id,
          title: f.title,
          created_at: toIso(f.created_at) ?? '',
          first_action_at: toIso(f.first_action_at) ?? '',
        }
      : null,
    own_tasks: toNumber(c?.own_tasks),
    tasks_with_action: toNumber(c?.tasks_with_action),
    helped_on: {
      asks_received: toNumber(c?.asks_received),
      asks_answered: toNumber(c?.asks_answered),
      tasks_helped: toNumber(c?.tasks_helped),
    },
    feedback_answers: toNumber(c?.feedback_answers),
    payments,
  };
}

export async function getAdminUserDetail(userId: number): Promise<UserProfile | null> {
  // The account is the gate: if the user does not exist we 404, and an account
  // query failure is a genuine 500 (it is cheap and essential).
  const account = await getAccount(userId);
  if (!account) return null;

  const diagnostics: BlockDiagnostic[] = [];
  const [
    network,
    activity,
    searches,
    outcomes,
    memory,
    devices,
    costs,
    wallet,
    referral,
    cohort,
    timeline,
    askBudget,
    asks,
    answerStats,
    offers,
  ] = await Promise.all([
    runBlock('network', () => getNetwork(userId), EMPTY_NETWORK, diagnostics),
    runBlock('activity', () => getActivity(userId), EMPTY_ACTIVITY, diagnostics),
    runBlock('searches', () => getSearches(userId), EMPTY_SEARCHES, diagnostics),
    runBlock('outcomes', () => getOutcomes(userId), EMPTY_OUTCOMES, diagnostics),
    runBlock('memory', () => getMemory(userId), EMPTY_MEMORY, diagnostics),
    runBlock('devices', () => getDevices(userId), EMPTY_DEVICES, diagnostics),
    runBlock('costs', () => getCosts(userId), EMPTY_COSTS, diagnostics),
    runBlock('wallet', () => getWallet(userId), EMPTY_WALLET, diagnostics),
    runBlock('referral', () => getReferral(userId), EMPTY_REFERRAL, diagnostics),
    // Ticket 12 Task 12: the invitation group and the day, matched here.
    runBlock('cohort', () => cohortForUser(userId), null, diagnostics),
    runBlock('timeline', () => getTimeline(userId), [] as UserTimelineEvent[], diagnostics),
    // The ask budget, with its fatigue arithmetic shown (ticket 9 task 17):
    // the founder's account refused an ask on a month in which it had sent
    // none, and no screen could say why.
    runBlock('askBudget', () => describeAskBudget(String(userId)), null, diagnostics),
    runBlock('asks', () => getUserAsks(userId), null, diagnostics),
    // 1689 (A6): how this person answers, by field — read-only, never shown to a user.
    runBlock('answerStats', () => answerStatsOf(userId), null, diagnostics),
    // 1698 (A15): what this person said they are open to — admin page only.
    runBlock('offers', () => offersForAdmin(userId), null, diagnostics),
  ]);

  const states = await runBlock('states', () => getStates(userId), null, diagnostics);
  const suggestedName = await runBlock(
    'suggestedFullName',
    () => suggestedFullName(userId, account.name ?? ''),
    null,
    diagnostics,
  );
  const usage = await runBlock('usage', () => getUsage(userId), null, diagnostics);
  const engagement = await runBlock('engagement', () => userEngagement(userId), null, diagnostics);

  const profile: UserProfile = {
    account,
    ...(states !== null && { states }),
    ...(usage !== null && { usage }),
    ...(engagement !== null && { engagement }),
    network,
    activity,
    searches,
    outcomes,
    memory,
    devices,
    costs,
    wallet,
    referral,
    cohort,
    timeline,
    ...(askBudget !== null && { askBudget }),
    ...(asks !== null && { asks }),
    ...(answerStats !== null && { answerStats }),
    ...(offers !== null && { offers }),
    ...(suggestedName !== null && { suggestedFullName: suggestedName }),
  };
  if (diagnostics.length > 0) profile.diagnostics = diagnostics;
  return profile;
}

// --- Manual subscription management (admin console) --------------------------
// The ops need this covered four times by hand in one week: find the person by
// their number, switch premium on. Search compares DIGITS on both sides —
// stored spellings drift ('+995…', '995…', '0…') and an admin types whatever
// the person sent them.

export interface AdminPhoneSearchRow {
  id: number;
  name: string | null;
  phone: string;
  subscription_status: string | null;
  subscription_tier: string | null;
  current_period_ends_at: string | null;
  created_at: string;
}

const PHONE_SEARCH_LIMIT = 5;
const GRANT_TIERS = ['pro', 'enterprise'] as const;
export type GrantTier = (typeof GRANT_TIERS)[number];

export function isGrantTier(raw: string): raw is GrantTier {
  return (GRANT_TIERS as readonly string[]).includes(raw);
}

export async function searchUsersByPhone(rawPhone: string): Promise<AdminPhoneSearchRow[]> {
  const digits = rawPhone.replace(/\D/g, '');
  if (digits.length < 6) return [];
  // A local spelling ("598852080") must find the stored "+995598852080" —
  // suffix match, not equality, so the country code never blocks the search.
  const result = await query<AdminPhoneSearchRow>(
    `SELECT u.id, u.name, up.phone, u.subscription_status, u.subscription_tier,
            u.current_period_ends_at, u."createdAt" AS created_at
     FROM "UserPhone" up
     JOIN "User" u ON u.id = up."userId" AND u."deletedAt" IS NULL
     WHERE regexp_replace(up.phone, '\\D', '', 'g') LIKE '%' || $1
     LIMIT ${PHONE_SEARCH_LIMIT}`,
    [digits],
  );
  return result.rows;
}

export async function grantSubscription(
  userId: number,
  tier: GrantTier,
  days: number,
): Promise<AdminPhoneSearchRow | null> {
  const result = await query<AdminPhoneSearchRow>(
    `UPDATE "User"
     SET subscription_status = 'active',
         subscription_tier = $2,
         current_period_ends_at = NOW() + ($3 || ' days')::interval
     WHERE id = $1 AND "deletedAt" IS NULL
     RETURNING id, name, '' AS phone, subscription_status, subscription_tier,
               current_period_ends_at, "createdAt" AS created_at`,
    [userId, tier, days],
  );
  return result.rows[0] ?? null;
}

export interface AdminAccessRow {
  readonly id: number;
  readonly name: string | null;
  readonly has_admin_access: boolean;
}

/**
 * Answers-12 item 1 (the founder, 10 Sep): account 501 gets its own admin
 * login, so the pilot reader (D147, „his account only") opens for him as
 * himself and never for the admin he used to borrow. `hasAccessToAlly` is the
 * flag adminLogin reads; the account's own email and password stay as they
 * are. Reversible with enabled=false.
 */
export async function setAdminAccess(
  userId: number,
  enabled: boolean,
): Promise<AdminAccessRow | null> {
  const result = await query<AdminAccessRow>(
    `UPDATE "User"
     SET "hasAccessToAlly" = $2, "updatedAt" = NOW()
     WHERE id = $1 AND "deletedAt" IS NULL
     RETURNING id, name, "hasAccessToAlly" AS has_admin_access`,
    [userId, enabled],
  );
  return result.rows[0] ?? null;
}

const PASSWORD_SALT_ROUNDS = 12;
export const MIN_ADMIN_PASSWORD_CHARS = 10;

/**
 * Ticket 16 Task 16 (D177): the founder has never had a login of his own —
 * every admin session was the staff account. This sets the password on HIS
 * account so he signs in as himself; the hash is bcrypt like every login.
 * Never logged, never returned.
 */
export async function setAdminPassword(userId: number, password: string): Promise<boolean> {
  const hash = await bcrypt.hash(password, PASSWORD_SALT_ROUNDS);
  const result = await query(
    `UPDATE "User" SET password = $2, "updatedAt" = NOW()
     WHERE id = $1 AND "deletedAt" IS NULL`,
    [userId, hash],
  );
  return (result.rowCount ?? 0) > 0;
}

export async function deactivateSubscription(userId: number): Promise<AdminPhoneSearchRow | null> {
  const result = await query<AdminPhoneSearchRow>(
    `UPDATE "User"
     SET subscription_status = 'inactive',
         current_period_ends_at = NOW()
     WHERE id = $1 AND "deletedAt" IS NULL
     RETURNING id, name, '' AS phone, subscription_status, subscription_tier,
               current_period_ends_at, "createdAt" AS created_at`,
    [userId],
  );
  return result.rows[0] ?? null;
}
