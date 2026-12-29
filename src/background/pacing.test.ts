import assert from 'node:assert/strict';
import { test } from 'node:test';
import { activities, addActivity, removeActivity, updateActivity } from './activity';
import { beforeHeavyStep, createLock, holdForForeground, setGameplayActive, whenNotPlaying } from './pacing';

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test('heavy work waits while the game decodes the song the player asked for', async () => {
  const release = holdForForeground();
  let ran = false;
  const step = beforeHeavyStep().then(() => (ran = true));
  await settle();
  assert.equal(ran, false);
  release();
  release(); // a second release must not unlock someone else's hold
  await step;
  assert.equal(ran, true);
});

test('page-freezing fallbacks wait for the run to stop', async () => {
  setGameplayActive(true);
  let ran = false;
  const step = whenNotPlaying().then(() => (ran = true));
  await settle();
  assert.equal(ran, false);
  setGameplayActive(false);
  await step;
  assert.equal(ran, true);
});

test('queued jobs run one at a time, and a failure does not stall the queue', async () => {
  const lock = createLock();
  const order: string[] = [];
  const first = lock(async () => {
    await settle();
    order.push('first');
    throw new Error('broken');
  });
  const second = lock(async () => {
    order.push('second');
    return 2;
  });
  await assert.rejects(first, /broken/);
  assert.equal(await second, 2);
  assert.deepEqual(order, ['first', 'second']);
});

test('a progress report that changes nothing notifies nobody', () => {
  const id = addActivity({ kind: 'import', title: 'Song', detail: 'Reading…', state: 'running', progress: null });
  let notified = 0;
  const stop = activities.subscribe(() => (notified += 1));
  updateActivity(id, { detail: 'Reading…', progress: null });
  assert.equal(notified, 0);
  updateActivity(id, { detail: 'Charting…' });
  assert.equal(notified, 1);
  removeActivity(id);
  assert.equal(activities.get().length, 0);
  stop();
});
