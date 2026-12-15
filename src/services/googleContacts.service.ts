import { GoogleContactsClient } from '../config/contactsImport';
import type { ImportContact } from '../types';

/**
 * Misho, 15 Dec: members found exporting a contacts file too hard. „Bring them
 * from Google" reads the whole address book after one consent, with read-only
 * access that is used once and not kept: the access token lives only for the
 * length of this import.
 */
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const CONNECTIONS_URL = 'https://people.googleapis.com/v1/people/me/connections';
export const CONTACTS_SCOPE = 'https://www.googleapis.com/auth/contacts.readonly';
const PERSON_FIELDS = 'names,phoneNumbers,emailAddresses,organizations';
const PAGE_SIZE = 1000;
/** 20 pages of 1,000: far beyond any address book seen here, and a stop for a loop. */
const MAX_PAGES = 20;
const REQUEST_TIMEOUT_MS = 15_000;

export class GoogleContactsError extends Error {}

interface Named {
  readonly displayName?: string;
}
interface Valued {
  readonly value?: string;
}
interface Organization {
  readonly name?: string;
  readonly title?: string;
}
export interface GooglePerson {
  readonly names?: readonly Named[];
  readonly phoneNumbers?: readonly Valued[];
  readonly emailAddresses?: readonly Valued[];
  readonly organizations?: readonly Organization[];
}
interface ConnectionsPage {
  readonly connections?: readonly GooglePerson[];
  readonly nextPageToken?: string;
}

/** Where the member is sent to consent; `state` comes back to the callback unchanged. */
export function googleConsentUrl(
  client: GoogleContactsClient,
  redirectUri: string,
  state: string,
): string {
  const params = new URLSearchParams({
    client_id: client.clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: CONTACTS_SCOPE,
    access_type: 'online',
    include_granted_scopes: 'false',
    prompt: 'select_account',
    state,
  });
  return `${AUTH_URL}?${params.toString()}`;
}

function firstValue(items: readonly Valued[] | undefined): string | undefined {
  return items?.map((item) => (item.value ?? '').trim()).find((value) => value !== '');
}

/** Pure: one Google person as a contact to import, or null with no name or no number. */
export function contactOfPerson(person: GooglePerson): ImportContact | null {
  const name = (person.names?.[0]?.displayName ?? '').trim();
  const phones = (person.phoneNumbers ?? [])
    .map((phone) => (phone.value ?? '').trim())
    .filter((phone) => phone !== '');
  if (name === '' || phones.length === 0) return null;
  const contact: ImportContact = { name, phones };
  const email = firstValue(person.emailAddresses);
  const employer = (person.organizations?.[0]?.name ?? '').trim();
  const jobPosition = (person.organizations?.[0]?.title ?? '').trim();
  if (email !== undefined) contact.email = email;
  if (employer !== '') contact.employer = employer;
  if (jobPosition !== '') contact.jobPosition = jobPosition;
  return contact;
}

async function jsonOf(response: Response, what: string): Promise<unknown> {
  if (!response.ok) throw new GoogleContactsError(`${what} answered ${response.status}`);
  return response.json();
}

/** Trades the one-time code from the callback for a short-lived access token. */
export async function accessTokenFor(
  client: GoogleContactsClient,
  redirectUri: string,
  code: string,
): Promise<string> {
  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: client.clientId,
      client_secret: client.clientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
    }).toString(),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const body = (await jsonOf(response, 'the token exchange')) as { access_token?: unknown };
  if (typeof body.access_token !== 'string' || body.access_token === '') {
    throw new GoogleContactsError('the token exchange gave no access token');
  }
  return body.access_token;
}

async function connectionsPage(accessToken: string, pageToken: string): Promise<ConnectionsPage> {
  const params = new URLSearchParams({ personFields: PERSON_FIELDS, pageSize: String(PAGE_SIZE) });
  if (pageToken !== '') params.set('pageToken', pageToken);
  const response = await fetch(`${CONNECTIONS_URL}?${params.toString()}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  return (await jsonOf(response, 'the contacts list')) as ConnectionsPage;
}

/** Every contact in the member's Google address book that has a name and a number. */
export async function googleContactsOf(accessToken: string): Promise<ImportContact[]> {
  const contacts: ImportContact[] = [];
  let pageToken = '';
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = await connectionsPage(accessToken, pageToken);
    for (const person of result.connections ?? []) {
      const contact = contactOfPerson(person);
      if (contact !== null) contacts.push(contact);
    }
    pageToken = result.nextPageToken ?? '';
    if (pageToken === '') break;
  }
  return contacts;
}
