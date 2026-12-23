const mockOpen = jest.fn();
const mockStart = jest.fn();
const mockAccess = jest.fn();
const mockContacts = jest.fn();
jest.mock('../../../services/contactUploadLinks.service', () => {
  class UploadLinkClosedError extends Error {}
  class EmptyVcfError extends Error {}
  return {
    UPLOAD_PATH: '/contacts-upload',
    UploadLinkClosedError,
    EmptyVcfError,
    isUploadLinkOpen: (...a: unknown[]) => mockOpen(...a),
    startUploadThroughLink: jest.fn(),
    startContactsThroughLink: (...a: unknown[]) => mockStart(...a),
  };
});
jest.mock('../../../services/googleContacts.service', () => ({
  ...jest.requireActual('../../../services/googleContacts.service'),
  accessTokenFor: (...a: unknown[]) => mockAccess(...a),
  googleContactsOf: (...a: unknown[]) => mockContacts(...a),
}));
jest.mock('../../middleware/rateLimit.middleware', () => ({
  rateLimit: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));

import crypto from 'crypto';
import express from 'express';
import { Server } from 'http';
import { AddressInfo } from 'net';
import contactUploadRouter from '../contactUpload.routes';
import { EmptyVcfError, UploadLinkClosedError } from '../../../services/contactUploadLinks.service';

let server: Server;
let base: string;
const TOKEN = 'b'.repeat(32);
const STATE = crypto.createHash('sha256').update(TOKEN).digest('hex');
const COOKIE = `netai_contacts_link=${TOKEN}`;
const SHORTCUT = 'https://www.icloud.com/shortcuts/abc123';

beforeAll((done) => {
  process.env.GOOGLE_CONTACTS_CLIENT_ID = 'client-id';
  process.env.GOOGLE_CONTACTS_CLIENT_SECRET = 'client-secret';
  process.env.CONTACTS_SHORTCUT_URL = SHORTCUT;
  const app = express();
  app.use('/contacts-upload', contactUploadRouter);
  server = app.listen(0, () => {
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/contacts-upload`;
    done();
  });
});
afterAll((done) => {
  delete process.env.GOOGLE_CONTACTS_CLIENT_ID;
  delete process.env.GOOGLE_CONTACTS_CLIENT_SECRET;
  delete process.env.CONTACTS_SHORTCUT_URL;
  server.close(() => done());
});
beforeEach(() => jest.clearAllMocks());

const callback = (query: string, cookie: string | null = COOKIE): Promise<Response> =>
  fetch(`${base}/google/callback?${query}`, {
    headers: cookie === null ? {} : { cookie },
    redirect: 'manual',
  });

/** Misho, 15 Dec: the whole address book in one tap, from Google or the iPhone Shortcut. */
describe('the one-tap ways in', () => {
  it('offers Google and the iPhone Shortcut once they are set up', async () => {
    mockOpen.mockResolvedValue(true);
    const html = await (await fetch(`${base}/${TOKEN}`)).text();

    expect(html).toContain(`/contacts-upload/${TOKEN}/google`);
    expect(html).toContain(SHORTCUT);
    // Lika, 18 Dec: iOS could not find "Netai+contacts"; the space must reach it as %20.
    expect(html).toContain(
      'shortcuts://run-shortcut?name=Netai%20contacts&amp;input=text&amp;text=',
    );
    expect(html).not.toContain('name=Netai+contacts');
    expect(html).toContain('type="file"');
    // Lika, 18 Dec: iOS blocks the whole address book until this is on.
    expect(html).toContain('Allow Sharing Large Amounts of Data');
  });

  it('walks the iPhone steps with the screenshots, each one served', async () => {
    mockOpen.mockResolvedValue(true);
    const html = await (await fetch(`${base}/${TOKEN}`)).text();
    const shots = [...html.matchAll(/src="guide\/([a-z-]+)\.jpg"/gu)].map((m) => m[1]);

    expect(shots).toEqual(['search-apps', 'advanced', 'large-data', 'always-allow', 'warning']);
    expect(html).toContain('3. გაუშვი');
    for (const shot of shots) {
      const res = await fetch(`${base}/guide/${shot}.jpg`);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('image/jpeg');
      expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(1000);
    }
  });

  // Lika's guide, 21 Dec: people stopped after adding the Shortcut or after the switch,
  // and read the count in the permission prompt as the upload being done.
  it('says that neither adding nor the switch sends anything, and what "done" looks like', async () => {
    mockOpen.mockResolvedValue(true);
    const html = await (await fetch(`${base}/${TOKEN}`)).text();
    const setting = html.indexOf('Allow Sharing Large Amounts of Data');
    const run = html.indexOf('3. გაუშვი');

    expect(html).toContain('კონტაქტები ჯერ არ გაგზავნილა');
    expect(html.indexOf('ამ ჩამრთველით კონტაქტები ჯერ არ იგზავნება')).toBeGreaterThan(setting);
    expect(html.indexOf('ამ ჩამრთველით კონტაქტები ჯერ არ იგზავნება')).toBeLessThan(run);
    expect(html).toContain('„Allow Once" მხოლოდ ამჯერად');
    expect(html).toContain(
      'ატვირთვა მაშინ დასრულდება, როცა ზემოთ გამოჩნდება „კონტაქტები გაიგზავნა"',
    );
  });

  // Lika, 23 Dec: right after adding, a notice says to come back and run it.
  it('holds the added-Shortcut notice hidden until the member returns from step 1', async () => {
    mockOpen.mockResolvedValue(true);
    const html = await (await fetch(`${base}/${TOKEN}`)).text();

    expect(html).toMatch(/id="added-notice"[^>]*hidden/u);
    expect(html).toContain('Shortcut დაემატა. დაბრუნდი იმავე ბმულზე და დააჭირე Run-ს (გაუშვი).');
    expect(html).toContain('id="add-shortcut"');
    expect(html).toContain("addEventListener('visibilitychange', showIfBack)");
  });

  it('answers 404 for a screenshot that is not there', async () => {
    expect((await fetch(`${base}/guide/nope.jpg`)).status).toBe(404);
    expect((await fetch(`${base}/guide/constructor.jpg`)).status).toBe(404);
  });

  it('sends the member to Google with the link kept in a cookie, not in the URL', async () => {
    mockOpen.mockResolvedValue(true);
    const res = await fetch(`${base}/${TOKEN}/google`, { redirect: 'manual' });
    const target = new URL(res.headers.get('location') ?? '');

    expect(res.status).toBe(302);
    expect(target.searchParams.get('state')).toBe(STATE);
    expect(res.headers.get('location')).not.toContain(TOKEN);
    expect(res.headers.get('set-cookie')).toContain(COOKIE);
    expect(res.headers.get('set-cookie')).toContain('HttpOnly');
  });

  it('does not start Google for a spent link', async () => {
    mockOpen.mockResolvedValue(false);
    const res = await fetch(`${base}/${TOKEN}/google`, { redirect: 'manual' });
    expect(res.status).toBe(410);
  });

  it('brings the contacts in and says how many', async () => {
    mockAccess.mockResolvedValue('access');
    mockContacts.mockResolvedValue([{ name: 'A', phones: ['1'] }]);
    mockStart.mockResolvedValue({ inFile: 1 });

    const res = await callback(`code=c&state=${STATE}`);

    expect(res.status).toBe(200);
    expect(await res.text()).toContain('მივიღე 1 კონტაქტი');
    expect(mockStart).toHaveBeenCalledWith(TOKEN, [{ name: 'A', phones: ['1'] }]);
  });

  it('refuses a return that did not start in this browser', async () => {
    expect((await callback(`code=c&state=${STATE}`, null)).status).toBe(400);
    expect((await callback('code=c&state=other')).status).toBe(400);
    expect(mockAccess).not.toHaveBeenCalled();
  });

  it('offers another way when the member said no on Google', async () => {
    const res = await callback(`error=access_denied&state=${STATE}`);
    expect(res.status).toBe(400);
    expect(await res.text()).toContain(`/contacts-upload/${TOKEN}`);
  });

  it('says so when Google holds no contact with a number', async () => {
    mockAccess.mockResolvedValue('access');
    mockContacts.mockResolvedValue([]);
    mockStart.mockRejectedValue(new EmptyVcfError('none'));
    const res = await callback(`code=c&state=${STATE}`);
    expect(res.status).toBe(422);
  });

  it('shows the closed page for a link spent meanwhile', async () => {
    mockAccess.mockResolvedValue('access');
    mockContacts.mockResolvedValue([{ name: 'A', phones: ['1'] }]);
    mockStart.mockRejectedValue(new UploadLinkClosedError('spent'));
    expect((await callback(`code=c&state=${STATE}`)).status).toBe(410);
  });

  it('answers a Google failure with a page, not a crash', async () => {
    mockAccess.mockRejectedValue(new Error('timeout'));
    expect((await callback(`code=c&state=${STATE}`)).status).toBe(502);
  });
});
