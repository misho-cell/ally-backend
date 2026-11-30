import { backgroundQuery, query } from '../db/postgres/client';
import { readLabels } from './labelReader.service';
import { TriggerLedger, planResearch } from './researchTriggers.service';
import type { ResearchPlan, ResearchStep } from './researchTriggers.service';
import { webSearch, webSearchConfigured } from './tools/webSearch';

/**
 * Ticket 19 [20]: the research runs itself.
 *
 * The trigger table has decided what to look up for each listed person since
 * Part 3 was written, and nothing ever looked it up — the plan reached an admin
 * screen and stopped. This is the part with hands.
 *
 * WHAT IT WILL NOT DO. It does not write a single claim about a person. It
 * records that a search was run and what a page said, in the page's own words,
 * with the URL. Turning that into „he is the director of X" is a judgement
 * about a real named human being, and a machine making that judgement
 * unattended, into the shared base, is the thing we agreed must never happen.
 * Evidence here; attribution somewhere a person can see it.
 *
 * OFF UNTIL SOMEBODY TURNS IT ON. Every step costs a paid API call, and a job
 * that quietly spends money is a job nobody agreed to. RESEARCH_RUNNER must be
 * set to „on" deliberately; until then this reports why it did nothing and
 * spends nothing. There is also a daily ceiling on searches, counted from what
 * was actually run rather than from an internal tally that a restart resets.
 */

/** Nothing runs until this is „on". Read at call time, so it needs no deploy. */
function runnerOn(): boolean {
  return process.env.RESEARCH_RUNNER === 'on';
}

/**
 * The dials, read at CALL time rather than at import.
 *
 * A spending limit that can only be changed by a deploy is not much of a
 * limit — the moment it matters is the moment somebody wants it lower NOW.
 * This job runs once every few minutes, so reading four environment variables
 * costs nothing and they mean what they say the moment they change.
 */
function dials(): {
  peoplePerTick: number;
  dailyBudget: number;
  refreshDays: number;
  maxSteps: number;
} {
  return {
    peoplePerTick: Number(process.env.RESEARCH_PEOPLE_PER_TICK ?? 10),
    dailyBudget: Number(process.env.RESEARCH_DAILY_SEARCHES ?? 200),
    refreshDays: Number(process.env.RESEARCH_REFRESH_DAYS ?? 30),
    maxSteps: Number(process.env.RESEARCH_MAX_STEPS ?? 3),
  };
}

const QUERY_TIMEOUT_MS = 15_000;

/** The page's own words, bounded at the writer. */
const MAX_SNIPPET_CHARS = 600;
const MAX_NOTE_CHARS = 200;

/** Sources with no integration on this side. Written down, never pretended. */
const NOT_INTEGRATED: ReadonlySet<string> = new Set(['register', 'roster']);

type StepStatus = 'found' | 'nothing' | 'not_attempted' | 'error';

export interface ResearchTickResult {
  readonly ran: boolean;
  /** People whose plan was executed this tick. */
  readonly people: number;
  /** Paid searches actually made. */
  readonly searches: number;
  /** Steps written down as not attempted, by source. */
  readonly not_attempted: number;
  readonly findings: number;
  /** In words, for whoever reads the report — including why nothing happened. */
  readonly verdict: string;
}

interface SearchResult {
  url?: unknown;
  title?: unknown;
  snippet?: unknown;
}

/**
 * Tavily's reply, narrowed. It is typed `object` at the source, so it is
 * checked here rather than asserted — an upstream shape change must show up as
 * „nothing found", never as an exception in a background job.
 */
function resultsOf(reply: object): { results: SearchResult[]; error: string | null } {
  const asRecord = reply as Record<string, unknown>;
  if (typeof asRecord.error === 'string') return { results: [], error: asRecord.error };
  const raw = asRecord.results;
  if (!Array.isArray(raw)) return { results: [], error: null };
  return { results: raw as SearchResult[], error: null };
}

/**
 * What Postgres jsonb refuses: a NUL, and half of a UTF-16 pair (an emoji cut
 * in two). Ops, 27 Nov: one such snippet failed the whole findings insert.
 */
const LONE_SURROGATE_RE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/gu;
const NUL = String.fromCharCode(0);

/** Pure: the text cut to at most `max` characters, never inside one, with nothing jsonb refuses. */
export function storableText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.replace(LONE_SURROGATE_RE, '').split(NUL).join('').trim();
  return trimmed === '' ? null : [...trimmed].slice(0, max).join('');
}

/** Paid searches already made today, read from the record rather than counted in memory. */
async function searchesToday(): Promise<number> {
  const result = await backgroundQuery<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM research_steps
     WHERE ran_at >= date_trunc('day', NOW()) AND status <> 'not_attempted'`,
    [],
    QUERY_TIMEOUT_MS,
  );
  return Number(result.rows[0]?.n ?? 0);
}

/**
 * 4126 item 4 (D757, Misho's yes §133): research is about work. A number
 * somebody's own labels mark as family or close is never researched, and a
 * person who is a Netai user is researched once — never again every 30 days
 * (D757 §5: once, at registration).
 */
const PRIVATE_RELATIONSHIPS: readonly string[] = ['family', 'close'];

/**
 * Who to research next: people the engine listed, longest un-researched first.
 *
 * Read from the score history rather than by rebuilding the list — the build
 * costs two minutes and this job has no business paying that. The history IS
 * the record of who the engine listed and when.
 */
/**
 * The latest history row of each listed phone, walked down the (phone,
 * built_at DESC) index one phone at a time. The plain DISTINCT ON sorted all
 * 592,768 rows to keep 3,363 of them: 15–16 s every fifteen minutes on the
 * background pool's two connections (logs, 15–16 Oct). Same rows, measured on
 * production: 4.5 s against 0.5 s, round trip included.
 */
const LATEST_LISTING_SQL = `phones AS (
       (SELECT phone FROM target_score_history ORDER BY phone LIMIT 1)
       UNION ALL
       SELECT (SELECT h.phone FROM target_score_history h
                WHERE h.phone > p.phone ORDER BY h.phone LIMIT 1)
       FROM phones p WHERE p.phone IS NOT NULL
     ),
     listed AS (
       SELECT p.phone, last.built_at, last.rank
       FROM phones p
       CROSS JOIN LATERAL (
         SELECT h.built_at, h.rank FROM target_score_history h
          WHERE h.phone = p.phone ORDER BY h.built_at DESC LIMIT 1
       ) last
     )`;

const NEXT_PEOPLE_SQL = `WITH RECURSIVE ${LATEST_LISTING_SQL}
     SELECT l.phone
     FROM listed l
     LEFT JOIN (
       SELECT phone, MAX(ran_at) AS last_run FROM research_steps GROUP BY phone
     ) r ON r.phone = l.phone
     WHERE (r.last_run IS NULL
            OR (r.last_run < NOW() - ($2::int * INTERVAL '1 day')
                AND NOT EXISTS (
                  SELECT 1 FROM "UserPhone" up JOIN "User" u ON u.id = up."userId"
                   WHERE up.phone = l.phone AND u."deletedAt" IS NULL)))
     ORDER BY r.last_run ASC NULLS FIRST, l.rank ASC
     LIMIT $1::int`;

/**
 * Ops, 29 Nov: every tick timed out at 15 s. The family-or-close check ran for
 * all ~3,900 listed phones before the limit, and its table (428 MB) is indexed
 * by phone alone. It now runs for the few candidates picked, in one query.
 */
const PRIVATE_TIES_SQL = `SELECT DISTINCT cr.contact_phone AS phone
     FROM contact_relationship_scores cr
     WHERE cr.contact_phone = ANY($1::text[]) AND cr.relationship_type = ANY($2::text[])`;

/** Candidates read per person wanted, so those with a private tie can be passed over. */
const CANDIDATES_PER_PERSON = 10;
/** Rounds of candidates one tick reads while the ones it read were all passed over. */
const MAX_CANDIDATE_ROUNDS = 5;

async function timedRead(sql: string, params: unknown[]): Promise<{ phone: string }[]> {
  try {
    return (await backgroundQuery<{ phone: string }>(sql, params, QUERY_TIMEOUT_MS)).rows;
  } catch (err) {
    if (TIMEOUT_RE.test((err as Error).message)) await logPlanOf(sql, params);
    throw err;
  }
}

async function nextPeople(limit: number, refreshDays: number): Promise<{ phone: string }[]> {
  const picked: { phone: string }[] = [];
  for (let round = 0; round < MAX_CANDIDATE_ROUNDS && picked.length < limit; round += 1) {
    const candidates = await timedRead(NEXT_PEOPLE_SQL, [
      limit * CANDIDATES_PER_PERSON,
      refreshDays,
    ]);
    if (candidates.length === 0) break;
    const phones = candidates.map((c) => c.phone);
    const tied = await timedRead(PRIVATE_TIES_SQL, [phones, PRIVATE_RELATIONSHIPS]);
    const privateTies = new Set(tied.map((t) => t.phone));
    // Recorded, they leave the front of the line, and the next round reads past them.
    await recordPrivateTies([...privateTies]);
    // A later round reads the untied ones again: they are not researched yet.
    const seen = new Set(picked.map((p) => p.phone));
    picked.push(...candidates.filter((c) => !privateTies.has(c.phone) && !seen.has(c.phone)));
    if (privateTies.size === 0) break;
  }
  return picked.slice(0, limit);
}

/** The trigger and note of a person passed over for a family or close tie. */
const PRIVATE_TIE_TRIGGER = 'private_tie';
const PRIVATE_TIE_NOTE = 'not researched: somebody marked this number family or close';

/**
 * 30 Nov: a number passed over for a private tie left no row, so it stayed
 * first in line and filled every candidate list; no tick found anyone. Like
 * the people with nothing to search (27 Nov), it now leaves one row, not
 * counted as a search, and the refresh moves past it.
 */
async function recordPrivateTies(phones: readonly string[]): Promise<void> {
  if (phones.length === 0) return;
  await backgroundQuery(
    `INSERT INTO research_steps (phone, trigger, source, query, status, note)
     SELECT p, $2, $3, '', $4, $5 FROM unnest($1::text[]) AS p`,
    [phones, PRIVATE_TIE_TRIGGER, NOTHING_TO_SEARCH_SOURCE, NOT_ATTEMPTED, PRIVATE_TIE_NOTE],
    QUERY_TIMEOUT_MS,
  );
}

/** Postgres's message when a statement ran past its timeout. */
const TIMEOUT_RE = /statement timeout/u;
/** A plan read back is cut to this many steps: it is a log line. */
const MAX_PLAN_STEPS = 30;

interface PlanNode {
  readonly 'Node Type'?: unknown;
  readonly 'Relation Name'?: unknown;
  readonly 'Index Name'?: unknown;
  readonly 'Plan Rows'?: unknown;
  readonly Plans?: unknown;
}

/** Pure: a plan as one line of its steps (kind, table or index, rows the planner expected), outermost first. */
export function planSummary(plan: unknown): string {
  const steps: string[] = [];
  const visit = (node: unknown, depth: number): void => {
    if (node === null || typeof node !== 'object' || steps.length >= MAX_PLAN_STEPS) return;
    const n = node as PlanNode;
    const on = [n['Relation Name'], n['Index Name']].filter((v) => typeof v === 'string').join('/');
    steps.push(
      `${'>'.repeat(depth)}${String(n['Node Type'])}${on === '' ? '' : `(${on})`}~${String(n['Plan Rows'])}`,
    );
    if (Array.isArray(n.Plans)) n.Plans.forEach((child) => visit(child, depth + 1));
  };
  const top = Array.isArray(plan) ? (plan[0] as { Plan?: unknown } | undefined)?.Plan : undefined;
  visit(top, 0);
  return steps.join(' ');
}

/**
 * Ops, 27–28 Nov: the query ran in about a second when measured, yet timed
 * out five times in a day and a half, once at the quietest hour. When it
 * times out, the plan Postgres chose is logged, so the slow plan names
 * itself. A plain EXPLAIN does not run the query, so this adds no load.
 */
async function logPlanOf(sql: string, params: readonly unknown[]): Promise<void> {
  try {
    const explained = await backgroundQuery<{ 'QUERY PLAN': unknown }>(
      `EXPLAIN (FORMAT JSON) ${sql}`,
      [...params],
      QUERY_TIMEOUT_MS,
    );
    // eslint-disable-next-line no-console
    console.warn(`[research] slow plan: ${planSummary(explained.rows[0]?.['QUERY PLAN'])}`);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn('[research] slow plan not read:', (err as Error).message);
  }
}

async function recordStep(
  plan: ResearchPlan,
  step: ResearchStep,
  status: StepStatus,
  note: string | null,
): Promise<number> {
  const result = await backgroundQuery<{ id: number }>(
    `INSERT INTO research_steps (phone, trigger, source, query, status, note)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [plan.phone, plan.trigger, step.source, step.query, status, note],
    QUERY_TIMEOUT_MS,
  );
  return result.rows[0].id;
}

/** The source and query of a row that says there was nothing to search. */
const NOTHING_TO_SEARCH_SOURCE = 'none';
/** The trigger of a person with no signals: no plan was made. */
const NO_PLAN_TRIGGER = 'none';
const NO_SIGNALS_NOTE = 'nothing to research: no signals about this person';
const NO_STEPS_NOTE = 'nothing to research: the plan has no steps';
const NOT_ATTEMPTED: StepStatus = 'not_attempted';

/**
 * Ops, 27 Nov: 46 ticks in a row said „10 produced a plan with no steps" —
 * the same ten people every tick, because a person with nothing to search
 * left no row, so nextPeople put them first again. Now they leave one, not
 * counted as a search, and the refresh moves past them.
 */
async function recordNothingToSearch(phone: string, trigger: string, why: string): Promise<void> {
  await backgroundQuery(
    `INSERT INTO research_steps (phone, trigger, source, query, status, note)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [phone, trigger, NOTHING_TO_SEARCH_SOURCE, '', NOT_ATTEMPTED, why],
    QUERY_TIMEOUT_MS,
  );
}

async function recordFindings(
  stepId: number,
  phone: string,
  results: SearchResult[],
): Promise<number> {
  const rows = results
    .map((r) => ({
      url: storableText(r.url, 500),
      title: storableText(r.title, 300),
      snippet: storableText(r.snippet, MAX_SNIPPET_CHARS),
    }))
    .filter((r): r is { url: string; title: string | null; snippet: string | null } => {
      return r.url !== null;
    });
  if (rows.length === 0) return 0;
  const written = await backgroundQuery<{ id: number }>(
    `INSERT INTO research_findings (step_id, phone, url, title, snippet)
     SELECT $1::int, $2::text, x.url, x.title, x.snippet
     FROM jsonb_to_recordset($3::jsonb) AS x(url text, title text, snippet text)
     ON CONFLICT (phone, url) DO NOTHING
     RETURNING id`,
    [stepId, phone, JSON.stringify(rows)],
    QUERY_TIMEOUT_MS,
  );
  return written.rows.length;
}

/**
 * LinkedIn has no API here, so the step is a web search narrowed to the site.
 * Written this way rather than silently folded into „web" so the admin report
 * still says which rule asked for what.
 */
function queryFor(step: ResearchStep): string {
  return step.source === 'linkedin' ? `${step.query} site:linkedin.com` : step.query;
}

/**
 * One tick: a few people, their plans, the steps that can actually be run.
 *
 * On the background pool, like the base walk, so a job that spends twelve
 * seconds per search can never hold a connection a person's own search is
 * waiting for.
 */
export async function runResearchOnce(): Promise<ResearchTickResult> {
  const idle = (verdict: string): ResearchTickResult => ({
    ran: false,
    people: 0,
    searches: 0,
    not_attempted: 0,
    findings: 0,
    verdict,
  });

  // A tick must never overlap itself.
  //
  // One tick is ten people times three steps times twelve seconds of search —
  // about six minutes against a fifteen-minute timer, which looks safe until
  // somebody raises RESEARCH_PEOPLE_PER_TICK or RESEARCH_MAX_STEPS. I made
  // those readable at call time on purpose, so a tick CAN now be told to run
  // longer than the gap between ticks, and setInterval would then start a
  // second one on top of the first. Two ticks reading the same budget before
  // either has written to it spend it twice — the ceiling would hold on paper
  // and not in the bank.
  if (running) {
    return idle('The previous research tick is still running; this one was skipped.');
  }
  running = true;
  try {
    return await tick(idle);
  } finally {
    running = false;
  }
}

/** True while a tick is in flight. Per process, which is where the timer is. */
let running = false;

/**
 * The three ways a selected person can produce no step at all.
 *
 * ⚠️ ALL THREE USED TO BE A `continue` WITH NOTHING WRITTEN DOWN — 27
 * September. Two passes in a row reported „0 searches, 0 findings, 0 steps not
 * attempted" over ten people who all had a name and tags, and the report was
 * identical for three completely different causes: the label reader returned
 * nothing for that phone, the name came back empty, or the plan came back with
 * no steps. „Which one" could not be answered from the log at all.
 *
 * I wrote then that the right fix is instrumentation rather than guessing,
 * because the alternative — running `readLabels` against the live database from
 * my own container — walks around `ro.sh`, and curiosity is not a reason to
 * cross that line. This is that instrumentation.
 */
interface SkipTally {
  no_signals: number;
  no_name: number;
  no_steps: number;
}

/**
 * One sentence naming which door the people left by, and only when the pass
 * did nothing at all.
 *
 * A pass that searched is explained by its own numbers; adding a tally to it
 * would be noise every quarter of an hour. Silence is the case that has no
 * other explanation, so silence is the case that gets one.
 */
function whyNobodyWasSearched(skipped: SkipTally, searches: number, notAttempted: number): string {
  if (searches > 0 || notAttempted > 0) return '';
  const doors = [
    skipped.no_signals > 0 ? `${skipped.no_signals} had no labels read back` : null,
    skipped.no_name > 0 ? `${skipped.no_name} had no readable name` : null,
    skipped.no_steps > 0 ? `${skipped.no_steps} produced a plan with no steps` : null,
  ].filter((door): door is string => door !== null);
  if (doors.length === 0) return ' Nothing ran and no person was skipped — look at the budget.';
  return ` Nothing ran: ${doors.join(', ')}.`;
}

async function tick(idle: (verdict: string) => ResearchTickResult): Promise<ResearchTickResult> {
  if (!runnerOn()) {
    return idle(
      'Automatic research is off (set RESEARCH_RUNNER=on to start it). Every step is a ' +
        'paid search, so it does not begin on its own.',
    );
  }

  if (!webSearchConfigured()) {
    // Asked once, up front. Left to discover it call by call, the runner would
    // spend its whole daily allowance writing the same error row 200 times and
    // then report a day's work.
    return idle(
      'Web search is not configured (neither TAVILY_API_KEY nor GEMINI_API_KEY); no step can run.',
    );
  }

  const { peoplePerTick, dailyBudget, refreshDays, maxSteps } = dials();
  const spent = await searchesToday();
  const remaining = dailyBudget - spent;
  if (remaining <= 0) {
    return idle(
      `Today's search budget is spent (${spent}/${dailyBudget}). ` +
        'Raise RESEARCH_DAILY_SEARCHES to allow more.',
    );
  }

  const people = await nextPeople(peoplePerTick, refreshDays);
  if (people.length === 0) {
    return idle('Nobody is due: every listed person has been researched recently.');
  }

  const phones = people.map((p) => p.phone);
  const signals = await readLabels(phones);
  const ledger = new TriggerLedger();

  let searches = 0;
  let notAttempted = 0;
  let findings = 0;
  let budget = remaining;
  const skipped: SkipTally = { no_signals: 0, no_name: 0, no_steps: 0 };

  for (const phone of phones) {
    const forPhone = signals.get(phone);
    if (forPhone === undefined) {
      skipped.no_signals += 1;
      await recordNothingToSearch(phone, NO_PLAN_TRIGGER, NO_SIGNALS_NOTE);
      continue;
    }
    // The NAME, not the label: the label carries the company word glued on, and
    // the first live run searched the register for „Levan Shalamberidze Axel
    // Member".
    const name = forPhone.name_tokens.slice(0, 2).join(' ');
    if (name === '') skipped.no_name += 1;
    const plan = ledger.record(planResearch(phone, name, forPhone));
    if (plan.steps.length === 0) {
      skipped.no_steps += 1;
      await recordNothingToSearch(phone, plan.trigger, NO_STEPS_NOTE);
    }

    for (const step of plan.steps.slice(0, maxSteps)) {
      if (NOT_INTEGRATED.has(step.source)) {
        await recordStep(plan, step, 'not_attempted', `no ${step.source} integration on this side`);
        notAttempted += 1;
        continue;
      }
      if (budget <= 0) break;
      budget -= 1;
      searches += 1;

      let reply: object;
      try {
        reply = await webSearch(queryFor(step));
      } catch (err) {
        await recordStep(plan, step, 'error', storableText((err as Error).message, MAX_NOTE_CHARS));
        continue;
      }
      const { results, error } = resultsOf(reply);
      if (error !== null) {
        await recordStep(plan, step, 'error', error.slice(0, MAX_NOTE_CHARS));
        continue;
      }
      if (results.length === 0) {
        await recordStep(plan, step, 'nothing', null);
        continue;
      }
      const stepId = await recordStep(plan, step, 'found', null);
      findings += await recordFindings(stepId, phone, results);
    }
    if (budget <= 0) break;
  }

  return {
    ran: true,
    people: phones.length,
    searches,
    not_attempted: notAttempted,
    findings,
    verdict:
      `${phones.length} people, ${searches} searches, ${findings} new findings. ` +
      (notAttempted > 0
        ? `${notAttempted} steps were NOT run (register and roster have no integration here) ` +
          'and are recorded as not attempted, not as nothing found.'
        : 'Every planned step was run.') +
      whyNobodyWasSearched(skipped, searches, notAttempted),
  };
}

export interface ResearchTrailStep {
  readonly source: string;
  readonly query: string;
  readonly status: StepStatus;
  readonly note: string | null;
  readonly ran_at: string;
  readonly findings: { url: string; title: string | null; snippet: string | null }[];
}

/** How many of one person's steps a single read returns. */
const TRAIL_LIMIT = 50;

/**
 * One person's whole research trail, the steps that were not run included.
 *
 * On the main pool: this is somebody looking at a screen and waiting, not a
 * night job. Bounded, like every read here.
 */
export async function researchTrail(phone: string): Promise<ResearchTrailStep[]> {
  const result = await query<{
    source: string;
    query: string;
    status: StepStatus;
    note: string | null;
    ran_at: Date | string;
    findings: { url: string; title: string | null; snippet: string | null }[] | null;
  }>(
    `SELECT s.source, s.query, s.status, s.note, s.ran_at,
            COALESCE(
              (SELECT jsonb_agg(jsonb_build_object('url', f.url, 'title', f.title,
                                                   'snippet', f.snippet)
                                ORDER BY f.found_at)
               FROM research_findings f WHERE f.step_id = s.id),
              '[]'::jsonb
            ) AS findings
     FROM research_steps s
     WHERE s.phone = $1
     ORDER BY s.ran_at DESC
     LIMIT $2::int`,
    [phone, TRAIL_LIMIT],
    QUERY_TIMEOUT_MS,
  );
  // ISO 8601 at the boundary — Postgres's own text form is not parseable by
  // Safari, so a date that reads fine on a Mac is „Invalid Date" on a phone.
  return result.rows.map((row) => ({
    ...row,
    ran_at: new Date(row.ran_at).toISOString(),
    findings: row.findings ?? [],
  }));
}

export interface ResearchStatus {
  readonly on: boolean;
  readonly searches_today: number;
  readonly daily_budget: number;
  readonly people_researched: number;
  readonly findings: number;
  readonly last_run: string | null;
}

/** What the runner has done, for the admin read and the morning report. */
export async function researchStatus(): Promise<ResearchStatus> {
  const result = await backgroundQuery<{
    searches_today: string;
    people: string;
    findings: string;
    last_run: Date | string | null;
  }>(
    `SELECT (SELECT COUNT(*)::text FROM research_steps
              WHERE ran_at >= date_trunc('day', NOW()) AND status <> 'not_attempted')
                                                                     AS searches_today,
            (SELECT COUNT(DISTINCT phone)::text FROM research_steps) AS people,
            (SELECT COUNT(*)::text FROM research_findings)           AS findings,
            (SELECT MAX(ran_at) FROM research_steps)                 AS last_run`,
    [],
    QUERY_TIMEOUT_MS,
  );
  const row = result.rows[0];
  return {
    on: runnerOn(),
    searches_today: Number(row?.searches_today ?? 0),
    daily_budget: dials().dailyBudget,
    people_researched: Number(row?.people ?? 0),
    findings: Number(row?.findings ?? 0),
    last_run:
      row?.last_run === null || row?.last_run === undefined
        ? null
        : new Date(row.last_run).toISOString(),
  };
}
