import { NETAI_LOOP_POSTER_URL, NETAI_LOOP_VIDEO_URL } from '../../services/mcp/netaiFigure';

/**
 * #5744 (A): the page a member opens from the link Claude or ChatGPT gave. One
 * file field and one button; the file is read in the browser and sent here, so
 * no number passes through the AI. Georgian first, English under it.
 */
const PAGE_STYLE = `
  body { font-family: system-ui, -apple-system, sans-serif; background: #FAF9F5; margin: 0;
         display: flex; flex-direction: column; align-items: center; min-height: 100vh; color: #22302A; }
  .top { display: flex; align-items: center; gap: 10px; margin: 36px 0 24px; }
  .top span { font-size: 26px; font-weight: 700; }
  .figure { width: 64px; height: 64px; border-radius: 50%; object-fit: cover; }
  .card { background: #fff; border: 1px solid #E8E5DA; border-radius: 24px; padding: 28px;
          max-width: 400px; width: calc(92% - 56px); }
  h1 { font-size: 19px; margin: 0 0 8px; }
  p { color: #6E7268; font-size: 14px; line-height: 1.5; margin: 0 0 18px; }
  input[type=file] { width: 100%; margin-bottom: 16px; font-size: 15px; }
  button { width: 100%; padding: 14px; font-size: 16px; font-weight: 600; border: 0;
           border-radius: 14px; background: #5C8B68; color: #fff; }
  button:disabled { opacity: 0.6; }
  a.button { display: block; box-sizing: border-box; text-align: center; text-decoration: none;
             padding: 14px; margin-bottom: 10px; font-size: 16px; font-weight: 600;
             border-radius: 14px; background: #5C8B68; color: #fff; }
  .way { margin-bottom: 18px; }
  .hint { font-size: 13px; margin: 0 0 10px; }
  .step { color: #22302A; font-size: 15px; font-weight: 600; margin: 8px 0 6px; }
  .shot { display: block; width: 100%; max-width: 260px; margin: 0 auto 14px; border-radius: 14px;
          border: 1px solid #E8E5DA; }
  details summary { color: #6E7268; font-size: 14px; margin-bottom: 12px; cursor: pointer; }
  .status { margin-top: 16px; font-size: 15px; }
  .notice { position: fixed; inset: 0; background: rgba(34, 48, 42, 0.45); display: flex;
            align-items: flex-start; justify-content: center; padding-top: 48px; }
  .notice[hidden] { display: none; }
  .notice div { background: #fff; border-radius: 20px; padding: 22px; max-width: 360px;
                width: calc(88% - 44px); box-shadow: 0 8px 28px rgba(0, 0, 0, 0.18); }
  .notice p { color: #22302A; font-size: 16px; }
`;

function page(body: string, script = ''): string {
  return `<!doctype html>
<html lang="ka">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Netai — კონტაქტები</title>
<style>${PAGE_STYLE}</style>
</head>
<body>
<div class="top"><video class="figure" src="${NETAI_LOOP_VIDEO_URL}" poster="${NETAI_LOOP_POSTER_URL}"
  autoplay muted loop playsinline aria-hidden="true"></video><span>Netai</span></div>
<div class="card">${body}</div>
${script}
</body>
</html>`;
}

/** The one-tap ways in this page offers besides the file; each null until set up. */
export interface UploadWays {
  /** Starts Google's consent for this link. */
  readonly googlePath: string | null;
  /** The iPhone Shortcut: added once from iCloud, then run with this link as its input. */
  readonly shortcut: { readonly installUrl: string; readonly runUrl: string } | null;
}

const NO_WAYS: UploadWays = { googlePath: null, shortcut: null };

/** Lika, 18 Dec: one of her screenshots, served beside the page (contactGuideImages.ts). */
function guideImage(name: string, alt: string): string {
  return `<img class="shot" src="guide/${name}.jpg" alt="${alt}" loading="lazy">`;
}

/** Lika's guide, 18 Dec: where people got lost on a real iPhone, step by step. */
const STEP_ADDED = `<p class="hint">Shortcut დაემატა, მაგრამ კონტაქტები ჯერ არ გაგზავნილა. დაბრუნდი ამავე გვერდზე. ახალი ბმული არ გჭირდება.<br>
The Shortcut is added, but no contacts have been sent yet. Come back to this same page. You do not need a new link.</p>`;

const STEP_SETTING = `<p class="step">2. ჩართე ერთი პარამეტრი iPhone-ზე · Turn on one setting</p>
<p class="hint">გახსენი Settings → Apps → ქვემოთ, Search Apps-ში ჩაწერე Shortcuts → Advanced → ჩართე მხოლოდ „Allow Sharing Large Amounts of Data". სხვა ჩამრთველებს ნუ შეეხები.<br>
Open Settings → Apps → type Shortcuts in Search Apps at the bottom → Advanced → turn on only Allow Sharing Large Amounts of Data. Leave the other switches alone.</p>
${guideImage('search-apps', 'Search Apps')}${guideImage('advanced', 'Advanced')}${guideImage('large-data', 'Allow Sharing Large Amounts of Data')}
<p class="hint">ამ ჩამრთველით კონტაქტები ჯერ არ იგზავნება. ახლა დაბრუნდი ამავე გვერდზე და დააჭირე „3. გაუშვი".<br>
This switch alone sends nothing. Now come back to this same page and tap 3. Run it.</p>`;

const STEP_RUN_HINT = `<p class="hint">iPhone იკითხავს, გაუგზავნოს თუ არა კონტაქტები api.netai.guru-ს. „Always Allow" ნებართვას შემდეგი გაშვებისთვისაც დაიმახსოვრებს, „Allow Once" მხოლოდ ამჯერად მისცემს. რიცხვი, რომელსაც აქ ხედავ, გასაგზავნ კონტაქტებს ითვლის. ატვირთვა მაშინ დასრულდება, როცა ზემოთ გამოჩნდება „კონტაქტები გაიგზავნა".<br>
The iPhone asks whether to send the contacts to api.netai.guru. Always Allow keeps the permission for next time, Allow Once gives it for this run only. The number shown there counts the contacts about to be sent. The upload is done when „კონტაქტები გაიგზავნა" appears at the top.</p>
${guideImage('always-allow', 'Always Allow')}
<p class="hint">თუ გამოჩნდა „not allowed" და Show-ს დააჭირე, Shortcut-ის რედაქტორში არაფერი შეცვალო: ჩართე პარამეტრი მე-2 ნაბიჯიდან და დაბრუნდი აქ.<br>
If it says not allowed and you tapped Show, change nothing in the Shortcut editor: turn on the setting from step 2 and come back here.</p>
${guideImage('warning', 'not allowed')}`;

function shortcutBlock(shortcut: UploadWays['shortcut']): string {
  if (shortcut === null) return '';
  return `
<div id="iphone" class="way" hidden>
<a id="add-shortcut" class="button" href="${escapeAttr(shortcut.installUrl)}">1. დაამატე Shortcut · Add the Shortcut</a>
${STEP_ADDED}
${STEP_SETTING}
<a class="button" href="${escapeAttr(shortcut.runUrl)}">3. გაუშვი · Run it</a>
${STEP_RUN_HINT}
</div>
${SHORTCUT_ADDED_NOTICE}`;
}

/**
 * Lika, 23 Dec: right after the Shortcut is added, a notice says what comes
 * next. iOS tells a page nothing when a Shortcut is added, so it shows when
 * the member comes back from the Shortcuts app after tapping step 1.
 */
const SHORTCUT_ADDED_NOTICE = `<div id="added-notice" class="notice" role="dialog" aria-modal="true" hidden><div>
<p>Shortcut დაემატა. დაბრუნდი იმავე ბმულზე და დააჭირე Run-ს (გაუშვი).<br>
The Shortcut is added. Come back to this same link and tap Run (გაუშვი).</p>
<button id="added-ok" type="button">კარგი · OK</button>
</div></div>`;

function googleBlock(googlePath: string | null): string {
  if (googlePath === null) return '';
  return `
<div class="way">
<a class="button" href="${escapeAttr(googlePath)}">შემოიტანე Google-იდან · Bring them from Google</a>
<p class="hint">ერთი თანხმობა და ყველა კონტაქტი შემოვა.<br>One consent and every contact comes in.</p>
</div>`;
}

function fileBlock(oneTapOffered: boolean): string {
  const field = `
<input id="file" type="file" accept=".vcf,text/vcard,text/x-vcard">
<button id="send">ატვირთვა · Upload</button>`;
  if (!oneTapOffered) {
    return `
<p>აირჩიე კონტაქტების ფაილი (.vcf). ის პირდაპირ Netai-ში მოდის, ჩატს არ გადის.<br>
Choose your contacts file (.vcf). It goes straight to Netai, never through the chat.</p>${field}`;
  }
  return `
<details><summary>ან კონტაქტების ფაილით (.vcf) · Or with a contacts file</summary>${field}
</details>`;
}

function escapeAttr(value: string): string {
  return value.replace(/&/gu, '&amp;').replace(/"/gu, '&quot;').replace(/</gu, '&lt;');
}

/** Shows the iPhone block on an iPhone; every other block shows everywhere. */
const DEVICE_SCRIPT = `<script>
(function () {
  var iphone = document.getElementById('iphone');
  if (iphone && /iPhone|iPad|iPod/.test(navigator.userAgent)) iphone.hidden = false;
})();
</script>`;

/** Shows the added-Shortcut notice once, when the member returns after tapping step 1. */
const ADDED_NOTICE_SCRIPT = `<script>
(function () {
  var add = document.getElementById('add-shortcut');
  var notice = document.getElementById('added-notice');
  if (!add || !notice) return;
  var KEY = 'netai-shortcut-adding';
  function remember(value) {
    try { if (value) sessionStorage.setItem(KEY, '1'); else sessionStorage.removeItem(KEY); }
    catch (e) { notice.dataset.adding = value ? '1' : ''; }
  }
  function adding() {
    try { return sessionStorage.getItem(KEY) === '1'; } catch (e) { return notice.dataset.adding === '1'; }
  }
  function showIfBack() {
    if (document.visibilityState !== 'visible' || !adding()) return;
    remember(false);
    notice.hidden = false;
  }
  add.addEventListener('click', function () { remember(true); });
  document.addEventListener('visibilitychange', showIfBack);
  window.addEventListener('pageshow', showIfBack);
  document.getElementById('added-ok').addEventListener('click', function () { notice.hidden = true; });
})();
</script>`;

export function renderUploadPage(postPath: string, ways: UploadWays = NO_WAYS): string {
  const oneTapOffered = ways.googlePath !== null || ways.shortcut !== null;
  const intro = oneTapOffered
    ? `<p>Netai შენს კონტაქტებში ეძებს სწორ ადამიანებს. აირჩიე ყველაზე მარტივი გზა.<br>
Netai searches your contacts for the right people. Pick the easiest way.</p>`
    : '';
  const body = `
<h1>კონტაქტების ატვირთვა</h1>${intro}${shortcutBlock(ways.shortcut)}${googleBlock(ways.googlePath)}${fileBlock(oneTapOffered)}
<div id="status" class="status" aria-live="polite"></div>`;
  return page(body, DEVICE_SCRIPT + ADDED_NOTICE_SCRIPT + uploadScript(postPath));
}

/** Reads the chosen file in the browser and posts it to this link. */
function uploadScript(postPath: string): string {
  return `<script>
(function () {
  var button = document.getElementById('send');
  var status = document.getElementById('status');
  button.addEventListener('click', function () {
    var file = document.getElementById('file').files[0];
    if (!file) { status.textContent = 'ჯერ ფაილი აირჩიე · Choose a file first'; return; }
    button.disabled = true;
    status.textContent = 'იტვირთება… · Uploading…';
    file.text().then(function (vcf) {
      return fetch(${JSON.stringify(postPath)}, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ vcfContent: vcf })
      });
    }).then(function (res) { return res.json(); }).then(function (json) {
      if (json.success) {
        status.textContent = 'მივიღე ' + json.data.inFile + ' კონტაქტი. იტვირთება ფონურად — შეგიძლია ჩატში დაბრუნდე. · ' +
          'Got ' + json.data.inFile + ' contacts. They load in the background — you can go back to the chat.';
      } else {
        status.textContent = json.error; button.disabled = false;
      }
    }).catch(function () {
      status.textContent = 'ვერ აიტვირთა, სცადე თავიდან · Upload failed, try again';
      button.disabled = false;
    });
  });
})();
</script>`;
}

export enum GoogleFailure {
  Empty = 'empty',
  Failed = 'failed',
}

/** After Google: how many came in, and that the member can go back to the chat. */
export function renderGoogleDonePage(count: number): string {
  return page(`<h1>მივიღე ${count} კონტაქტი</h1>
<p>იტვირთება ფონურად. შეგიძლია ჩატში დაბრუნდე, Netai იქ მოგწერს, როცა მზად იქნება.<br>
Got ${count} contacts. They load in the background; Netai writes in the chat when they are in.</p>`);
}

/** Google gave nothing to import, or the member said no: the link still works. */
export function renderGoogleFailedPage(backPath: string, reason: GoogleFailure): string {
  const said =
    reason === GoogleFailure.Empty
      ? 'Google-ში ნომრიანი კონტაქტი ვერ ვიპოვე.<br>No contacts with a number were found in Google.'
      : 'Google-იდან ვერ შემოვიტანე.<br>The contacts could not be brought from Google.';
  return page(`<h1>ვერ მოხერხდა</h1>
<p>${said}</p>
<a class="button" href="${escapeAttr(backPath)}">სხვა გზით ცდა · Try another way</a>`);
}

export function renderClosedPage(): string {
  return page(`<h1>ბმული აღარ მოქმედებს</h1>
<p>ეს ბმული უკვე გამოყენებულია ან ვადა გაუვიდა. ჩატში სთხოვე Netai-ს ახალი.<br>
This link was used or has expired. Ask Netai in the chat for a new one.</p>`);
}
