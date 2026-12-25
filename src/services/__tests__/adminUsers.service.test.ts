jest.mock('../../db/postgres/client', () => ({ query: jest.fn(), __esModule: true }));
jest.mock('../../db/neo4j/client', () => ({ getSession: jest.fn(), __esModule: true }));
// Its own suite (adminUserEngagement.service.test.ts) holds the engagement block.
jest.mock('../adminUserEngagement.service', () => ({
  userEngagement: jest.fn().mockResolvedValue(null),
  __esModule: true,
}));
jest.mock('../neo4j.keys', () => ({
  getCompositeKeyForUser: jest.fn().mockResolvedValue('key-1'),
  __esModule: true,
}));

import { query } from '../../db/postgres/client';
import { getSession } from '../../db/neo4j/client';
import { listUsers, getAdminUserDetail } from '../adminUsers.service';

const mockQuery = query as jest.MockedFunction<typeof query>;
const mockGetSession = getSession as jest.MockedFunction<typeof getSession>;

function rows(data: unknown[]): { rows: unknown[]; rowCount: number } {
  return { rows: data, rowCount: data.length };
}

// Route detail-page queries by a distinctive SQL fragment (Promise.all → order
// is not deterministic).
function routeDetail(sql: string): { rows: unknown[]; rowCount: number } {
  // #7728: the labels others saved, for a fuller name; none in these fixtures.
  if (sql.includes('ua."contactId" <> $1')) return rows([]);
  // Timeline query also embeds `FROM "User" WHERE id = $1` in a subselect, so
  // match its unique `AS signup` fragment before the account check.
  if (sql.includes('AS signup'))
    // Postgres returns timestamp columns as Date objects, not strings — mirror
    // that so the sort can't regress to calling string methods on a Date.
    return rows([
      {
        signup: new Date('2026-01-01T00:00:00Z'),
        first_search: new Date('2026-02-01T00:00:00Z'),
        first_intro: null,
        first_nudge: null,
        last_active: new Date('2026-06-30T00:00:00Z'),
      },
    ]);
  // The usage block (Ticket 10 Task 28 (b)) and the payment history behind it.
  if (sql.includes('AS own_tasks'))
    return rows([
      {
        own_tasks: '3',
        tasks_with_action: '2',
        asks_received: '5',
        asks_answered: '4',
        tasks_helped: '3',
        feedback_answers: '1',
      },
    ]);
  if (sql.includes('AS first_action_at'))
    return rows([
      {
        task_id: 1519,
        title: 'BMW-ს ხელოსანი',
        created_at: new Date('2026-09-01T10:00:00Z'),
        first_action_at: new Date('2026-09-03T02:31:00Z'),
      },
    ]);
  if (sql.includes('FROM payment_events') && sql.includes('COUNT(*) AS n'))
    return rows([{ n: '1' }]);
  if (sql.includes('FROM payment_events'))
    return rows([
      {
        provider: 'stripe',
        kind: 'subscription',
        amount_usd: '19.99',
        currency: 'usd',
        paid_at: new Date('2026-09-07T12:00:00Z'),
      },
    ]);
  if (sql.includes("'wallet_topup'")) return rows([]);
  if (sql.includes('JOIN "User" inviter')) return rows([{ id: 5, name: 'მარი' }]);
  if (sql.includes('"inviterReferralUserId" = $1')) return rows([{ count: '2' }]);
  if (sql.includes('FROM "User" WHERE id = $1'))
    return rows([
      {
        id: 7,
        name: 'ლიკა',
        email: null,
        jobPosition: 'CEO',
        employer: 'Ally',
        city: 'Tbilisi',
        createdAt: '2026-01-01',
        deletedAt: null,
        subscription_tier: 'pro',
        subscription_status: 'active',
        trial_ends_at: null,
        current_period_ends_at: null,
        paddle_customer_id: 'cus_1',
      },
    ]);
  if (sql.includes('FROM "UserPhone" WHERE "userId" = $1 ORDER BY phone'))
    return rows([{ phone: '+995555' }]);
  if (sql.includes('FROM "UserAlias" WHERE "contactId"')) return rows([{ count: '311' }]);
  if (sql.includes('FROM "UserTags" WHERE "contactId"')) return rows([{ count: '40' }]);
  if (sql.includes('FROM "UserBlock" WHERE "blockerId"')) return rows([{ count: '2' }]);
  if (sql.includes('FROM "ContactDeceased" WHERE "userId"')) return rows([{ count: '1' }]);
  if (sql.includes('FROM human_relationship_tiers'))
    return rows([
      { label: 'green', count: '69' },
      { label: 'blue', count: '150' },
    ]);
  if (sql.includes('AS threads'))
    return rows([{ threads: '3', messages: '88', first_at: '2026-01-02', last_at: '2026-06-30' }]);
  if (sql.includes('GROUP BY DATE(created_at)')) return rows([{ day: '2026-06-30', count: '4' }]);
  if (sql.includes('FILTER (WHERE flagged)'))
    return rows([{ total: '50', flagged: '1', successful: '37' }]);
  if (sql.includes("COALESCE(outcome, 'none') AS label"))
    return rows([
      { label: 'none', count: '46' },
      { label: 'accepted', count: '3' },
      { label: 'refused', count: '1' },
    ]);
  if (sql.includes('tool AS label')) return rows([{ label: 'name', count: '30' }]);
  if (sql.includes('query, tool, flagged, result_count'))
    return rows([
      {
        query: 'gio',
        tool: 'name',
        flagged: false,
        result_count: 4,
        outcome: 'accepted',
        outcome_reason: null,
        outcome_worked: null,
        created_at: '2026-06-30',
      },
    ]);
  if (sql.includes('status AS label')) return rows([{ label: 'accepted', count: '5' }]);
  if (sql.includes('mediator_user_id = $1')) return rows([{ count: '2' }]);
  if (sql.includes('FROM contact_insights')) return rows([{ count: '13' }]);
  // Ticket 16 Task 92: live and retracted come back on one row now.
  if (sql.includes('FROM contact_facts')) return rows([{ live: '23', retracted: '4' }]);
  if (sql.includes('FROM user_profile_kv'))
    return rows([{ key: 'role', value: 'founder', updated_at: '2026-06-01' }]);
  if (sql.includes('FROM user_private_context')) return rows([]);
  if (sql.includes('FROM ai_notification_log')) return rows([{ count: '9' }]);
  if (sql.includes('FROM ai_notification_settings'))
    return rows([
      {
        frequency_days: 1,
        last_sent_at: '2026-06-29',
        consecutive_no_opens: 0,
        paused_until: null,
        distress_until: null,
      },
    ]);
  if (sql.includes('FROM device_fingerprints'))
    return rows([
      {
        device_id: 'd1',
        user_agent: 'iOS',
        ip: '1.2.3.4',
        request_count: 42,
        first_seen: '2026-01-01',
        last_seen: '2026-06-30',
      },
    ]);
  if (sql.includes('FROM push_subscriptions')) return rows([{ count: '1' }]);
  if (sql.includes('AS last30d')) return rows([{ last30d: '3.10', total: '9.99' }]);
  if (sql.includes('FROM token_transactions'))
    return rows([{ balance: '740', granted: '1000', spent: '260' }]);
  if (sql.includes('FROM referral_transactions'))
    return rows([{ balance: '11.20', earned: '22.19', spent: '10.99', earnings_count: '3' }]);
  if (sql.includes('kind AS label')) return rows([{ label: 'chat', total: '2.80' }]);
  // The ask budget block (ticket 9 task 17): the month's outreach, then the
  // two fatigue counts.
  if (sql.includes("date_trunc('month'"))
    return rows([{ count: '4', resets_at: '2026-10-01T00:00:00.000Z' }]);
  if (sql.includes('ask_optout_events')) return rows([{ opt_outs: '0', ignored: '1' }]);
  if (sql.includes('AS old_ally_paid'))
    return rows([{ netai_user: true, netai_subscriber: true, old_ally_paid: false }]);
  // #1684: the person's asks with their states.
  if (sql.includes('AS other_user_id')) return rows([]);
  if (sql.includes('FROM answer_stats')) return rows([]);
  if (sql.includes('FROM offers')) return rows([]);
  throw new Error(`Unexpected query: ${sql}`);
}

function fakeNeo4jSession(): ReturnType<typeof getSession> {
  const record = {
    get: (key: string): { toNumber: () => number } =>
      key === 'first_degree' ? { toNumber: () => 250 } : { toNumber: () => 4100 },
  };
  return {
    run: jest.fn().mockResolvedValue({ records: [record] }),
    close: jest.fn().mockResolvedValue(undefined),
  } as unknown as ReturnType<typeof getSession>;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockGetSession.mockReturnValue(fakeNeo4jSession());
});

describe('listUsers', () => {
  it('maps rows and caps the limit', async () => {
    mockQuery.mockResolvedValueOnce(
      rows([
        {
          id: 7,
          name: 'ლიკა',
          city: 'Tbilisi',
          subscription_status: 'active',
          created_at: '2026-01-01',
          last_active: '2026-06-30',
          first_entry: new Date('2026-06-20T08:00:00Z'),
          contacts_count: '311',
          phones: ['+995555'],
        },
      ]) as never,
    );

    const result = await listUsers({
      query: 'lika',
      limit: 9999,
      subscribedOnly: true,
      firstEntry: null,
    });

    expect(result).toEqual([
      {
        id: 7,
        name: 'ლიკა',
        phones: ['+995555'],
        city: 'Tbilisi',
        subscriptionStatus: 'active',
        createdAt: '2026-01-01',
        lastActiveAt: '2026-06-30',
        netaiFirstEntryAt: '2026-06-20T08:00:00.000Z',
        contactsCount: 311,
      },
    ]);
    // limit capped at 100; subscribed flag + status list forwarded to SQL.
    expect(mockQuery.mock.calls[0][1]).toEqual([
      'lika',
      '%lika%',
      100,
      true,
      ['active', 'trialing'],
      'reverse_tie',
    ]);
  });

  it('passes subscribedOnly=false when the toggle is off', async () => {
    mockQuery.mockResolvedValueOnce(rows([]) as never);

    await listUsers({ query: '', limit: 50, subscribedOnly: false, firstEntry: null });

    expect(mockQuery.mock.calls[0][1]).toEqual([
      '',
      '%%',
      50,
      false,
      ['active', 'trialing'],
      'reverse_tie',
    ]);
  });

  it('counts only the contacts the person uploaded, never reverse ties', async () => {
    mockQuery.mockResolvedValueOnce(rows([]) as never);

    await listUsers({ query: '', limit: 50, subscribedOnly: false, firstEntry: null });

    expect(String(mockQuery.mock.calls[0][0])).toContain('ua.source IS DISTINCT FROM $6');
  });

  it('filters by the Tbilisi day of first entry, either side open', async () => {
    mockQuery.mockResolvedValueOnce(rows([]) as never);

    await listUsers({
      query: '',
      limit: 50,
      subscribedOnly: false,
      firstEntry: { from: '2026-12-20', to: null },
    });

    const [sql, params] = mockQuery.mock.calls[0];
    expect(String(sql)).toContain('WITH fe AS');
    expect(String(sql)).toContain('ORDER BY fe.first_at DESC');
    expect((params as unknown[]).slice(6)).toEqual(['Asia/Tbilisi', '2026-12-20', null]);
  });
});

describe('getAdminUserDetail', () => {
  it('returns null when the user does not exist', async () => {
    mockQuery.mockImplementation((sql: string) => {
      if (sql.includes('FROM "User" WHERE id = $1')) return Promise.resolve(rows([]) as never);
      return Promise.resolve(rows([]) as never);
    });

    const result = await getAdminUserDetail(999);

    expect(result).toBeNull();
  });

  it('assembles a full profile across all blocks', async () => {
    mockQuery.mockImplementation((sql: string) => Promise.resolve(routeDetail(sql) as never));

    const profile = await getAdminUserDetail(7);

    expect(profile?.account.name).toBe('ლიკა');
    expect(profile?.account.phones).toEqual(['+995555']);
    expect(profile?.account.invitedBy).toEqual({ id: 5, name: 'მარი' });
    expect(profile?.account.invitedCount).toBe(2);
    expect(profile?.network.contactsCount).toBe(311);
    expect(profile?.network.firstDegree).toBe(250);
    expect(profile?.network.secondDegree).toBe(4100);
    expect(profile?.activity.messageCount).toBe(88);
    expect(profile?.searches.totalSearches).toBe(50);
    expect(profile?.searches.flaggedCount).toBe(1);
    expect(profile?.searches.successfulSearches).toBe(37);
    expect(profile?.searches.recent[0].resultCount).toBe(4);
    // Ticket 7 task 5: the ladder rung rides on every recent search row,
    // and outcomes counts the rungs ('none' = unrecorded).
    expect(profile?.searches.recent[0].outcome).toBe('accepted');
    // Ticket 7 task 16: the tier backfill counted by colour (D38 comparison).
    expect(profile?.network.tiersByColour).toEqual([
      { label: 'green', count: 69 },
      { label: 'blue', count: 150 },
    ]);
    expect(profile?.outcomes.searchOutcomesByRung).toEqual([
      { label: 'none', count: 46 },
      { label: 'accepted', count: 3 },
      { label: 'refused', count: 1 },
    ]);
    expect(profile?.outcomes.introRequestsMade).toBe(5);
    expect(profile?.outcomes.factsSubmitted).toBe(23);
    expect(profile?.outcomes.factsRetracted).toBe(4);
    expect(profile?.memory.profile).toEqual([
      { key: 'role', value: 'founder', updatedAt: '2026-06-01' },
    ]);
    expect(profile?.devices.devices[0].deviceId).toBe('d1');
    expect(profile?.devices.pushSubscriptionsCount).toBe(1);
    expect(profile?.costs).toEqual({
      last30dUsd: 3.1,
      totalUsd: 9.99,
      byKind: [{ label: 'chat', costUsd: 2.8 }],
    });
    expect(profile?.wallet).toEqual({ balance: 740, grantedThisMonth: 1000, spentThisMonth: 260 });
    // Timeline drops null milestones, normalises Date -> ISO, sorts ascending.
    expect(profile?.timeline.map((e) => e.type)).toEqual(['signup', 'first_search', 'last_active']);
    expect(profile?.timeline[0].at).toBe('2026-01-01T00:00:00.000Z');
    // Ticket 10 Task 28 (b): usage as the founder defined it.
    expect(profile?.usage).toEqual({
      first_real_task: {
        task_id: 1519,
        title: 'BMW-ს ხელოსანი',
        created_at: '2026-09-01T10:00:00.000Z',
        first_action_at: '2026-09-03T02:31:00.000Z',
      },
      own_tasks: 3,
      tasks_with_action: 2,
      helped_on: { asks_received: 5, asks_answered: 4, tasks_helped: 3 },
      feedback_answers: 1,
      payments: {
        first_payments: [
          {
            provider: 'stripe',
            kind: 'subscription',
            amount_usd: 19.99,
            currency: 'usd',
            paid_at: '2026-09-07T12:00:00.000Z',
            refunded_usd: 0,
            refunded_at: null,
          },
        ],
        recorded_total: 1,
        inferred: [],
      },
    });
  });

  it('degrades neo4j reach to null when the graph query fails', async () => {
    mockQuery.mockImplementation((sql: string) => Promise.resolve(routeDetail(sql) as never));
    const failing = {
      run: jest.fn().mockRejectedValue(new Error('neo4j down')),
      close: jest.fn().mockResolvedValue(undefined),
    } as unknown as ReturnType<typeof getSession>;
    mockGetSession.mockReturnValue(failing);

    const profile = await getAdminUserDetail(7);

    expect(profile?.network.firstDegree).toBeNull();
    expect(profile?.network.secondDegree).toBeNull();
    expect(profile?.network.contactsCount).toBe(311);
  });

  it('degrades a failing block to empty and records a diagnostic', async () => {
    mockQuery.mockImplementation((sql: string) => {
      if (sql.includes('FILTER (WHERE flagged)')) {
        return Promise.reject(new Error('canceling statement due to statement timeout'));
      }
      return Promise.resolve(routeDetail(sql) as never);
    });

    const profile = await getAdminUserDetail(7);

    // The whole profile still resolves; only the searches block is empty.
    expect(profile?.account.name).toBe('ლიკა');
    expect(profile?.searches.totalSearches).toBe(0);
    expect(profile?.diagnostics).toEqual([
      { block: 'searches', message: 'canceling statement due to statement timeout' },
    ]);
  });
});

// --- Manual subscription management ------------------------------------------
import {
  searchUsersByPhone,
  grantSubscription,
  setAdminAccess,
  deactivateSubscription,
  isGrantTier,
} from '../adminUsers.service';

describe('searchUsersByPhone', () => {
  beforeEach(() => mockQuery.mockReset());

  it('normalizes any spelling to digits and matches as a suffix', async () => {
    mockQuery.mockResolvedValue(rows([{ id: 165699, name: 'Ninia' }]) as never);

    await searchUsersByPhone('+995 598 85-20-80');

    const [sql, params] = mockQuery.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain(`LIKE '%' || $1`);
    expect(sql).toContain('"deletedAt" IS NULL');
    expect(params).toEqual(['995598852080']);
  });

  it('refuses to search on fewer than 6 digits (no table scan on junk)', async () => {
    const out = await searchUsersByPhone('12345');
    expect(out).toEqual([]);
    expect(mockQuery).not.toHaveBeenCalled();
  });
});

describe('grantSubscription / deactivateSubscription', () => {
  beforeEach(() => mockQuery.mockReset());

  it('grants a tier for N days and returns the updated row', async () => {
    mockQuery.mockResolvedValue(
      rows([{ id: 7, subscription_status: 'active', subscription_tier: 'pro' }]) as never,
    );

    const out = await grantSubscription(7, 'pro', 30);

    const [sql, params] = mockQuery.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain(`subscription_status = 'active'`);
    expect(sql).toContain('"deletedAt" IS NULL');
    expect(params).toEqual([7, 'pro', 30]);
    expect(out?.subscription_status).toBe('active');
  });

  it('returns null for a missing/deleted user', async () => {
    mockQuery.mockResolvedValue(rows([]) as never);
    expect(await grantSubscription(999999, 'enterprise', 30)).toBeNull();
  });

  it('deactivation flips status and closes the period', async () => {
    mockQuery.mockResolvedValue(rows([{ id: 7, subscription_status: 'inactive' }]) as never);

    await deactivateSubscription(7);

    const [sql] = mockQuery.mock.calls[0] as [string];
    expect(sql).toContain(`subscription_status = 'inactive'`);
    expect(sql).toContain('current_period_ends_at = NOW()');
  });
});

describe('setAdminAccess (Answers-12 item 1: the founder logs in as himself)', () => {
  beforeEach(() => mockQuery.mockReset());

  it('flips hasAccessToAlly on a live account and returns the flag', async () => {
    mockQuery.mockResolvedValue(rows([{ id: 501, name: 'T', has_admin_access: true }]) as never);

    const out = await setAdminAccess(501, true);

    const [sql, params] = mockQuery.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('"hasAccessToAlly" = $2');
    expect(sql).toContain('"deletedAt" IS NULL');
    expect(params).toEqual([501, true]);
    expect(out?.has_admin_access).toBe(true);
  });

  it('returns null for a missing or deleted account', async () => {
    mockQuery.mockResolvedValue(rows([]) as never);
    expect(await setAdminAccess(999999, false)).toBeNull();
  });
});

describe('isGrantTier', () => {
  it('accepts only the two sellable tiers', () => {
    expect(isGrantTier('pro')).toBe(true);
    expect(isGrantTier('enterprise')).toBe(true);
    expect(isGrantTier('free')).toBe(false);
    expect(isGrantTier('admin')).toBe(false);
  });
});
