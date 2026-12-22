import { Router, Request, Response } from 'express';
import { rateLimit } from '../middleware/rateLimit.middleware';
import { whatsappPublicNumber } from '../../services/whatsappPublicNumber.service';

/**
 *   GET /whatsapp/number   { number: "<digits>" | null }
 *
 * Public on purpose: the site reads it signed out, to send a person who has
 * just confirmed their phone into Netai's WhatsApp chat. null means the
 * channel has no number configured, which the site shows as such.
 */
const REQUESTS_PER_MINUTE = 30;

const whatsappNumberRouter = Router();
whatsappNumberRouter.use(rateLimit({ windowMs: 60_000, max: REQUESTS_PER_MINUTE }));

whatsappNumberRouter.get('/', async (_req: Request, res: Response): Promise<void> => {
  try {
    res.status(200).json({ success: true, data: { number: await whatsappPublicNumber() } });
  } catch (error) {
    // eslint-disable-next-line no-console
    console.error('[GET /whatsapp/number]', (error as Error).message);
    res.status(500).json({ success: false, error: 'Could not read the WhatsApp number' });
  }
});

export default whatsappNumberRouter;
