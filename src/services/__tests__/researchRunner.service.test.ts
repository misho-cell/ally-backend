/**
 * Ticket 19 [20]: the research runs itself.
 *
 * Three things are worth a test here and the rest is plumbing.
 *
 * 1. It spends nothing until somebody turns it on, and stops when the day's
 *    budget is gone. A background job that quietly spends money is a job
 *    nobody agreed to.
 * 2. A step it cannot run is written down as NOT ATTEMPTED. If „we never
 *    looked" and „we looked and found nothing" are stored the same way, the
 *    table teaches us a false lesson about a real person — the same false
 *    „done" that told somebody their note was deleted when it was not.
 * 3. It writes evidence and NOTHING about a person. The last test reads every
 *    table the runner touches and fails if a contact table is among them.
 */
jest.mock('../../db/postgres/client', () => ({
  __esModule: true,
  backgroundQuery: jest.fn(),
  query: jest.fn(),
}));

const webSearch = jest.fn();
const webSearchConfigured = jest.fn(() => true);
jest.mock('../tools/webSearch', () => ({
  __esModule: true,
  webSearch: (...args: unknown[]): unknown => webSearch(...args),
  webSearchConfigured: (): boolean => webSearchConfigured(),
}));

const readLabels = jest.fn();
jest.mock('../labelReader.service', () => ({
  __esModule: true,
  readLabels: (...args: unknown[]): unknown => readLabels(...args),
}));

import { backgroundQuery } from '../../db/postgres/client';
import { planSummary, runResearchOnce, storableText } from '../researchRunner.service';
import type { LabelSignals } from '../labelReader.service';

const mockQuery = backgroundQuery as jest.MockedFunction<typeof backgroundQuery>;

const PHONE = '+995500000001';

/** Somebody whose savers wrote one company word — the commonest shape. */
function oneCompanyWord(): LabelSignals {
  return {
    org_set: ['axel'],
    org_count: 1,
    org_detail: [{ word: 'axel', savers: 3, org_size: 40, org_rank: 5 }],
    name_tokens: ['levan', 'shalamberidze'],
    savers: 12,
    distinct_labels: 4,
    runs_it: false,
    in_big_organisation: false,
    several_directions: false,
    profession_with_clients: false,
    startup_hint: false,
    axel_hint: false,
    trade_only: false,
    name_only: false,
  };
}

/** Every SQL statement the runner sent, in order. */
let statements: string[] = [];

interface Rows {
  searchesToday?: number;
  due?: string[];
  /** Numbers somebody marked family or close. */
  privateTies?: string[];
}

function withDatabase({ searchesToday = 0, due = [PHONE], privateTies = [] }: Rows = {}): void {
  mockQuery.mockImplementation((sql: string, params?: unknown[]) => {
    statements.push(sql);
    if (sql.includes('FROM contact_relationship_scores')) {
      const asked = (params?.[0] ?? []) as string[];
      const tied = asked.filter((phone) => privateTies.includes(phone));
      return Promise.resolve({ rows: tied.map((phone) => ({ phone })) }) as never;
    }
    if (sql.includes("status <> 'not_attempted'") && sql.includes('COUNT(*)')) {
      return Promise.resolve({ rows: [{ n: String(searchesToday) }] }) as never;
    }
    if (sql.includes('FROM target_score_history')) {
      return Promise.resolve({ rows: due.map((phone) => ({ phone })) }) as never;
    }
    if (sql.includes('INSERT INTO research_steps')) {
      return Promise.resolve({ rows: [{ id: 1 }] }) as never;
    }
    if (sql.includes('INSERT INTO research_findings')) {
      return Promise.resolve({ rows: [{ id: 1 }] }) as never;
    }
    return Promise.resolve({ rows: [] }) as never;
  });
}

/** What was written to research_steps, as (source, status) pairs. */
function stepsWritten(): { source: string; status: string; note: string | null }[] {
  return mockQuery.mock.calls
    .filter(([sql]) => String(sql).includes('INSERT INTO research_steps'))
    .map(([, params]) => {
      const p = params as unknown[];
      return { source: String(p[2]), status: String(p[4]), note: (p[5] as string) ?? null };
    });
}

beforeEach(() => {
  statements = [];
  mockQuery.mockReset();
  webSearch.mockReset();
  readLabels.mockReset();
  readLabels.mockResolvedValue(new Map([[PHONE, oneCompanyWord()]]));
  webSearch.mockResolvedValue({
    results: [{ url: 'https://example.ge/levan', title: 'Levan', snippet: 'a page said this' }],
  });
  process.env.RESEARCH_RUNNER = 'on';
  delete process.env.RESEARCH_DAILY_SEARCHES;
});

afterEach(() => {
  delete process.env.RESEARCH_RUNNER;
  delete process.env.RESEARCH_DAILY_SEARCHES;
});

describe('who the runner picks (ops, 29 Nov: every tick timed out)', () => {
  it('passes over a number marked family or close, checking only the candidates picked', async () => {
    const OTHER = '+995500000002';
    withDatabase({ due: [OTHER, PHONE], privateTies: [OTHER] });

    await runResearchOnce();

    const tiesAsked = mockQuery.mock.calls.find(([sql]) =>
      String(sql).includes('FROM contact_relationship_scores'),
    );
    expect(tiesAsked?.[1]).toEqual([
      [OTHER, PHONE],
      ['family', 'close'],
    ]);
    const looked = readLabels.mock.calls[0]?.[0] as string[];
    expect(looked).toEqual([PHONE]);
  });

  it('records the number passed over, so it leaves the front of the line (30 Nov)', async () => {
    const OTHER = '+995500000002';
    withDatabase({ due: [OTHER, PHONE], privateTies: [OTHER] });

    await runResearchOnce();

    const recorded = mockQuery.mock.calls.find(
      ([sql, params]) =>
        String(sql).includes('INSERT INTO research_steps') &&
        (params as unknown[])[1] === 'private_tie',
    );
    expect(recorded?.[1]).toEqual([
      [OTHER],
      'private_tie',
      'none',
      'not_attempted',
      'not researched: somebody marked this number family or close',
    ]);
  });
});

describe('the research runner spends nothing it was not told to spend', () => {
  it('does nothing at all until it is switched on', async () => {
    delete process.env.RESEARCH_RUNNER;
    withDatabase();

    const result = await runResearchOnce();

    expect(result.ran).toBe(false);
    expect(webSearch).not.toHaveBeenCalled();
    // Not one query either: an off job costs nothing, including a database round trip.
    expect(mockQuery).not.toHaveBeenCalled();
    expect(result.verdict).toContain('RESEARCH_RUNNER=on');
  });

  it('never lets a tick overlap itself and spend the budget twice', async () => {
    // Two ticks that both read the budget before either has written to it would
    // each believe the whole remaining allowance is theirs. The dials are
    // readable at call time, so a tick CAN be told to run longer than the gap
    // between ticks — the ceiling has to hold in the bank, not only on paper.
    withDatabase();
    let release!: () => void;
    let reached!: () => void;
    // Deterministic: wait for the first tick to ACTUALLY be inside a search,
    // rather than guessing how many microtasks it takes to get there.
    const atSearch = new Promise<void>((r) => (reached = r));
    webSearch.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = (): void => resolve({ results: [] });
          reached();
        }),
    );

    const first = runResearchOnce();
    await atSearch;
    const second = await runResearchOnce();

    expect(second.ran).toBe(false);
    expect(second.verdict).toContain('still running');
    release();
    await first;
  });

  it('asks once whether search works at all, instead of finding out 200 times', async () => {
    // Left to discover it call by call, the runner would spend a whole day's
    // allowance writing the same error row over and over and then report a
    // day's work done.
    webSearchConfigured.mockReturnValueOnce(false);
    withDatabase();

    const result = await runResearchOnce();

    expect(result.ran).toBe(false);
    expect(webSearch).not.toHaveBeenCalled();
    expect(result.verdict).toContain('TAVILY_API_KEY');
  });

  it('stops for the day once the budget is spent, and says so', async () => {
    process.env.RESEARCH_DAILY_SEARCHES = '5';
    withDatabase({ searchesToday: 5 });

    const result = await runResearchOnce();

    expect(result.ran).toBe(false);
    expect(webSearch).not.toHaveBeenCalled();
    expect(result.verdict).toContain('5/5');
  });

  it('spends only what is left of the budget, not a whole tick', async () => {
    // One search left and a plan that asks for two.
    process.env.RESEARCH_DAILY_SEARCHES = '5';
    withDatabase({ searchesToday: 4 });

    const result = await runResearchOnce();

    expect(webSearch).toHaveBeenCalledTimes(1);
    expect(result.searches).toBe(1);
  });

  it('counts the budget from the record, so a restart cannot reset it', async () => {
    withDatabase({ searchesToday: 3 });
    await runResearchOnce();

    const budgetRead = statements.find(
      (s) => s.includes('COUNT(*)') && s.includes('research_steps'),
    );
    expect(budgetRead).toContain("date_trunc('day', NOW())");
  });
});

describe('a step that was never run never looks like a step that found nothing', () => {
  it('writes register and roster steps down as not attempted, with the reason', async () => {
    // „runs it" plans a register step first, then a web step.
    readLabels.mockResolvedValue(new Map([[PHONE, { ...oneCompanyWord(), runs_it: true }]]));
    withDatabase();

    const result = await runResearchOnce();

    const register = stepsWritten().find((s) => s.source === 'register');
    expect(register?.status).toBe('not_attempted');
    expect(register?.note).toContain('no register integration');
    expect(result.not_attempted).toBe(1);
    expect(result.verdict).toContain('not as nothing found');
    // And it was not paid for.
    expect(webSearch).toHaveBeenCalledTimes(1);
  });

  it('separates "nothing came back" from "the search failed"', async () => {
    // A startuper: two web steps and no register step, so both replies land.
    readLabels.mockResolvedValue(new Map([[PHONE, { ...oneCompanyWord(), startup_hint: true }]]));
    withDatabase();
    webSearch.mockResolvedValueOnce({ results: [] });
    webSearch.mockResolvedValueOnce({ error: 'Tavily error 429: rate limited' });

    await runResearchOnce();

    const written = stepsWritten().map((s) => s.status);
    expect(written).toContain('nothing');
    expect(written).toContain('error');
  });

  it('survives a reply whose shape is not what we expect', async () => {
    withDatabase();
    webSearch.mockResolvedValue({ unexpected: true });

    const result = await runResearchOnce();

    // Recorded as nothing found, not thrown: an upstream change must not be
    // able to kill a background job.
    expect(result.ran).toBe(true);
    const searched = stepsWritten().filter((s) => s.status !== 'not_attempted');
    expect(searched.length).toBeGreaterThan(0);
    expect(searched.every((s) => s.status === 'nothing')).toBe(true);
  });

  it('records a thrown search as an error rather than losing the step', async () => {
    withDatabase();
    webSearch.mockRejectedValue(new Error('socket hang up'));

    await runResearchOnce();

    const failed = stepsWritten().filter((s) => s.status === 'error');
    expect(failed.length).toBeGreaterThan(0);
    expect(failed[0].note).toContain('socket hang up');
  });
});

describe('it records evidence and never a claim about a person', () => {
  it('stores the page url and the page words, nothing derived from them', async () => {
    withDatabase();

    await runResearchOnce();

    const insert = mockQuery.mock.calls.find(([sql]) =>
      String(sql).includes('INSERT INTO research_findings'),
    );
    const payload = JSON.parse(String((insert?.[1] as unknown[])[2])) as {
      url: string;
      snippet: string;
    }[];
    expect(payload[0].url).toBe('https://example.ge/levan');
    expect(payload[0].snippet).toBe('a page said this');
  });

  it('writes to no table that holds anything about a contact', async () => {
    withDatabase();
    await runResearchOnce();

    // Whole words: a read naming the "deletedAt" column is not a write.
    const writes = statements.filter((s) => /\b(?:INSERT|UPDATE|DELETE)\b/i.test(s));
    expect(writes.length).toBeGreaterThan(0);
    for (const sql of writes) {
      expect(sql).toMatch(/INSERT INTO research_(steps|findings)/);
      // The tables a conclusion about a person would have to land in.
      expect(sql).not.toMatch(/contact_facts|UserAlias|contact_insights|"User"/i);
    }
  });

  it('searches the name the crowd agreed on, not the label with the firm glued on', async () => {
    withDatabase();

    await runResearchOnce();

    // The first live run of the plan searched for „Levan Shalamberidze Axel
    // Member" because it used the label. The name tokens are why it does not.
    expect(webSearch).toHaveBeenCalledWith('levan shalamberidze axel');
  });

  it('narrows a linkedin step to the site rather than pretending to have an API', async () => {
    readLabels.mockResolvedValue(
      new Map([[PHONE, { ...oneCompanyWord(), in_big_organisation: true }]]),
    );
    withDatabase();

    await runResearchOnce();

    expect(webSearch).toHaveBeenCalledWith(expect.stringContaining('site:linkedin.com'));
  });
});

/**
 * ⚠️ A PASS THAT DID NOTHING MUST SAY WHICH DOOR THE PEOPLE LEFT BY.
 *
 * 27 September, two passes in a row: „0 searches, 0 findings, 0 steps not
 * attempted". Ten people were selected each time, all with a name and tags,
 * and the line was identical for three different causes — labels not read
 * back, no readable name, or a plan with no steps. Which one could not be
 * answered from the log at all, and the only other way to answer it was to run
 * the label reader against the live database from outside the sanctioned
 * read-only path, which is not a thing to do out of curiosity.
 *
 * The runner already knew; the sentence was being thrown away.
 */
describe('a pass that did nothing says why', () => {
  it('names the people whose labels never came back', async () => {
    readLabels.mockResolvedValue(new Map());
    withDatabase();

    const result = await runResearchOnce();

    expect(result.searches).toBe(0);
    expect(result.verdict).toContain('1 had no labels read back');
  });

  it('leaves a not-attempted row for someone with nothing to search, so the next pass moves on (ops, 27 Nov)', async () => {
    readLabels.mockResolvedValue(new Map());
    withDatabase();

    const result = await runResearchOnce();

    expect(result.searches).toBe(0);
    expect(stepsWritten()).toEqual([
      {
        source: 'none',
        status: 'not_attempted',
        note: 'nothing to research: no signals about this person',
      },
    ]);
  });

  it('names an unreadable name rather than reporting a quiet zero', async () => {
    readLabels.mockResolvedValue(new Map([[PHONE, { ...oneCompanyWord(), name_tokens: [] }]]));
    withDatabase();

    const result = await runResearchOnce();

    expect(result.verdict).toContain('no readable name');
  });

  /**
   * The opposite case, and it is the one that keeps this honest: a pass that
   * searched explains itself by its own numbers, and a tally bolted onto it
   * every quarter of an hour is noise. Silence is what has no other
   * explanation, so silence is what gets one.
   */
  it('stays quiet about doors when the pass actually searched', async () => {
    withDatabase();

    const result = await runResearchOnce();

    expect(result.searches).toBeGreaterThan(0);
    expect(result.verdict).not.toContain('Nothing ran');
  });
});

/**
 * Ops, 27 Nov: three background passes failed on „invalid input syntax for
 * type json" — a snippet cut through an emoji left half of it, and jsonb
 * refuses that, so the whole pass's findings for that person were lost.
 */
describe('what the research stores is always valid for jsonb', () => {
  it('never cuts inside a character, and drops what jsonb refuses', () => {
    expect(storableText('ab😀cd', 3)).toBe('ab😀');
    expect(storableText('a\uD83Db\u0000c', 10)).toBe('abc');
    expect(storableText('   ', 10)).toBeNull();
    expect(storableText(7, 10)).toBeNull();
    expect(() => JSON.parse(JSON.stringify({ s: storableText('x😀😀', 2) }))).not.toThrow();
  });
});

/**
 * Ops, 27–28 Nov: the people query timed out five times in a day and a half,
 * once at the quietest hour, yet ran in about a second when measured. A
 * timeout now logs the plan Postgres chose (EXPLAIN without ANALYZE: no load).
 */
describe('a timed-out people query logs its plan', () => {
  it('summarises a plan as its steps, outermost first', () => {
    const plan = [
      {
        Plan: {
          'Node Type': 'Limit',
          'Plan Rows': 10,
          Plans: [{ 'Node Type': 'Seq Scan', 'Relation Name': 'research_steps', 'Plan Rows': 500 }],
        },
      },
    ];
    expect(planSummary(plan)).toBe('Limit~10 >Seq Scan(research_steps)~500');
    expect(planSummary(null)).toBe('');
  });

  it('reads the plan once on a timeout, and the pass still fails as before', async () => {
    withDatabase();
    const plain = mockQuery.getMockImplementation();
    mockQuery.mockImplementation((sql: string, ...rest: unknown[]) => {
      if (sql.startsWith('EXPLAIN')) {
        return Promise.resolve({
          rows: [{ 'QUERY PLAN': [{ Plan: { 'Node Type': 'Limit' } }] }],
        }) as never;
      }
      if (sql.includes('FROM target_score_history')) {
        return Promise.reject(new Error('canceling statement due to statement timeout')) as never;
      }
      return (plain as (s: string, ...r: unknown[]) => never)(sql, ...rest);
    });
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    await expect(runResearchOnce()).rejects.toThrow('statement timeout');

    expect(warn).toHaveBeenCalledWith('[research] slow plan: Limit~undefined');
    warn.mockRestore();
  });
});
