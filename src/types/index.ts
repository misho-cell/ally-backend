import type { AskBudgetState } from '../services/askBudget.service';
import type { PaymentHistory } from '../services/payments.service';
import type { UserEngagement } from '../services/adminUserEngagement.service';

export interface User {
  id: string;
  email: string;
  passwordHash: string;
  createdAt: string;
}

export interface UserPublic {
  id: string;
  email: string;
  createdAt: string;
}

export interface AuthPayload {
  userId: string;
  role: 'user' | 'admin';
}

export interface SuccessResponse<T> {
  success: true;
  data: T;
}

export interface ErrorResponse {
  success: false;
  error: string;
  // Machine-readable error code so clients can branch without parsing the
  // human message (e.g. insufficient_balance, admin_token_on_user_endpoint).
  reason?: string;
}

export type ApiResponse<T> = SuccessResponse<T> | ErrorResponse;

export interface InsightField {
  id: string;
  fieldKey: string;
  fieldLabel: string;
  fieldDescription: string;
  isActive: boolean;
  createdAt: string;
}

export interface ContactInsight {
  id: string;
  userId: string;
  neo4jContactId: string;
  neo4jContactName: string;
  data: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface ContactInsightWithFieldContext extends ContactInsight {
  fieldContext: InsightField[];
}

export interface ImportContact {
  name: string;
  phones: string[];
  email?: string;
  employer?: string;
  jobPosition?: string;
  city?: string;
}

export interface ImportResult {
  imported: number;
  skipped: number;
  /** #374: already saved by this owner under the same name — sent again, nothing to do. */
  unchanged?: number;
  /** #374: new contacts past this request's cap — sending the phonebook again picks them up. */
  remaining?: number;
}

export interface ChatToolParameter {
  type: string;
  required: boolean;
  description: string;
}

/**
 * A tool AS THE MODEL SEES IT — a name, a description, its parameters. That is
 * the whole of it, and `toAnthropicTool` reads exactly these three fields.
 *
 * ⚠️ IT USED TO CARRY `execute`, AND NOTHING EVER CALLED IT. The live dispatch
 * is a `switch` in `chat.service.ts`; the closures were a shape that looked
 * like the implementation. On 27 September a guard was written into one of
 * them, with eleven passing tests, and the path a person actually reaches was
 * untouched for five hours and reported as fixed. The field is gone so the
 * same reading cannot be made again.
 */
export interface ChatToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, ChatToolParameter>;
}

export interface DailyCount {
  day: string;
  count: number;
}

export interface GrowthMetrics {
  totalUsers: number;
  newUsersByDay: DailyCount[];
}

export interface RetentionMetrics {
  dau: number;
  wau: number;
  mau: number;
  activeUsersByDay: DailyCount[];
}

export interface FunnelStep {
  step: string;
  users: number;
}

export interface ActivationFunnel {
  steps: FunnelStep[];
}

export interface LabeledCount {
  label: string;
  count: number;
}

export interface CoreUsageMetrics {
  searchesByType: LabeledCount[];
  totalSearches: number;
  // D39 (ticket 7 task 5): a recorded outcome at accepted or beyond — never
  // "a name came out".
  successfulSearches: number;
  introsByStatus: LabeledCount[];
  avgNetworkSize: number;
  factsCount: number;
  insightsCount: number;
}

export interface BlockDiagnostic {
  block: string;
  message: string;
}

// How a registration attempt passed (or would pass) the invite-only gate:
// 'open' — gate disabled; 'existing' — phone already registered;
// 'social' — enough existing users have this phone in their contacts;
// 'referral' — vouched for by a subscribed user's phone number.
export type EligibilityMode = 'open' | 'existing' | 'social' | 'referral' | 'cohort';

export type EligibilityReason =
  | 'referral_required'
  | 'referrer_not_subscribed'
  // #5611 (D808 / D812): the inviter's link is full or past its end, or the
  // inviter has not saved the new person's number.
  | 'invite_link_full'
  | 'invite_link_expired'
  | 'not_in_inviter_contacts';

export interface EligibilityCheck {
  eligible: boolean;
  mode?: EligibilityMode;
  reason?: EligibilityReason;
  // Internal: set when mode === 'referral'; recorded as inviterReferralUserId.
  // Not exposed to unauthenticated clients.
  inviterUserId?: number;
  // Internal: set when mode === 'cohort' — the invite cohort whose free period
  // the account opens with (Ticket 10 Task 26). Not exposed to clients.
  cohortCode?: string;
}

export interface UserListItem {
  id: number;
  name: string | null;
  phones: string[];
  city: string | null;
  subscriptionStatus: string;
  createdAt: string | null;
  lastActiveAt: string | null;
  /** The earliest thing they did in Netai themselves; null = never came in. */
  netaiFirstEntryAt: string | null;
  contactsCount: number;
}

export interface UserAccount {
  id: number;
  name: string | null;
  email: string | null;
  employer: string | null;
  jobPosition: string | null;
  city: string | null;
  phones: string[];
  createdAt: string | null;
  deletedAt: string | null;
  subscriptionTier: string;
  subscriptionStatus: string;
  trialEndsAt: string | null;
  currentPeriodEndsAt: string | null;
  paddleCustomerId: string | null;
  // Referral: who vouched for this user at registration, and how many
  // registrations this user has vouched for.
  invitedBy: { id: number; name: string | null } | null;
  invitedCount: number;
}

export interface UserNetwork {
  contactsCount: number;
  tagsCount: number;
  blockedCount: number;
  deceasedCount: number;
  firstDegree: number | null;
  secondDegree: number | null;
  // Ticket 7 task 16: the old-Ally colour backfill counted by tier (green/
  // blue/yellow/red), comparable against the founder's own 69+150 (D38).
  tiersByColour: LabeledCount[];
}

export interface UserActivity {
  threadsCount: number;
  messageCount: number;
  firstActivityAt: string | null;
  lastActivityAt: string | null;
  activityByDay: DailyCount[];
}

export interface RecentSearch {
  query: string;
  tool: string | null;
  flagged: boolean;
  resultCount: number | null;
  // D39's six-rung ladder per search (ticket 7 task 5): the recorded outcome,
  // the refusal reason when one was given, and the "did it actually work"
  // answer from the follow-up. null = no outcome recorded yet.
  outcome: string | null;
  outcomeReason: string | null;
  outcomeWorked: boolean | null;
  createdAt: string;
}

export interface UserSearches {
  totalSearches: number;
  byType: LabeledCount[];
  flaggedCount: number;
  // D39 (ticket 7 task 5): success is a recorded outcome at accepted or
  // beyond — never "a name came out" (this counted resultCount > 0 until
  // 27 Aug, exactly the miscount the founder's ruling forbids).
  successfulSearches: number;
  recent: RecentSearch[];
}

export interface UserOutcomes {
  introRequestsMade: number;
  introRequestsByStatus: LabeledCount[];
  introRequestsMediated: number;
  insightsSaved: number;
  factsSubmitted: number;
  /** Ticket 16 Task 92: facts this account took back — shown, never folded into the count above. */
  factsRetracted: number;
  // The ladder counted per rung (ticket 7 task 5); 'none' = searches with no
  // outcome recorded yet.
  searchOutcomesByRung: LabeledCount[];
}

export interface UserContextEntry {
  key: string;
  value: string;
  updatedAt: string;
}

export interface UserMemory {
  profile: UserContextEntry[];
  privateContext: UserContextEntry[];
  nudgesSent: number;
  notificationFrequencyDays: number | null;
  consecutiveNoOpens: number | null;
  lastNudgeAt: string | null;
  pausedUntil: string | null;
  distressUntil: string | null;
}

export interface UserDevice {
  deviceId: string;
  userAgent: string | null;
  ip: string | null;
  requestCount: number;
  firstSeen: string;
  lastSeen: string;
}

export interface UserDevices {
  devices: UserDevice[];
  pushSubscriptionsCount: number;
}

// Milestone derived from an existing timestamp (no dedicated event table).
// `type` is a stable key the client localizes; events are sorted ascending.
export interface UserTimelineEvent {
  type: 'signup' | 'first_search' | 'first_intro_request' | 'first_nudge' | 'last_active';
  at: string;
}

/**
 * The three states of an account and the flags beside them (Ticket 10 Task 9,
 * D103): has this person used Netai, do they pay for it, did they pay for old
 * Ally, and are they one of us.
 */
export interface UserAccountStates {
  account_state: 'ally_account' | 'netai_user';
  netai_subscriber: boolean;
  old_ally_paid: boolean;
  staff: boolean;
  /** How old-Ally paid is read: bought the premium map and never cancelled it. */
  old_ally_paid_source: 'boughtPremiumMapAt IS NOT NULL AND cancelledPremiumMapAt IS NULL';
}

/**
 * Usage the way the founder defined it (Ticket 10 Task 28 (b), D127): the
 * first real goal and the first action on it, the incoming tasks the person
 * helped on (counted separately), and the payment history.
 */
export interface UserUsage {
  /** The first goal on which a question actually went out, and when. */
  first_real_task: {
    task_id: number;
    title: string;
    created_at: string;
    first_action_at: string;
  } | null;
  own_tasks: number;
  /** Goals with at least one ask sent or the ask-around consent given. */
  tasks_with_action: number;
  helped_on: {
    asks_received: number;
    asks_answered: number;
    /** Distinct other people's goals this person answered on. */
    tasks_helped: number;
  };
  /** Answers to the feedback questions of the question bank. */
  feedback_answers: number;
  payments: PaymentHistory;
}

/** #1684 (A1): one ask on the admin per-user page. */
export interface AdminAskRow {
  id: number;
  task_id: number;
  /** 'sent' = this person asked; 'received' = this person was asked. */
  direction: 'sent' | 'received';
  other_user_id: number;
  other_name: string | null;
  /** askState.ts: held is not listed here (a held ask has no row yet). */
  state: string;
  sent_at: string;
  seen_at: string | null;
  later_until: string | null;
  first_answer_at: string | null;
  closed_at: string | null;
  /** 1694 (A11): likely_yes / possibly / not_his_field / ask_him; null on older asks. */
  prematch: string | null;
  /** Which of his own data gave the word (boundary, own_profile, own_note, label, …). */
  prematch_source: string | null;
}

/** 1689 (A6): one person's answer record in one field (admin only). */
export interface AnswerStatsRow {
  readonly field: string;
  readonly asked: number;
  readonly yes: number;
  readonly no: number;
  readonly referred: number;
  readonly later: number;
  readonly silent: number;
  readonly first_answer_minutes_median: number | null;
  readonly helped: number;
  readonly bridged: number;
}

export interface UserProfile {
  account: UserAccount;
  /** #7728: a fuller name from others' labels, when the registered one is a single word or lower case. */
  suggestedFullName?: string | null;
  /** Absent only when the block itself failed, which the diagnostics then name. */
  usage?: UserUsage;
  /** Absent only when the block itself failed, which the diagnostics then name. */
  states?: UserAccountStates;
  network: UserNetwork;
  activity: UserActivity;
  searches: UserSearches;
  outcomes: UserOutcomes;
  memory: UserMemory;
  devices: UserDevices;
  costs: UserCosts;
  wallet: UserWallet;
  referral: UserReferral;
  /** null when the account came through no invitation group. */
  cohort: UserCohort | null;
  timeline: UserTimelineEvent[];
  /**
   * The account's growth-ask budget and the fatigue arithmetic behind it
   * (ticket 9 task 17). Shape owned by askBudget.service; absent only when
   * that block itself failed, which the diagnostics then name.
   */
  askBudget?: AskBudgetState;
  /** #1684: the asks this person sent and received, newest first, each with its state. */
  asks?: AdminAskRow[];
  // Populated only when a non-account block failed; the rest still render.
  diagnostics?: BlockDiagnostic[];
  /** 1689 (A6): this person's answer record by field; admin only, read-only. */
  answerStats?: AnswerStatsRow[];
  /** 1698 (A15): what the person said they are open to, switched-off ones included. */
  offers?: ReadonlyArray<{
    readonly id: number;
    readonly text: string;
    readonly field: string | null;
    readonly created_at: string;
    readonly active: boolean;
  }>;
  /** Lika 23 Dec: Netai entry, sessions, conversations, registration, uploads. */
  engagement?: UserEngagement;
}

export interface CostByKind {
  label: string;
  costUsd: number;
}

export interface CostTopSpender {
  userId: string;
  name: string | null;
  costUsd: number;
}

export interface CostMetrics {
  last30dUsd: number;
  byKind: CostByKind[];
  topSpenders: CostTopSpender[];
}

export interface UserCosts {
  last30dUsd: number;
  totalUsd: number;
  byKind: CostByKind[];
}

export interface UserWallet {
  balance: number;
  grantedThisMonth: number;
  spentThisMonth: number;
}

export interface UserReferral {
  balanceUsd: number;
  totalEarnedUsd: number;
  totalSpentUsd: number;
  earningsCount: number;
  invitedCount: number;
}

/**
 * The invitation group the account came through (Ticket 12 Task 12, D137):
 * the admin page's „group: LAUNCH2026, day N/20" line, matched on the server
 * so the screen never pairs a person to a group by name.
 */
export interface UserCohort {
  code: string;
  name: string;
  /** Calendar days since registration, day 0 = the day they signed up. */
  day: number;
  trial_days: number;
  trial_ends_at: string | null;
}

export interface AnalyticsOverview {
  growth: GrowthMetrics;
  retention: RetentionMetrics;
  funnel: ActivationFunnel;
  usage: CoreUsageMetrics;
  costs: CostMetrics;
  // Populated only when one or more blocks failed; lets the dashboard render
  // the blocks that succeeded instead of failing the whole request.
  diagnostics?: BlockDiagnostic[];
}
