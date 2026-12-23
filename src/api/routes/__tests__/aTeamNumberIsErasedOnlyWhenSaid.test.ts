import { readFileSync } from 'fs';
import { join } from 'path';

/** Misho, 23 Dec: POST /admin/users/:id/erase — the route's own promises. */
const ROUTES = readFileSync(join(__dirname, '..', 'admin.routes.ts'), 'utf8');
const HANDLER = ROUTES.slice(
  ROUTES.indexOf("adminRouter.post(\n  '/users/:id/erase',"),
  ROUTES.indexOf('#7758 (tester 79008)'),
);

describe('POST /admin/users/:id/erase', () => {
  it('exists, and asks for the id and the written confirmation', () => {
    expect(HANDLER).toContain("param('id').isInt({ min: 1 })");
    expect(HANDLER).toContain("body('confirm').equals(ERASE_CONFIRMATION)");
    expect(ROUTES).toContain("const ERASE_CONFIRMATION = 'ERASE FOR RETEST';");
  });

  it('is a dry run unless dry_run: false is said', () => {
    expect(HANDLER).toContain(
      'const dryRun = (req.body as { dry_run?: boolean }).dry_run !== false;',
    );
  });

  it('answers no account with 404 and a failure with 500, never 200 with an error', () => {
    expect(HANDLER).toContain('res.status(404).json({ success: false, error: outcome.refusal });');
    expect(HANDLER).toContain(
      "res.status(500).json({ success: false, error: 'სერვერის შეცდომა' });",
    );
    expect(HANDLER).toContain('await eraseAccountForRetest(userId, dryRun)');
  });
});
