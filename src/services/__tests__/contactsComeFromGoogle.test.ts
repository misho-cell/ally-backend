import {
  accessTokenFor,
  contactOfPerson,
  CONTACTS_SCOPE,
  googleConsentUrl,
  googleContactsOf,
  GoogleContactsError,
} from '../googleContacts.service';

const CLIENT = { clientId: 'client-id', clientSecret: 'client-secret' };
const REDIRECT = 'https://api.example/contacts-upload/google/callback';

const reply = (status: number, body: unknown): Response =>
  ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;

const realFetch = global.fetch;
const mockFetch = jest.fn();
beforeEach(() => {
  mockFetch.mockReset();
  global.fetch = mockFetch as unknown as typeof fetch;
});
afterAll(() => {
  global.fetch = realFetch;
});

/** Misho, 15 Dec: the whole address book after one Google consent, no file to export. */
describe('contacts brought from Google', () => {
  it('asks Google for read-only contacts and carries the state back', () => {
    const url = new URL(googleConsentUrl(CLIENT, REDIRECT, 'state-hash'));

    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(url.searchParams.get('scope')).toBe(CONTACTS_SCOPE);
    expect(url.searchParams.get('redirect_uri')).toBe(REDIRECT);
    expect(url.searchParams.get('state')).toBe('state-hash');
    expect(url.searchParams.get('access_type')).toBe('online');
  });

  it('takes a person with a name and numbers, with email and work when given', () => {
    expect(
      contactOfPerson({
        names: [{ displayName: ' Nino Beridze ' }],
        phoneNumbers: [{ value: '+995 555 11 22 33' }, { value: ' ' }, { value: '599112233' }],
        emailAddresses: [{ value: '' }, { value: 'nino@example.ge' }],
        organizations: [{ name: 'TBC', title: 'Designer' }],
      }),
    ).toEqual({
      name: 'Nino Beridze',
      phones: ['+995 555 11 22 33', '599112233'],
      email: 'nino@example.ge',
      employer: 'TBC',
      jobPosition: 'Designer',
    });
  });

  it('leaves out a person with no name or no number', () => {
    expect(contactOfPerson({ phoneNumbers: [{ value: '555' }] })).toBeNull();
    expect(contactOfPerson({ names: [{ displayName: 'Giorgi' }] })).toBeNull();
  });

  it('reads every page of the address book', async () => {
    mockFetch
      .mockResolvedValueOnce(
        reply(200, {
          connections: [{ names: [{ displayName: 'A' }], phoneNumbers: [{ value: '1' }] }],
          nextPageToken: 'next',
        }),
      )
      .mockResolvedValueOnce(
        reply(200, {
          connections: [
            { names: [{ displayName: 'B' }], phoneNumbers: [{ value: '2' }] },
            { names: [{ displayName: 'No number' }] },
          ],
        }),
      );

    const contacts = await googleContactsOf('access');

    expect(contacts.map((c) => c.name)).toEqual(['A', 'B']);
    expect(String(mockFetch.mock.calls[1][0])).toContain('pageToken=next');
    expect(mockFetch.mock.calls[0][1].headers).toEqual({ Authorization: 'Bearer access' });
  });

  it('trades the code for an access token', async () => {
    mockFetch.mockResolvedValueOnce(reply(200, { access_token: 'access' }));

    await expect(accessTokenFor(CLIENT, REDIRECT, 'code')).resolves.toBe('access');
    const body = new URLSearchParams(String(mockFetch.mock.calls[0][1].body));
    expect(body.get('grant_type')).toBe('authorization_code');
    expect(body.get('code')).toBe('code');
  });

  it('fails plainly when Google refuses', async () => {
    mockFetch.mockResolvedValueOnce(reply(400, { error: 'invalid_grant' }));
    await expect(accessTokenFor(CLIENT, REDIRECT, 'code')).rejects.toBeInstanceOf(
      GoogleContactsError,
    );
    mockFetch.mockResolvedValueOnce(reply(403, {}));
    await expect(googleContactsOf('access')).rejects.toBeInstanceOf(GoogleContactsError);
  });
});
