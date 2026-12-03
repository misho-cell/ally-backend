jest.mock('../../middleware/auth.middleware', () => ({
  __esModule: true,
  authenticateJwt: (req: { user?: unknown }, _res: unknown, next: () => void): void => {
    req.user = { userId: '171' };
    next();
  },
  requireUserRole: (_req: unknown, _res: unknown, next: () => void): void => next(),
}));
jest.mock('../../middleware/rateLimit.middleware', () => ({
  __esModule: true,
  rateLimit:
    () =>
    (_req: unknown, _res: unknown, next: () => void): void =>
      next(),
}));
jest.mock('../../middleware/subscription.middleware', () => ({
  __esModule: true,
  requireSubscription: (_req: unknown, _res: unknown, next: () => void): void => next(),
}));
jest.mock('../../../db/neo4j/client', () => ({ __esModule: true, getSession: jest.fn() }));
jest.mock('../../../db/postgres/client', () => ({
  __esModule: true,
  default: {},
  query: jest.fn(),
}));
jest.mock('../../../services/contacts.service', () => ({
  __esModule: true,
  importContacts: jest.fn(),
  parseVcf: jest.fn(),
}));
jest.mock('../../../services/contactBook.service', () => ({
  __esModule: true,
  DEFAULT_PAGE_SIZE: 50,
  MAX_PAGE_SIZE: 100,
  contactPage: jest.fn(),
}));
jest.mock('../../../services/contactPage.service', () => ({
  __esModule: true,
  contactPageFor: jest.fn(),
}));
jest.mock('../../../services/contactImportState.service', () => ({
  __esModule: true,
  contactImportState: jest.fn(),
  setContactImportReminder: jest.fn(),
}));

import express from 'express';
import type { AddressInfo } from 'net';
import type { Server } from 'http';
import contactsRouter from '../contacts.routes';
import { importContacts, parseVcf } from '../../../services/contacts.service';

const mockParse = parseVcf as jest.MockedFunction<typeof parseVcf>;
const mockImport = importContacts as jest.MockedFunction<typeof importContacts>;

let server: Server;
let base: string;
let warn: jest.SpyInstance;

beforeAll((done) => {
  const app = express();
  app.use(express.json());
  app.use('/contacts', contactsRouter);
  server = app.listen(0, () => {
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/contacts`;
    done();
  });
});
afterAll((done) => {
  server.close(() => done());
});
beforeEach(() => {
  jest.clearAllMocks();
  warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => warn.mockRestore());

const post = (path: string, body: unknown): Promise<Response> =>
  fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

const refusals = (): string[] =>
  warn.mock.calls.map((c: unknown[]) => String(c[0])).filter((l) => l.includes('[import-refused]'));

/** Lika, 3 Dec: a phonebook sync was refused and neither side said why. */
describe('a refused contact import is named in the log', () => {
  it('names an empty vCard file, with its size and never its content', async () => {
    mockParse.mockReturnValue([]);
    const res = await post('/import-vcf', { vcfContent: 'BEGIN:VCARD\nFN:Secret Name\nEND:VCARD' });
    expect(res.status).toBe(400);
    const [line] = refusals();
    expect(line).toContain('user 171 POST /contacts/import-vcf: no contacts in the file');
    expect(line).toMatch(/\(\d+ bytes\)/);
    expect(line).not.toContain('Secret Name');
  });

  it('names a phonebook the validation refuses', async () => {
    const res = await post('/import', { contacts: [] });
    expect(res.status).toBe(400);
    expect(refusals()[0]).toContain('POST /contacts/import: contacts must be an array');
    expect(mockImport).not.toHaveBeenCalled();
  });

  it('names an import that failed', async () => {
    mockParse.mockReturnValue([{ name: 'A', phones: ['+995599000000'] }]);
    mockImport.mockRejectedValue(new Error('import broke'));
    const res = await post('/import-vcf', { vcfContent: 'BEGIN:VCARD' });
    expect(res.status).toBe(400);
    expect(refusals()[0]).toContain('/contacts/import-vcf: import broke');
  });

  it('writes nothing when the import goes through', async () => {
    mockParse.mockReturnValue([{ name: 'A', phones: ['+995599000000'] }]);
    mockImport.mockResolvedValue({ imported: 1, skipped: 0 });
    const res = await post('/import-vcf', { vcfContent: 'BEGIN:VCARD' });
    expect(res.status).toBe(200);
    expect(refusals()).toEqual([]);
  });
});
