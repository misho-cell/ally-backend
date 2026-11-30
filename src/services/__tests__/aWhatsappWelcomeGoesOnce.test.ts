const mockQuery = jest.fn();
jest.mock('../../db/postgres/client', () => ({
  query: (...args: unknown[]) => mockQuery(...args),
}));
const mockMayGo = jest.fn();
jest.mock('../whatsappChannel.service', () => ({
  ...jest.requireActual('../whatsappChannel.service'),
  paidTemplateMayGo: (...args: unknown[]) => mockMayGo(...args),
}));

import { readFileSync } from 'fs';
import { join } from 'path';
import { WelcomeStatus, welcomeInWhatsapp } from '../whatsappWelcome.service';

const USER = 4242;
const fetchMock = jest.fn();

beforeEach(() => {
  mockQuery.mockReset();
  mockMayGo.mockReset().mockResolvedValue(true);
  fetchMock.mockReset();
  global.fetch = fetchMock as unknown as typeof fetch;
  process.env.WHATSAPP_CHANNEL_ON = 'true';
  process.env.WHATSAPP_WELCOME_TEMPLATE = 'netai_welcome';
  process.env.WHATSAPP_PHONE_ID = 'phone-id';
  process.env.WHATSAPP_TOKEN = 'token';
});

afterAll(() => {
  delete process.env.WHATSAPP_CHANNEL_ON;
  delete process.env.WHATSAPP_WELCOME_TEMPLATE;
});

/** Misho, 25 Oct (via the frontend): a welcome in WhatsApp when the switch is turned on. */
describe('the WhatsApp welcome', () => {
  /** Misho, 27 Oct: the welcome is a paid template, held to the same caps. */
  it('waits, unsent and unmarked, while the paid caps say no', async () => {
    mockMayGo.mockResolvedValue(false);
    mockQuery
      .mockResolvedValueOnce({ rows: [{ recent: false }] })
      .mockResolvedValueOnce({ rows: [{ phone: '+995500000000' }] });
    await expect(welcomeInWhatsapp(USER)).resolves.toBe(WelcomeStatus.Capped);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mockQuery).toHaveBeenCalledTimes(2);
  });

  it('goes out as the approved template, once, and is recorded', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ recent: false }] })
      .mockResolvedValueOnce({ rows: [{ phone: '+995500000000' }] })
      .mockResolvedValue({ rows: [], rowCount: 1 });
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ messages: [{ id: 'wamid.1' }] }),
    });
    await expect(welcomeInWhatsapp(USER)).resolves.toBe(WelcomeStatus.Sent);
    const sent = JSON.parse(String(fetchMock.mock.calls[0][1].body));
    expect(sent.template.name).toBe('netai_welcome');
    expect(sent.template.components).toBeUndefined();
    expect(mockQuery.mock.calls[2][0]).toContain('SET welcome_sent_at = NOW()');
    expect(mockQuery.mock.calls[3][0]).toContain('INSERT INTO whatsapp_messages');
  });

  it('is not sent again within the repeat window', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ recent: true }] });
    await expect(welcomeInWhatsapp(USER)).resolves.toBe(WelcomeStatus.AlreadySent);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('is never sent while the channel is off', async () => {
    process.env.WHATSAPP_CHANNEL_ON = 'false';
    mockQuery.mockResolvedValueOnce({ rows: [{ enabled: false }] });
    await expect(welcomeInWhatsapp(USER)).resolves.toBe(WelcomeStatus.ChannelOff);
    expect(mockQuery).toHaveBeenCalledTimes(1);
    expect(mockQuery.mock.calls[0][0]).toContain('FROM app_flags');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('uses Netai’s own template unless a variable names another', async () => {
    delete process.env.WHATSAPP_WELCOME_TEMPLATE;
    mockQuery
      .mockResolvedValueOnce({ rows: [{ recent: false }] })
      .mockResolvedValueOnce({ rows: [{ phone: '+995500000000' }] })
      .mockResolvedValue({ rows: [], rowCount: 1 });
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ messages: [{ id: 'wamid.2' }] }),
    });
    await welcomeInWhatsapp(USER);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1].body)).template.name).toBe('netai_welcome');
  });

  it('says it failed, without marking it sent, when WhatsApp refuses', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ recent: false }] })
      .mockResolvedValueOnce({ rows: [{ phone: '+995500000000' }] });
    fetchMock.mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({ error: { message: 'template not approved' } }),
    });
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(welcomeInWhatsapp(USER)).resolves.toBe(WelcomeStatus.Failed);
    expect(mockQuery).toHaveBeenCalledTimes(2);
    error.mockRestore();
  });

  it('is sent only when the profile switch goes from off to on', () => {
    const routes = readFileSync(
      join(__dirname, '..', '..', 'api', 'routes', 'profile.routes.ts'),
      'utf8',
    );
    expect(routes).toContain('const turnedOn = optedIn && !before.opted_in;');
    expect(routes).toContain('welcome_status: welcome');
  });
});

/** Lika's test, 30 Nov: Meta's „failed" report was thrown away. */
describe('a failed WhatsApp delivery', () => {
  it('is read as its error code and title, nothing else', () => {
    const { failedDeliveriesOf } = jest.requireActual('../whatsappSeen.service') as {
      failedDeliveriesOf: (p: unknown) => string[];
    };
    const payload = {
      entry: [
        {
          changes: [
            {
              value: {
                statuses: [
                  { id: 'a', status: 'failed', errors: [{ code: 131047, title: 'Re-engagement' }] },
                  { id: 'b', status: 'read' },
                ],
              },
            },
          ],
        },
      ],
    };
    expect(failedDeliveriesOf(payload)).toEqual(['code 131047 (Re-engagement)']);
    expect(failedDeliveriesOf(null)).toEqual([]);
  });
});
