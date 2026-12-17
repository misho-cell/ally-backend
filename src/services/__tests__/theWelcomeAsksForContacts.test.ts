const mockQuery = jest.fn();
jest.mock('../../db/postgres/client', () => ({
  query: (...args: unknown[]) => mockQuery(...args),
}));
const mockMayGo = jest.fn();
jest.mock('../whatsappChannel.service', () => ({
  ...jest.requireActual('../whatsappChannel.service'),
  paidTemplateMayGo: (...args: unknown[]) => mockMayGo(...args),
}));
const mockLink = jest.fn();
const mockRecordAsked = jest.fn();
jest.mock('../whatsappContactsAsk.service', () => ({
  contactsLinkForWelcome: (...args: unknown[]) => mockLink(...args),
  recordContactsAsked: (...args: unknown[]) => mockRecordAsked(...args),
}));

import { WELCOME_CONTACTS_TEMPLATE } from '../whatsappChannel.service';
import { NETAI_TEMPLATES } from '../whatsappSetup.service';
import { WelcomeStatus, welcomeInWhatsapp } from '../whatsappWelcome.service';

const USER = 4242;
const LINK = 'https://api.netai.guru/contacts-upload/abc';
const fetchMock = jest.fn();

function sentTemplate(call: number): { name: string; components?: unknown } {
  return JSON.parse(String(fetchMock.mock.calls[call][1].body)).template;
}

function delivered(): object {
  return { ok: true, status: 200, json: async () => ({ messages: [{ id: 'wamid.1' }] }) };
}

beforeEach(() => {
  mockQuery
    .mockReset()
    .mockResolvedValueOnce({ rows: [{ recent: false }] })
    .mockResolvedValueOnce({ rows: [{ phone: '+995500000000' }] })
    .mockResolvedValue({ rows: [], rowCount: 1 });
  mockMayGo.mockReset().mockResolvedValue(true);
  mockLink.mockReset();
  mockRecordAsked.mockReset().mockResolvedValue(undefined);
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

/** Misho, 17 Dec: the contacts ask goes when WhatsApp is turned on, not only on the first line written. */
describe('the welcome when WhatsApp is turned on', () => {
  it('asks a member with no contacts for them, with their own link, and records the ask', async () => {
    mockLink.mockResolvedValue(LINK);
    fetchMock.mockResolvedValue(delivered());
    await expect(welcomeInWhatsapp(USER)).resolves.toBe(WelcomeStatus.Sent);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const template = sentTemplate(0);
    expect(template.name).toBe(WELCOME_CONTACTS_TEMPLATE);
    expect(JSON.stringify(template.components)).toContain(LINK);
    expect(mockRecordAsked).toHaveBeenCalledWith(USER);
  });

  it('sends the plain welcome to a member who already has contacts', async () => {
    mockLink.mockResolvedValue(null);
    fetchMock.mockResolvedValue(delivered());
    await expect(welcomeInWhatsapp(USER)).resolves.toBe(WelcomeStatus.Sent);
    expect(sentTemplate(0).name).toBe('netai_welcome');
    expect(mockRecordAsked).not.toHaveBeenCalled();
  });

  it('falls back to the plain welcome while Meta has not approved the new one', async () => {
    mockLink.mockResolvedValue(LINK);
    fetchMock
      .mockResolvedValueOnce({
        ok: false,
        status: 404,
        json: async () => ({
          error: { message: 'Template name does not exist in the translation' },
        }),
      })
      .mockResolvedValueOnce(delivered());
    await expect(welcomeInWhatsapp(USER)).resolves.toBe(WelcomeStatus.Sent);
    expect(sentTemplate(1).name).toBe('netai_welcome');
    expect(mockRecordAsked).not.toHaveBeenCalled();
  });

  it('still welcomes when the link cannot be made', async () => {
    mockLink.mockRejectedValue(new Error('db down'));
    fetchMock.mockResolvedValue(delivered());
    await expect(welcomeInWhatsapp(USER)).resolves.toBe(WelcomeStatus.Sent);
    expect(sentTemplate(0).name).toBe('netai_welcome');
  });

  it('is submitted to Meta with Lika’s text and the link in the middle', () => {
    const spec = NETAI_TEMPLATES.find((t) => t.name === WELCOME_CONTACTS_TEMPLATE);
    expect(spec?.body).toContain('დაამატე შენი კონტაქტები ამ ბმულზე {{1}}');
    expect(spec?.body.startsWith('WhatsApp-ში შეტყობინებების მიღება ჩართულია.')).toBe(true);
    expect(spec?.example).toHaveLength(1);
  });
});
