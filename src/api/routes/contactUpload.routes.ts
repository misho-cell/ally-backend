import crypto from 'crypto';
import express, { Request, Response, Router } from 'express';
import { contactsShortcut, googleContactsClient } from '../../config/contactsImport';
import { PUBLIC_BASE_URL } from '../../config/publicUrl';
import {
  EmptyVcfError,
  isUploadLinkOpen,
  UPLOAD_PATH,
  UploadLinkClosedError,
  startContactsThroughLink,
  startUploadThroughLink,
} from '../../services/contactUploadLinks.service';
import { NotAnArchiveError, vcfFromArchive } from '../../services/contactsArchive.service';
import { GUIDE_IMAGES } from './contactGuideImages';
import {
  accessTokenFor,
  googleConsentUrl,
  googleContactsOf,
} from '../../services/googleContacts.service';
import { rateLimit } from '../middleware/rateLimit.middleware';
import {
  GoogleFailure,
  renderClosedPage,
  renderGoogleDonePage,
  renderGoogleFailedPage,
  renderUploadPage,
  UploadWays,
} from './contactUploadPage';

/**
 * #5744 (A): the one-time contacts-upload link a connector tool hands out. The
 * token in the path is the only key; it is one use and short-lived. The body
 * arrives through the app-wide JSON parser (10 MB).
 */
const WINDOW_MS = 5 * 60_000;
const MAX_REQUESTS = 30;
const MAX_VCF_CHARS = 5_000_000;
const TOKEN_RE = /^[A-Za-z0-9_-]{20,64}$/u;

/**
 * The Shortcut's "Make Archive" body, sent as a raw file (Lika, 18 Dec). Any
 * body that is not JSON is read raw: which Content-Type an iPhone puts on a
 * zip is not something checked yet, and a guess here would refuse it silently.
 */
const ARCHIVE_LIMIT = '20mb';
const archiveBody = express.raw({
  type: (req) => req.headers['content-type']?.includes('json') !== true,
  limit: ARCHIVE_LIMIT,
});

const GOOGLE_SEGMENT = 'google';
const GOOGLE_CALLBACK = `/${GOOGLE_SEGMENT}/callback`;
export const GOOGLE_REDIRECT_URI = `${PUBLIC_BASE_URL}${UPLOAD_PATH}${GOOGLE_CALLBACK}`;

/**
 * The link's token rides in a cookie on this browser, and only its hash goes to
 * Google as `state`. A consent page reached any other way — say, a crafted
 * Google link sent to someone else — finds no cookie, so nobody's contacts can
 * be steered into another member's account. The token never reaches Google.
 */
const LINK_COOKIE = 'netai_contacts_link';
const LINK_COOKIE_MS = 30 * 60_000;

function stateOf(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function cookieToken(req: Request): string {
  const pair = (req.headers.cookie ?? '')
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${LINK_COOKIE}=`));
  // The token is base64url, so it is stored as it is and read back as it is.
  return pair === undefined ? '' : pair.slice(LINK_COOKIE.length + 1);
}

const contactUploadRouter = Router();
contactUploadRouter.use(rateLimit({ windowMs: WINDOW_MS, max: MAX_REQUESTS }));

/** Misho, 15 Dec: the one-tap ways in that are set up, for this link. */
function waysFor(token: string): UploadWays {
  const linkPath = `${UPLOAD_PATH}/${token}`;
  const shortcut = contactsShortcut();
  // Lika, 18 Dec: iOS reads "+" literally, so a space must be %20, never form-encoded.
  const runUrl =
    shortcut === null
      ? ''
      : `shortcuts://run-shortcut?name=${encodeURIComponent(shortcut.name)}` +
        `&input=text&text=${encodeURIComponent(`${PUBLIC_BASE_URL}${linkPath}`)}`;
  return {
    googlePath: googleContactsClient() === null ? null : `${linkPath}/${GOOGLE_SEGMENT}`,
    shortcut: shortcut === null ? null : { installUrl: shortcut.installUrl, runUrl },
  };
}

async function linkIsOpen(token: string): Promise<boolean> {
  return TOKEN_RE.test(token) && (await isUploadLinkOpen(token));
}

/** Lika's screenshots for the iPhone steps (18 Dec); public, the same for everyone. */
const GUIDE_CACHE = 'public, max-age=86400';
contactUploadRouter.get('/guide/:name.jpg', (req: Request, res: Response): void => {
  const name = String(req.params.name);
  const image = Object.hasOwn(GUIDE_IMAGES, name) ? GUIDE_IMAGES[name] : undefined;
  if (image === undefined) {
    res.status(404).json({ success: false, error: 'Not found' });
    return;
  }
  res.set('Cache-Control', GUIDE_CACHE).type('image/jpeg').send(Buffer.from(image, 'base64'));
});

/** Google answers here with the one-time code; `state` must match this browser's link. */
contactUploadRouter.get(GOOGLE_CALLBACK, async (req: Request, res: Response): Promise<void> => {
  res.setHeader('Cache-Control', 'no-store');
  const token = cookieToken(req);
  const state = typeof req.query.state === 'string' ? req.query.state : '';
  const code = typeof req.query.code === 'string' ? req.query.code : '';
  const client = googleContactsClient();
  if (client === null || !TOKEN_RE.test(token) || state !== stateOf(token)) {
    res.status(400).send(renderClosedPage());
    return;
  }
  const back = `${UPLOAD_PATH}/${token}`;
  if (code === '') {
    // The member said no on Google's page, or Google gave an error.
    res.status(400).send(renderGoogleFailedPage(back, GoogleFailure.Failed));
    return;
  }
  try {
    const accessToken = await accessTokenFor(client, GOOGLE_REDIRECT_URI, code);
    const started = await startContactsThroughLink(token, await googleContactsOf(accessToken));
    res.status(200).send(renderGoogleDonePage(started.inFile));
  } catch (err) {
    if (err instanceof UploadLinkClosedError) {
      res.status(410).send(renderClosedPage());
      return;
    }
    if (err instanceof EmptyVcfError) {
      res.status(422).send(renderGoogleFailedPage(back, GoogleFailure.Empty));
      return;
    }
    // eslint-disable-next-line no-console
    console.error('[contact-upload] Google import failed:', (err as Error).message);
    res.status(502).send(renderGoogleFailedPage(back, GoogleFailure.Failed));
  }
});

/** Sends the member to Google's consent for this link. */
contactUploadRouter.get(
  `/:token/${GOOGLE_SEGMENT}`,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const token = String(req.params.token);
      const client = googleContactsClient();
      res.setHeader('Cache-Control', 'no-store');
      if (client === null || !(await linkIsOpen(token))) {
        res.status(410).send(renderClosedPage());
        return;
      }
      res.cookie(LINK_COOKIE, token, {
        httpOnly: true,
        secure: true,
        sameSite: 'lax',
        path: UPLOAD_PATH,
        maxAge: LINK_COOKIE_MS,
      });
      res.redirect(302, googleConsentUrl(client, GOOGLE_REDIRECT_URI, stateOf(token)));
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('[contact-upload] Google start failed:', (err as Error).message);
      res.status(500).send(renderClosedPage());
    }
  },
);

contactUploadRouter.get('/:token', async (req: Request, res: Response): Promise<void> => {
  try {
    const token = String(req.params.token);
    res.setHeader('Cache-Control', 'no-store');
    if (!(await linkIsOpen(token))) {
      res.status(410).send(renderClosedPage());
      return;
    }
    res.status(200).send(renderUploadPage(`${UPLOAD_PATH}/${token}`, waysFor(token)));
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('[contact-upload] page failed:', (err as Error).message);
    res.status(500).send(renderClosedPage());
  }
});

/** The vCard text of the request: JSON `vcfContent`, or a zip of .vcf files (the Shortcut). */
async function vcfOf(req: Request): Promise<unknown> {
  if (Buffer.isBuffer(req.body)) return vcfFromArchive(req.body, MAX_VCF_CHARS);
  return (req.body as { vcfContent?: unknown } | undefined)?.vcfContent;
}

/**
 * Lika, 18 Dec: a Shortcut shows "sent" whatever the server answers, and a
 * refusal left no trace. Each one is now logged: why, and how big. Never the content.
 */
function refuse(res: Response, status: number, error: string, why: string): void {
  // eslint-disable-next-line no-console
  console.warn(`[contact-upload] refused ${status}: ${why}`);
  res.status(status).json({ success: false, error });
}

const UNREADABLE = 'ფაილი ვერ წავიკითხე · The file could not be read';
const CLOSED = 'ბმული აღარ მოქმედებს · This link no longer works';
const NO_CONTACTS = 'ფაილში კონტაქტი ვერ ვიპოვე · No contacts in the file';
const FAILED = 'ვერ აიტვირთა, სცადე თავიდან · Upload failed, try again';

/** The request's vCard text, or null once it has been refused. */
async function acceptedVcf(req: Request, res: Response): Promise<string | null> {
  let vcf: unknown;
  try {
    vcf = await vcfOf(req);
  } catch (err) {
    const kind = err instanceof NotAnArchiveError ? 'archive unreadable' : 'archive failed';
    refuse(res, 400, UNREADABLE, `${kind} (${(err as Error).message})`);
    return null;
  }
  if (!TOKEN_RE.test(String(req.params.token))) {
    refuse(res, 400, UNREADABLE, 'bad link token');
  } else if (typeof vcf !== 'string' || vcf.trim() === '') {
    refuse(res, 400, UNREADABLE, `no vCard text (${typeof vcf})`);
  } else if (vcf.length > MAX_VCF_CHARS) {
    refuse(res, 400, UNREADABLE, `${vcf.length} chars`);
  } else {
    return vcf;
  }
  return null;
}

/** Takes the contacts in through the link and answers at once (the tester's 67194). */
async function startUpload(token: string, vcf: string, res: Response): Promise<void> {
  try {
    const started = await startUploadThroughLink(token, vcf);
    res.status(202).json({ success: true, data: { inFile: started.inFile, loading: true } });
  } catch (err) {
    if (err instanceof UploadLinkClosedError) {
      refuse(res, 410, CLOSED, 'link used or expired');
    } else if (err instanceof EmptyVcfError) {
      const why = `no contact in ${vcf.length} chars, vCard=${vcf.includes('BEGIN:VCARD')}`;
      refuse(res, 400, NO_CONTACTS, why);
    } else {
      // eslint-disable-next-line no-console
      console.error('[contact-upload] import failed:', (err as Error).message);
      res.status(500).json({ success: false, error: FAILED });
    }
  }
}

contactUploadRouter.post(
  '/:token',
  archiveBody,
  async (req: Request, res: Response): Promise<void> => {
    const vcf = await acceptedVcf(req, res);
    if (vcf !== null) await startUpload(String(req.params.token), vcf, res);
  },
);

export default contactUploadRouter;
