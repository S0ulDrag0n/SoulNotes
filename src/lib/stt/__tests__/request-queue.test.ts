// Vitest globals are available - no explicit imports needed
import { acquireSttLease, __resetSttRequestQueueForTests } from '../request-queue';

describe('STT request queue', () => {
  beforeEach(() => __resetSttRequestQueueForTests());

  it('grants leases FIFO and blocks later requests until release', async () => {
    const order: string[] = [];
    const releaseA = await acquireSttLease();
    order.push('A');

    const pB = acquireSttLease().then((release) => {
      order.push('B');
      return release;
    });
    const pC = acquireSttLease().then((release) => {
      order.push('C');
      return release;
    });

    await Promise.resolve();
    expect(order).toEqual(['A']);

    releaseA();
    const releaseB = await pB;
    expect(order).toEqual(['A', 'B']);

    releaseB();
    const releaseC = await pC;
    expect(order).toEqual(['A', 'B', 'C']);
    releaseC();
  });

  it('release is idempotent', async () => {
    const releaseA = await acquireSttLease();
    let bDone = false;
    const pB = acquireSttLease().then((release) => {
      bDone = true;
      return release;
    });
    releaseA();
    releaseA();
    const releaseB = await pB;
    expect(bDone).toBe(true);
    releaseB();
  });
});
