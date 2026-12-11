import { removeE2eAreas } from './areas';
import { endE2eParties } from './parties';

/**
 * Before the suite (after the web servers are up): ends any e2e party an earlier, interrupted run left open, so seed-dev's
 * few tables are free (e2e/parties.ts), and removes any e2e area with its plan (e2e/areas.ts). Real guests and areas are
 * never touched: only names tagged `E2E ` (and the older e2e guest names).
 */
export default async function globalSetup(): Promise<void> {
  const ended = await endE2eParties();
  if (ended > 0) console.log(`e2e setup: ended ${ended} open e2e parties from earlier runs`);
  const areas = await removeE2eAreas();
  if (areas > 0) console.log(`e2e setup: removed ${areas} e2e areas from earlier runs`);
}
