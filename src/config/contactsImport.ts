/**
 * Misho, 15 Dec: the two one-tap ways in to a member's whole address book,
 * offered on the contacts-upload page. Each one shows only once it is set up;
 * until then the page keeps the file field alone.
 *
 * - Google: an OAuth web client in Google Cloud with the People API on and
 *   `${PUBLIC_BASE_URL}/contacts-upload/google/callback` as its redirect URI.
 * - iPhone: a Shortcut built once on an iPhone (docs/CONTACTS_SHORTCUT.md) and
 *   shared from it as an iCloud link. Its name here must match its name there.
 */
export interface GoogleContactsClient {
  readonly clientId: string;
  readonly clientSecret: string;
}

export interface ContactsShortcut {
  readonly installUrl: string;
  readonly name: string;
}

const DEFAULT_SHORTCUT_NAME = 'Netai contacts';

function setting(name: string): string {
  return (process.env[name] ?? '').trim();
}

/** The Google client, or null while either half is missing. */
export function googleContactsClient(): GoogleContactsClient | null {
  const clientId = setting('GOOGLE_CONTACTS_CLIENT_ID');
  const clientSecret = setting('GOOGLE_CONTACTS_CLIENT_SECRET');
  return clientId === '' || clientSecret === '' ? null : { clientId, clientSecret };
}

/** The iPhone Shortcut, or null until its iCloud link is set. */
export function contactsShortcut(): ContactsShortcut | null {
  const installUrl = setting('CONTACTS_SHORTCUT_URL');
  if (!installUrl.startsWith('https://www.icloud.com/shortcuts/')) return null;
  return { installUrl, name: setting('CONTACTS_SHORTCUT_NAME') || DEFAULT_SHORTCUT_NAME };
}
