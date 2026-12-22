import dotenv from 'dotenv';
import express, { NextFunction, Request, Response } from 'express';
import cors from 'cors';
import { rateLimit } from './api/middleware/rateLimit.middleware';
import { captureDeviceFingerprint } from './api/middleware/deviceFingerprint.middleware';
import { trackAppSession } from './api/middleware/appSession.middleware';
import authRouter from './api/routes/auth.routes';
import chatRouter from './api/routes/chat.routes';
import adminRouter from './api/routes/admin.routes';
import contactsRouter from './api/routes/contacts.routes';
import notificationsRouter from './api/routes/notifications.routes';
import threadsRouter from './api/routes/threads.routes';
import threadFilesRouter from './api/routes/threadFiles.routes';
import requestsRouter from './api/routes/requests.routes';
import updatesRouter from './api/routes/updates.routes';
import eveningCardRouter from './api/routes/eveningCard.routes';
import connectorRouter from './api/routes/connector.routes';
import { membersRouter, pathsRouter } from './api/routes/people.routes';
import setupRouter from './api/routes/setup.routes';
import statusRouter from './api/routes/status.routes';
import inviteCodesRouter from './api/routes/inviteCodes.routes';
import tasksRouter from './api/routes/tasks.routes';
import privacyRouter from './api/routes/privacy.routes';
import speechRouter from './api/routes/speech.routes';
import webhooksRouter from './api/routes/webhooks.routes';
import billingRouter from './api/routes/billing.routes';
import billingOfferRouter from './api/routes/billingOffer.routes';
import whatsappNumberRouter from './api/routes/whatsappNumber.routes';
import profileRouter from './api/routes/profile.routes';
import mcpRouter from './api/routes/mcp.routes';
import roQueryRouter from './api/routes/roQuery.routes';
import oauthRouter, { wellKnownRouter } from './api/routes/oauth.routes';
import connectorAssetsRouter from './api/routes/connectorAssets.routes';
import contactUploadRouter from './api/routes/contactUpload.routes';
import { UPLOAD_PATH } from './services/contactUploadLinks.service';
import { setupSwagger } from './swagger';
import { runMigrations } from './db/postgres/migrate';
import { installShutdownHandlers } from './services/gracefulShutdown.service';
import { startLoopLagWatch } from './services/loopLag';
import { checkCriticalIndexes } from './db/postgres/indexSanity';
import { EnrichmentJob } from './services/enrichment.job';
import { startSubscriptionCron } from './services/subscription.cron';
import { startAiNotificationCron } from './services/aiNotification.cron';
import { startHeartbeat } from './services/heartbeat.cron';
import { startChorusCampaignCron } from './services/chorusCampaign.cron';
import { startLabReportCron } from './services/labReport.cron';
import { startIdentityScanCron } from './services/identityScan.cron';
import { startEngineWakeCron } from './services/engineWakes.cron';
import { startBoardRefillCron } from './services/teamTaskRefill.service';
import { startRunWatchCron } from './services/runAlerts.service';
import { startRunReaper } from './services/runReaper.service';
import { startCutOffRunResume } from './services/cutOffRunResume.service';
import { startHeldPushRelease } from './services/heldPushRelease.cron';
import { startEveningCards } from './services/eveningCard.cron';
import { startFreeReports } from './services/freeModeReport.cron';
import { startOwnerReminders } from './services/ownerReminders.cron';
import { startAnswerStats } from './services/answerStats.cron';
import { startNeedsOffersMatcher } from './services/needsOffers.cron';
import { startAfterDeclineCron } from './services/afterDecline.cron';
import { startJoinerFirstMessages } from './services/joinerFirstMessage.cron';
import { loadServerTexts } from './services/serverTextBlocks';
import { startContactsMissingLines } from './services/contactsMissingLine.cron';
import { startContactSyncReminders } from './services/contactSyncReminder.cron';
import { startTaskTicker } from './services/taskEngine.service';
import { startRegistrationResearch } from './services/registrationResearch/registrationResearch.service';
import { startEnrichmentWorkers } from './services/enrichmentQueue';
import { enrichSavedContact } from './services/contacts.service';
import { startWorkNewsQuestions } from './services/workNewsQuestion.service';
import { clientErrorReply } from './api/middleware/clientError';
import { stampArrival } from './services/acceptTiming';
import { ApiResponse } from './types';

dotenv.config();

// Domain migration (29 Jul): netai.guru is the new home; allyapp.one stays
// allowed through the transition (installed PWAs keep working until the
// redirect ships), then gets removed. The retired Vercel origin stays out.
// Staging (Misho, 22 Oct): a staging server answers its own frontend, named in
// EXTRA_ALLOWED_ORIGINS (comma-separated). Unset on the live server, so the list there is unchanged.
const ALLOWED_ORIGINS = [
  'https://netai.guru',
  'https://www.netai.guru',
  'https://allyapp.one',
  'https://www.allyapp.one',
  ...(process.env.EXTRA_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.startsWith('https://')),
];

// claude.ai (and other clients) derive the custom-connector icon from the
// API domain's favicon — serve the app's own logo instead of a 404.
const FAVICON_URL = 'https://netai.guru/favicon.ico';

const app = express();
// Behind Railway's proxy — trust X-Forwarded-For so req.ip is the real client.
app.set('trust proxy', 1);
// exposedHeaders lets the browser read Retry-After on 429 rate-limit responses,
// and Content-Disposition on an export, so a file saves under its real name
// (the frontend's 14:35Z, #6074: the app and the API are on different origins).
// Run 8: when this process first saw a request, for the accept's own timing.
app.use(stampArrival);
app.use(cors({ origin: ALLOWED_ORIGINS, exposedHeaders: ['Retry-After', 'Content-Disposition'] }));

app.get('/favicon.ico', (req: Request, res: Response) => {
  res.redirect(FAVICON_URL);
});

/**
 * IS THE SERVER UP — THE ONE QUESTION NOTHING COULD ANSWER.
 *
 * `outage.sh` reads `usage_events`, so it distinguishes „people are being
 * served" from „people are seeing errors" honestly. What it CANNOT tell apart
 * is „nobody used it in twenty minutes" from „the server is not there", and it
 * says so: `NOTHING PROVEN`. On a quiet Sunday evening that line is ordinary;
 * on 22 September the same shape was an outage nobody noticed for fifty
 * minutes.
 *
 * Until now the only way to ask was to guess a path and read the 404, which
 * answers the question by accident and stops answering the moment a real route
 * is added at that path.
 *
 * It says nothing but that it is alive — no version, no commit, no counts. A
 * liveness probe that leaks what is deployed is an unauthenticated inventory of
 * the estate, and it is reachable by anyone.
 */
app.get('/health', rateLimit({ windowMs: 60_000, max: 60 }), (req: Request, res: Response) => {
  res.json({ success: true, data: { alive: true } });
});

// Webhook route must use raw body BEFORE express.json() to allow signature verification
app.use('/webhooks', express.raw({ type: 'application/json' }), webhooksRouter);

app.use(express.json({ limit: '10mb' }));
// 4298: every signed-in request's device and app build, on every route.
app.use(captureDeviceFingerprint);
// #7888: the app's signed-in requests make its sessions (2 x 15 min a week is the target).
app.use(trackAppSession);
app.use('/auth', authRouter);
app.use('/chat', chatRouter);
app.use('/admin', adminRouter);
app.use('/contacts', contactsRouter);
app.use('/notifications', notificationsRouter);
app.use('/thread-files', threadFilesRouter);
app.use('/threads', threadsRouter);
app.use('/requests', requestsRouter);
app.use('/updates', updatesRouter);
app.use('/evening-card', eveningCardRouter);
app.use('/connector', connectorRouter);
app.use('/members', membersRouter);
app.use('/paths', pathsRouter);
app.use('/setup', setupRouter);
app.use('/status', statusRouter);
app.use('/invite-codes', inviteCodesRouter);
app.use('/tasks', tasksRouter);
app.use('/privacy', privacyRouter);
// Row 226 — Georgian voice on an iPhone. Off until the spend is approved.
app.use('/speech', speechRouter);
// Public, and ahead of the signed-in /billing router (the pricing page is read signed out).
app.use('/billing/offer', billingOfferRouter);
// Public: the site's wa.me link after the OTP confirms a number.
app.use('/whatsapp/number', whatsappNumberRouter);
app.use('/billing', billingRouter);
app.use('/profile', profileRouter);
app.use('/mcp', mcpRouter);
// Key-gated, read-only SQL window for the development assistant — exists only
// while RO_SQL_KEY + DATABASE_RO_URL are set on the server (see the route file).
app.use('/internal/ro-sql', roQueryRouter);
app.use('/oauth', oauthRouter);
app.use('/.well-known', wellKnownRouter);
// #5677: Netai's connector icon, public (the ChatGPT and Claude forms take an upload).
app.use('/assets', connectorAssetsRouter);
// #5744: the one-time contacts-upload link (its token is the key).
app.use(UPLOAD_PATH, contactUploadRouter);
setupSwagger(app);

app.use((req: Request, res: Response<ApiResponse<unknown>>) => {
  res.status(404).json({ success: false, error: 'Route not found' });
});

app.use((error: Error, req: Request, res: Response<ApiResponse<unknown>>, _next: NextFunction) => {
  // A request the CLIENT got wrong is a 400, not a 500 — see clientError.ts
  // for the double-encoded body that made this visible.
  const clientFault = clientErrorReply(error);
  if (clientFault !== null) {
    // Named, never silent: being silent is how the broken page stayed hidden.
    // eslint-disable-next-line no-console
    console.warn(
      `[bad-request] ${req.method} ${req.path} ${clientFault.status} ${clientFault.type}`,
    );
    res.status(clientFault.status).json({ success: false, error: clientFault.error });
    return;
  }
  // eslint-disable-next-line no-console
  console.error(error);
  res.status(500).json({ success: false, error: 'Internal server error' });
});

const port = Number(process.env.PORT ?? 4000);

runMigrations()
  .then(() => {
    const server = app.listen(port, () => {
      // eslint-disable-next-line no-console
      console.log(`Server listening on port ${port}`);
    });
    server.timeout = 5 * 60 * 1000;
    // Ticket 7 task 12 item 2 — the intermittent 502s under concurrent MCP
    // calls (26 Aug 22:30–22:33, five origin_bad_gateway, always with 3–6
    // calls in flight, every retry clean): Node's DEFAULT keepAliveTimeout is
    // 5s, shorter than the edge proxy's idle window, so Node closes a
    // kept-alive socket at the exact moment the proxy assigns it a new
    // request — the proxy sees a reset and reports the origin bad. The
    // server-side close must come LATER than the proxy's: keep-alive well
    // above the edge idle timeout, and headersTimeout above keepAliveTimeout
    // so a socket can never out-live its header clock.
    server.keepAliveTimeout = 95_000;
    server.headersTimeout = 100_000;
    EnrichmentJob.startCron();
    startSubscriptionCron();
    startAiNotificationCron();
    startHeartbeat();
    startRunReaper();
    // Tester 1013: a run the last deploy cut off is restarted here, not resent by its owner.
    startCutOffRunResume();
    // G-002: pushes held over quiet hours (23:00–09:30 device time) go out at 09:30.
    startHeldPushRelease();
    // #1850: the evening card — the day's other questions, once, at 19:00 local.
    startEveningCards();
    // Misho, 8 Nov: a free-mode goal tells its owner once each evening whom it wrote to.
    startFreeReports();
    // #502: the owner's own reminders, written into their conversation on time.
    startOwnerReminders();
    startAnswerStats();
    startNeedsOffersMatcher();
    // #8086: the day after a helper declines, one new conversation about their own goal.
    startAfterDeclineCron();
    // #7729/#7828: a joiner's one first message, within the hour of registering.
    startJoinerFirstMessages();
    // The founder, 30 Oct (79102): the texts the prompt team edits, read before the first reply.
    void loadServerTexts();
    startContactsMissingLines();
    startContactSyncReminders();
    startTaskTicker();
    startRegistrationResearch();
    startEnrichmentWorkers(enrichSavedContact);
    startWorkNewsQuestions();
    startChorusCampaignCron();
    startLabReportCron();
    startIdentityScanCron();
    // Rows 231/239: the net under the engine's in-process timers.
    startEngineWakeCron();
    startBoardRefillCron();
    // Misho, 29 Oct: stuck, apologising or failed runs reach the code session by themselves.
    startRunWatchCron();
    // Fire-and-forget: warns in logs if a search-critical index is missing.
    void checkCriticalIndexes();
    // Row 202 fourth pass: says nothing until the event loop is actually
    // blocked, and then says for how long. It is the one measurement that
    // tells a quiet API from a busy process.
    startLoopLagWatch();

    installShutdownHandlers(server);
  })
  .catch((err: unknown) => {
    // eslint-disable-next-line no-console
    console.error('[migrate] FATAL: migration failed, server will not start', err);
    process.exit(1);
  });
