import {
  resetWhatsappPublicNumberCache,
  toWaDigits,
  whatsappPublicNumber,
} from '../whatsappPublicNumber.service';

const HOUR_MS = 60 * 60 * 1000;
const realFetch = global.fetch;
const mockFetch = jest.fn();

function metaAnswers(status: number, body: object): void {
  mockFetch.mockResolvedValueOnce({ ok: status < 400, status, json: async () => body });
}

beforeEach(() => {
  resetWhatsappPublicNumberCache();
  mockFetch.mockReset();
  global.fetch = mockFetch as unknown as typeof fetch;
  process.env.WHATSAPP_PHONE_ID = 'phone-id';
  process.env.WHATSAPP_TOKEN = 'token';
});

afterAll(() => {
  global.fetch = realFetch;
});

describe('toWaDigits', () => {
  it('keeps only the digits of a whole international number', () => {
    expect(toWaDigits('+995 32 200 00 00')).toBe('995322000000');
  });

  it('refuses text that is not a whole number', () => {
    expect(toWaDigits('')).toBeNull();
    expect(toWaDigits('12345')).toBeNull();
    expect(toWaDigits('0995322000000')).toBeNull();
  });
});

describe('whatsappPublicNumber', () => {
  it("reads the business number from Meta's record of the sending phone", async () => {
    metaAnswers(200, { display_phone_number: '+995 32 200 00 00' });
    await expect(whatsappPublicNumber(0)).resolves.toBe('995322000000');
    expect(String(mockFetch.mock.calls[0][0])).toContain('/phone-id?fields=display_phone_number');
  });

  it('asks Meta once an hour, not once a visit', async () => {
    metaAnswers(200, { display_phone_number: '+995 32 200 00 00' });
    await whatsappPublicNumber(0);
    await whatsappPublicNumber(HOUR_MS - 1);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    metaAnswers(200, { display_phone_number: '+995 32 200 00 01' });
    await expect(whatsappPublicNumber(HOUR_MS)).resolves.toBe('995322000001');
  });

  it('answers null, without asking Meta, when the channel is not configured', async () => {
    delete process.env.WHATSAPP_PHONE_ID;
    await expect(whatsappPublicNumber(0)).resolves.toBeNull();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('keeps the last good answer when Meta fails later', async () => {
    metaAnswers(200, { display_phone_number: '+995 32 200 00 00' });
    await whatsappPublicNumber(0);
    metaAnswers(500, { error: { message: 'down' } });
    await expect(whatsappPublicNumber(HOUR_MS)).resolves.toBe('995322000000');
  });

  it('fails when Meta fails and nothing was read before', async () => {
    metaAnswers(401, { error: { message: 'bad token' } });
    await expect(whatsappPublicNumber(0)).rejects.toThrow('WhatsApp 401: bad token');
  });
});
