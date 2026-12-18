# One-tap contacts: Google and the iPhone Shortcut

Misho, 15 Dec: members found exporting a contacts file too hard. The upload
page (`/contacts-upload/<token>`) now offers two one-tap ways in beside the
file. Each appears only once its settings are on the server; until then the
page is the file field alone, as before.

Netai also asks for contacts once in WhatsApp, as soon as one of the two ways
is set up: a member with no contacts gets
one line, the first time they write there, saying why (to find the right
people) with a link that works for 24 hours (`whatsappContactsAsk.service.ts`).

## Google (Android, and iPhones whose contacts sync to Google)

Someone with the company's Google account does this once:

1. Google Cloud console → a project for Netai → **APIs & Services** → enable
   **People API**.
2. **OAuth consent screen**: External; app name Netai; support email; the
   privacy policy URL `https://netai.guru/privacy`; scope
   `.../auth/contacts.readonly`. While the app is in **Testing**, add up to
   100 test users by email; only they can use the button.
3. **Credentials** → Create **OAuth client ID** → Web application →
   Authorized redirect URI exactly
   `https://api.netai.guru/contacts-upload/google/callback`.
4. Put the client ID and secret on the server as
   `GOOGLE_CONTACTS_CLIENT_ID` and `GOOGLE_CONTACTS_CLIENT_SECRET`.
5. To open it to everyone: **Publish app** and submit for verification.
   `contacts.readonly` is a sensitive scope: Google asks for a short video of
   the consent and how the data is used. It takes days to a few weeks.

The access token is used once for the import and is not stored.

## iPhone Shortcut

A Shortcut cannot be made on a server; it is built once on an iPhone and
shared as an iCloud link. **None of this has been tried on a real iPhone
yet** — the steps below are the plan, to be walked through and corrected.

Before the first run, on the iPhone itself: **Settings → Apps → Shortcuts →
Advanced → Allow Sharing Large Amounts of Data** on. Lika, 18 Dec: without it
iOS blocked sending the whole address book at once; with it, it went through.

Build, in the Shortcuts app, a shortcut named **Netai contacts**:

1. Shortcut details → **Receive** Text input; if there is no input,
   **Stop and respond**. Turn **Show in Share Sheet** off.
2. **Find Contacts** — no filter, no limit (all contacts).
3. **Make Archive** of the Contacts — format **.zip**, name `contacts`.
4. **Get Contents of URL**: URL = *Shortcut Input*; Method **POST**; Request
   Body **File** = the Archive from step 3.
5. **Show Notification**: `კონტაქტები გაიგზავნა. დაბრუნდი WhatsApp-ში.`

Lika, 18 Dec, on a real iPhone: the first plan (Set Name of the contacts to
`contacts.vcf`, then Get Text) did not work. Set Name takes one item, so iOS
asked her to pick a single contact, and nothing reached the server. Make
Archive takes every contact and writes each as its own .vcf inside one zip;
the server reads every .vcf in it. The JSON `vcfContent` body still works for
the page's own file upload. Every refused upload is now logged with its reason
(`[contact-upload] refused`), because the Shortcut says "sent" whatever the
server answers.

Share → **Copy iCloud Link**, and put on the server:

- `CONTACTS_SHORTCUT_URL` = the `https://www.icloud.com/shortcuts/...` link
- `CONTACTS_SHORTCUT_NAME` = the shortcut's exact name, if not `Netai contacts`

The page's „Run it" button opens
`shortcuts://run-shortcut?name=<name>&input=text&text=<this link>`, so the
Shortcut always posts to the member's own one-time link.

What to check on the phone: that step 3 really yields vCard text; that the
request is accepted (the page's limit is 5,000,000 characters — contact photos
in the vCard can pass it on a big address book); and what iOS asks before it
lets the Shortcut read contacts and reach `api.netai.guru`.
