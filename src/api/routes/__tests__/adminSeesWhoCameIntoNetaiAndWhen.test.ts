jest.mock('../../../db/postgres/client', () => ({
  __esModule: true,
  query: jest.fn(),
  default: {},
}));
jest.mock('../../middleware/auth.middleware', () => ({
  __esModule: true,
  ...jest.requireActual('../../middleware/auth.middleware'),
  authenticateJwt: (req: { user?: unknown }, _res: unknown, next: () => void): void => {
    req.user = { userId: '900100' };
    next();
  },
  requireAdminRole: (_req: unknown, _res: unknown, next: () => void): void => next(),
}));
jest.mock('../../../services/adminUsers.service', () => ({
  __esModule: true,
  ...jest.requireActual('../../../services/adminUsers.service'),
  listUsers: jest.fn(),
}));
jest.mock('../../../services/adminUserEngagement.service', () => ({
  __esModule: true,
  ...jest.requireActual('../../../services/adminUserEngagement.service'),
  unansweredMessages: jest.fn(),
}));

import express from 'express';
import type { AddressInfo } from 'net';
import type { Server } from 'http';
import adminRouter, { firstEntryRangeOf } from '../admin.routes';
import { listUsers } from '../../../services/adminUsers.service';
import { unansweredMessages } from '../../../services/adminUserEngagement.service';

/**
 * Lika, 23 Dec: the users list by the day a person first came into Netai, and
 * the lines Netai never answered — the second behind the conversation reader,
 * because they are the person's own words. Fictional ids only.
 */
const mockList = listUsers as jest.MockedFunction<typeof listUsers>;
const mockUnanswered = unansweredMessages as jest.MockedFunction<typeof unansweredMessages>;

let server: Server;
let base: string;

beforeAll((done) => {
  const app = express();
  app.use(express.json());
  app.use('/admin', adminRouter);
  server = app.listen(0, () => {
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/admin`;
    done();
  });
});
afterAll((done) => {
  server.close(() => done());
});
beforeEach(() => {
  jest.clearAllMocks();
  delete process.env.PILOT_CONVERSATION_READER_UNTIL;
  process.env.PILOT_CONVERSATION_READER_USER_IDS = '900100';
});

describe('firstEntryRangeOf', () => {
  it('is no filter when neither side is given', () => {
    expect(firstEntryRangeOf(undefined, '')).toBeNull();
  });

  it('keeps one open side', () => {
    expect(firstEntryRangeOf('2026-12-20', undefined)).toEqual({ from: '2026-12-20', to: null });
  });

  it.each([
    ['20-12-2026', undefined],
    ['2026-02-30', undefined],
    ['2026-12-21', '2026-12-20'],
    [['2026-12-20'], undefined],
  ])('refuses %p … %p', (from, to) => {
    expect(firstEntryRangeOf(from, to)).toBe('invalid');
  });
});

describe('GET /admin/users with a first-entry filter', () => {
  it('passes the Tbilisi days to the list', async () => {
    mockList.mockResolvedValueOnce([]);

    const res = await fetch(`${base}/users?first_entry_from=2026-12-20&first_entry_to=2026-12-24`);

    expect(res.status).toBe(200);
    expect(mockList).toHaveBeenCalledWith({
      query: '',
      limit: 0,
      subscribedOnly: false,
      firstEntry: { from: '2026-12-20', to: '2026-12-24' },
    });
  });

  it('answers 400 to a day that is not a day, and reads nothing', async () => {
    const res = await fetch(`${base}/users?first_entry_from=yesterday`);

    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({
      success: false,
      error: 'first_entry_from/to: YYYY-MM-DD',
    });
    expect(mockList).not.toHaveBeenCalled();
  });

  it('answers 500 without the database’s words when the read fails', async () => {
    mockList.mockRejectedValueOnce(new Error('relation "fe" does not exist'));

    const res = await fetch(`${base}/users`);

    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain('relation');
  });
});

describe('GET /admin/pilot/unanswered', () => {
  it('is refused while the reader is switched off', async () => {
    const res = await fetch(`${base}/pilot/unanswered?user_id=900001`);

    expect(res.status).toBe(403);
    expect(mockUnanswered).not.toHaveBeenCalled();
  });

  it('is refused to an admin not on the reader list', async () => {
    process.env.PILOT_CONVERSATION_READER_UNTIL = new Date(Date.now() + 86_400_000).toISOString();
    process.env.PILOT_CONVERSATION_READER_USER_IDS = '900999';

    const res = await fetch(`${base}/pilot/unanswered?user_id=900001`);

    expect(res.status).toBe(403);
    expect(mockUnanswered).not.toHaveBeenCalled();
  });

  it('lists the unanswered lines for a reader inside the window', async () => {
    process.env.PILOT_CONVERSATION_READER_UNTIL = new Date(Date.now() + 86_400_000).toISOString();
    const line = { threadId: 31, content: 'ვინ იცნობს?', createdAt: '2026-12-20T10:00:00.000Z' };
    mockUnanswered.mockResolvedValueOnce([line]);

    const res = await fetch(`${base}/pilot/unanswered?user_id=900001`);

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      success: true,
      data: { user_id: 900001, messages: [line] },
    });
  });

  it('answers 400 without a user id', async () => {
    process.env.PILOT_CONVERSATION_READER_UNTIL = new Date(Date.now() + 86_400_000).toISOString();

    const res = await fetch(`${base}/pilot/unanswered?user_id=abc`);

    expect(res.status).toBe(400);
  });
});
