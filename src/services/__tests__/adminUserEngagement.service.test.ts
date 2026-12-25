jest.mock('../../db/postgres/client', () => ({ query: jest.fn(), __esModule: true }));

import { query } from '../../db/postgres/client';
import {
  RegistrationStep,
  contactUploadLinks,
  contactUploads,
  conversationSessions,
  messageCounts,
  netaiPresence,
  pickInstant,
  registrationStatus,
  threadDurations,
  unansweredMessages,
  userEngagement,
} from '../adminUserEngagement.service';

const mockQuery = query as jest.MockedFunction<typeof query>;

function rows(data: unknown[]): never {
  return { rows: data, rowCount: data.length } as never;
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('pickInstant', () => {
  it('takes the earliest or the latest of what is there, ignoring absences', () => {
    const values = [null, new Date('2026-12-02T10:00:00Z'), '2026-12-01T09:00:00Z', undefined];
    expect(pickInstant(values, false)).toBe('2026-12-01T09:00:00.000Z');
    expect(pickInstant(values, true)).toBe('2026-12-02T10:00:00.000Z');
  });

  it('is null when nothing happened at all', () => {
    expect(pickInstant([null, undefined], false)).toBeNull();
  });
});

describe('netaiPresence', () => {
  it('first entry is the earliest thing the person did: a line, a visit or a search', async () => {
    mockQuery.mockResolvedValueOnce(
      rows([
        {
          first_message: new Date('2026-12-10T12:00:00Z'),
          last_message: new Date('2026-12-20T12:00:00Z'),
          first_session: new Date('2026-12-09T08:00:00Z'),
          last_session: new Date('2026-12-21T08:00:00Z'),
          first_search: null,
          last_search: null,
          ally_last_login: new Date('2025-03-01T00:00:00Z'),
        },
      ]),
    );

    const presence = await netaiPresence(7);

    expect(presence).toEqual({
      firstEntryAt: '2026-12-09T08:00:00.000Z',
      lastActivityAt: '2026-12-21T08:00:00.000Z',
      allyLastLoginAt: '2025-03-01T00:00:00.000Z',
    });
    // The person's own rows only — Netai's lines are not them coming in.
    expect(String(mockQuery.mock.calls[0][0])).toContain("role = 'user' AND kind = 'message'");
  });

  it('an account that never came into Netai has no first entry', async () => {
    mockQuery.mockResolvedValueOnce(
      rows([
        {
          first_message: null,
          last_message: null,
          first_session: null,
          last_session: null,
          first_search: null,
          last_search: null,
          ally_last_login: null,
        },
      ]),
    );

    expect((await netaiPresence(7)).firstEntryAt).toBeNull();
  });
});

describe('messageCounts', () => {
  it('splits the person from Netai and counts what was left unanswered', async () => {
    mockQuery.mockResolvedValueOnce(
      rows([{ user_messages: '12', assistant_messages: '15', unanswered: '2' }]),
    );

    expect(await messageCounts(7)).toEqual({
      userMessages: 12,
      assistantMessages: 15,
      unanswered: 2,
    });
    const [sql, params] = mockQuery.mock.calls[0];
    // Unanswered = nothing Netai said in that thread came after the line,
    // and the line is old enough that an answer is not merely still coming.
    expect(String(sql)).toContain('last_answer IS NULL OR last_answer < created_at');
    expect(params).toEqual([7, 10]);
  });
});

describe('unansweredMessages', () => {
  it('lists the person’s unanswered lines with thread and time, capped', async () => {
    mockQuery.mockResolvedValueOnce(
      rows([
        { thread_id: 31, content: 'ვინ იცნობს?', created_at: new Date('2026-12-20T10:00:00Z') },
      ]),
    );

    expect(await unansweredMessages(7)).toEqual([
      { threadId: 31, content: 'ვინ იცნობს?', createdAt: '2026-12-20T10:00:00.000Z' },
    ]);
    expect(mockQuery.mock.calls[0][1]).toEqual([7, 10, 50]);
  });
});

describe('conversationSessions', () => {
  it('reads totals from the window and each sitting from its row', async () => {
    mockQuery.mockResolvedValueOnce(
      rows([
        {
          started_at: new Date('2026-12-20T10:00:00Z'),
          ended_at: new Date('2026-12-20T10:25:00Z'),
          minutes: '25',
          user_messages: '6',
          assistant_messages: '7',
          total: '3',
          total_minutes: '40',
        },
      ]),
    );

    const summary = await conversationSessions(7);

    expect(summary).toEqual({
      total: 3,
      totalMinutes: 40,
      idleMinutes: 30,
      recent: [
        {
          startedAt: '2026-12-20T10:00:00.000Z',
          endedAt: '2026-12-20T10:25:00.000Z',
          minutes: 25,
          userMessages: 6,
          assistantMessages: 7,
        },
      ],
    });
    expect(mockQuery.mock.calls[0][1]).toEqual([7, 30, 20]);
  });

  it('no sittings is zero, not an error', async () => {
    mockQuery.mockResolvedValueOnce(rows([]));

    expect(await conversationSessions(7)).toEqual({
      total: 0,
      totalMinutes: 0,
      idleMinutes: 30,
      recent: [],
    });
  });
});

describe('threadDurations', () => {
  it('measures each conversation from its first to its last message', async () => {
    mockQuery.mockResolvedValueOnce(
      rows([
        {
          id: 31,
          title: 'იურისტი',
          type: 'task',
          started_at: new Date('2026-12-20T10:00:00Z'),
          ended_at: new Date('2026-12-20T11:30:00Z'),
          user_messages: '4',
          assistant_messages: '5',
        },
      ]),
    );

    expect(await threadDurations(7)).toEqual([
      {
        threadId: 31,
        title: 'იურისტი',
        type: 'task',
        startedAt: '2026-12-20T10:00:00.000Z',
        endedAt: '2026-12-20T11:30:00.000Z',
        minutes: 90,
        userMessages: 4,
        assistantMessages: 5,
      },
    ]);
  });
});

describe('registrationStatus', () => {
  it('is complete with a phone, a name and a live subscription', async () => {
    mockQuery.mockResolvedValueOnce(
      rows([
        {
          name: 'ლიკა',
          subscription_status: 'trialing',
          has_phone: true,
          own_contacts: '0',
          wrote: false,
        },
      ]),
    );

    const status = await registrationStatus(7);

    expect(status?.complete).toBe(true);
    expect(status?.steps[RegistrationStep.Contacts]).toBe(false);
    expect(status?.steps[RegistrationStep.FirstMessage]).toBe(false);
    // Reverse ties are somebody else's phonebook, not an upload of theirs.
    expect(mockQuery.mock.calls[0][1]).toEqual([7, 'reverse_tie']);
  });

  it('is not complete without a live subscription, and a blank name is no name', async () => {
    mockQuery.mockResolvedValueOnce(
      rows([
        {
          name: '  ',
          subscription_status: 'inactive',
          has_phone: true,
          own_contacts: '3',
          wrote: true,
        },
      ]),
    );

    const status = await registrationStatus(7);

    expect(status?.complete).toBe(false);
    expect(status?.steps[RegistrationStep.Name]).toBe(false);
    expect(status?.steps[RegistrationStep.Contacts]).toBe(true);
    expect(status?.ownContacts).toBe(3);
  });

  it('is null for an account that does not exist', async () => {
    mockQuery.mockResolvedValueOnce(rows([]));

    expect(await registrationStatus(7)).toBeNull();
  });
});

describe('contact uploads and links', () => {
  it('reports each upload with what it asked for, added and skipped', async () => {
    mockQuery.mockResolvedValueOnce(
      rows([
        {
          created_at: new Date('2026-12-22T09:00:00Z'),
          source: 'vcf_import',
          requested: 410,
          imported: 402,
          skipped: 8,
          in_progress: false,
        },
      ]),
    );

    expect(await contactUploads(7)).toEqual([
      {
        at: '2026-12-22T09:00:00.000Z',
        source: 'vcf_import',
        requested: 410,
        imported: 402,
        skipped: 8,
        inProgress: false,
      },
    ]);
  });

  it('says whether each upload link sent was used', async () => {
    mockQuery.mockResolvedValueOnce(
      rows([
        {
          created_at: new Date('2026-12-22T08:00:00Z'),
          used_at: null,
          expires_at: new Date('2026-12-23T08:00:00Z'),
        },
      ]),
    );

    expect(await contactUploadLinks(7)).toEqual([
      {
        createdAt: '2026-12-22T08:00:00.000Z',
        usedAt: null,
        expiresAt: '2026-12-23T08:00:00.000Z',
      },
    ]);
  });
});

describe('userEngagement', () => {
  it('is null for an account that does not exist, without reading the rest', async () => {
    mockQuery.mockResolvedValueOnce(rows([]));

    expect(await userEngagement(7)).toBeNull();
    expect(mockQuery).toHaveBeenCalledTimes(1);
  });

  it('a failing read fails the block, so the page names it rather than showing zeros', async () => {
    mockQuery
      .mockResolvedValueOnce(
        rows([
          {
            name: 'ლიკა',
            subscription_status: 'active',
            has_phone: true,
            own_contacts: '0',
            wrote: true,
          },
        ]),
      )
      .mockRejectedValueOnce(new Error('canceling statement due to statement timeout'));
    mockQuery.mockResolvedValue(rows([]));

    await expect(userEngagement(7)).rejects.toThrow('statement timeout');
  });
});
