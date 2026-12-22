jest.mock('../../middleware/rateLimit.middleware', () => ({
  __esModule: true,
  rateLimit:
    () =>
    (_req: unknown, _res: unknown, next: () => void): void =>
      next(),
}));
jest.mock('../../../services/whatsappPublicNumber.service', () => ({
  __esModule: true,
  whatsappPublicNumber: jest.fn(),
}));

import express from 'express';
import type { AddressInfo } from 'net';
import type { Server } from 'http';
import whatsappNumberRouter from '../whatsappNumber.routes';
import { whatsappPublicNumber } from '../../../services/whatsappPublicNumber.service';

const mockNumber = whatsappPublicNumber as jest.MockedFunction<typeof whatsappPublicNumber>;

let server: Server;
let base: string;

beforeAll((done) => {
  const app = express();
  app.use('/whatsapp/number', whatsappNumberRouter);
  server = app.listen(0, () => {
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/whatsapp/number`;
    done();
  });
});

afterAll((done) => {
  server.close(done);
});

beforeEach(() => {
  mockNumber.mockReset();
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('GET /whatsapp/number', () => {
  it('gives the business number, signed out', async () => {
    mockNumber.mockResolvedValue('995322000000');
    const res = await fetch(base);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, data: { number: '995322000000' } });
  });

  it('says null when the channel has no number', async () => {
    mockNumber.mockResolvedValue(null);
    const res = await fetch(base);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, data: { number: null } });
  });

  it('answers 500 without the provider error when Meta cannot be read', async () => {
    mockNumber.mockRejectedValue(new Error('WhatsApp 401: bad token'));
    const res = await fetch(base);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      success: false,
      error: 'Could not read the WhatsApp number',
    });
  });
});
