const mockQuery = jest.fn();
const mockEvent = jest.fn();
const mockLink = jest.fn();
const mockLanguage = jest.fn();
const mockReply = jest.fn();
jest.mock('../../db/postgres/client', () => ({
  __esModule: true,
  query: (...a: unknown[]) => mockQuery(...a),
}));
jest.mock('../productEvents.service', () => ({
  recordProductEvent: (...a: unknown[]) => mockEvent(...a),
}));
jest.mock('../contactUploadLinks.service', () => ({
  WHATSAPP_LINK_MINUTES: 1440,
  createUploadLink: (...a: unknown[]) => mockLink(...a),
}));
jest.mock('../threads.service', () => ({
  userLanguage: (...a: unknown[]) => mockLanguage(...a),
}));
jest.mock('../whatsappChannel.service', () => ({
  replyInWhatsapp: (...a: unknown[]) => mockReply(...a),
}));

import { readFileSync } from 'fs';
import { join } from 'path';
import {
  askForContactsOnce,
  CONTACTS_ASKED_EVENT,
  contactsAskLine,
} from '../whatsappContactsAsk.service';

const URL_ = 'https://api.example/contacts-upload/abc';

/** Misho, 15 Dec: a WhatsApp member with no contacts is asked for them once, with the reason. */
describe('the WhatsApp contacts ask', () => {
  afterAll(() => {
    delete process.env.GOOGLE_CONTACTS_CLIENT_ID;
    delete process.env.GOOGLE_CONTACTS_CLIENT_SECRET;
  });

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.GOOGLE_CONTACTS_CLIENT_ID = 'client-id';
    process.env.GOOGLE_CONTACTS_CLIENT_SECRET = 'client-secret';
    mockLink.mockResolvedValue({ url: URL_, expiresAt: '2026-12-16T12:00:00Z' });
    mockLanguage.mockResolvedValue('ka');
  });

  it('says why and carries the member’s link, in their language', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ ask: true }] });

    await expect(askForContactsOnce(42, '995555000000')).resolves.toBe(true);

    expect(mockEvent).toHaveBeenCalledWith(42, CONTACTS_ASKED_EVENT);
    expect(mockLink).toHaveBeenCalledWith('42', 1440);
    const [, phone, text] = mockReply.mock.calls[0] as [number, string, string];
    expect(phone).toBe('995555000000');
    expect(text).toContain('შენი კონტაქტები მჭირდება');
    expect(text).toContain(URL_);
  });

  it('records the ask before sending it, so two lines at once do not ask twice', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ ask: true }] });
    await askForContactsOnce(42, '995555000000');
    expect(mockEvent.mock.invocationCallOrder[0]).toBeLessThan(
      mockReply.mock.invocationCallOrder[0],
    );
  });

  it('asks nobody who has contacts or was asked before', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ ask: false }] });

    await expect(askForContactsOnce(42, '995555000000')).resolves.toBe(false);
    expect(mockReply).not.toHaveBeenCalled();
    const [sql, params] = mockQuery.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('"UserAlias"');
    expect(params).toEqual([42, CONTACTS_ASKED_EVENT, 'reverse_tie']);
  });

  // 24 Dec: every new member arrives with reverse ties, so counting them asked no one.
  it("does not count other people's phonebooks as the member's own contacts", async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ ask: false }] });
    await askForContactsOnce(42, '995555000000');
    const [sql, params] = mockQuery.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('source IS DISTINCT FROM $3');
    expect(params[2]).toBe('reverse_tie');
  });

  it('waits while neither Google nor the Shortcut is set up', async () => {
    delete process.env.GOOGLE_CONTACTS_CLIENT_ID;
    await expect(askForContactsOnce(42, '995555000000')).resolves.toBe(false);
    expect(mockQuery).not.toHaveBeenCalled();
    expect(mockReply).not.toHaveBeenCalled();
  });

  it('never throws: a failed send costs the member nothing else', async () => {
    mockQuery.mockRejectedValueOnce(new Error('db down'));
    await expect(askForContactsOnce(42, '995555000000')).resolves.toBe(false);
  });

  it('falls back to Georgian and puts the link in every language', () => {
    for (const language of ['ka', 'en', 'ru', 'es'] as const) {
      expect(contactsAskLine(language, URL_)).toContain(URL_);
    }
  });

  it('says it in Lika’s words, the link last', () => {
    const line = contactsAskLine('ka', URL_);
    expect(line).toContain('შენი კონტაქტები მჭირდება');
    expect(line).toContain('აქვე მკითხე და დაგეხმარები');
    expect(line.endsWith(URL_)).toBe(true);
  });

  it('is asked after the member’s own line is on its way', () => {
    const src = readFileSync(join(__dirname, '..', 'whatsappInbound.service.ts'), 'utf8');
    const handler = src.slice(src.indexOf('export async function handleInboundMessage('));
    expect(handler.indexOf('await routeInboundLine(userId, message);')).toBeLessThan(
      handler.indexOf('await askForContactsOnce(userId, message.from);'),
    );
  });
});
