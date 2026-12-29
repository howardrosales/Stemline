import assert from 'node:assert/strict';
import test from 'node:test';
import { stemScene } from './sceneMood';
import { VENUE_COVER_SEC, VENUE_REVEAL_SEC, VenueTransition, VenueView } from './venueTransition';

const song = { id: 's', title: 'Song' };
const view = (stem: VenueView['stem'], take = 0): VenueView => ({
  stem,
  scene: stemScene(song, stem, take),
  chapters: [],
});
const DT = 1 / 60;

test('the venue only ever changes while it is fully hidden', () => {
  const transition = new VenueTransition();
  const stems = ['drums', 'bass', 'guitar', 'piano', 'other'] as const;
  let shown = transition.update(view('drums'), DT, true).stem;
  // Flick between stems far faster than a transition can finish.
  for (let frame = 0; frame < 600; frame++) {
    const target = stems[Math.floor(frame / (1 + (frame % 17))) % stems.length];
    const next = transition.update(view(target), DT, true).stem;
    if (next !== shown) assert.equal(transition.veil, 1);
    shown = next;
  }
});

test('a switch settles on the new venue and clears', () => {
  const transition = new VenueTransition();
  transition.update(view('drums'), DT, true);
  let shown = 'drums';
  for (let t = 0; t < VENUE_COVER_SEC + VENUE_REVEAL_SEC + 0.05; t += DT) {
    shown = transition.update(view('bass'), DT, true).stem;
  }
  assert.equal(shown, 'bass');
  assert.equal(transition.veil, 0);
  assert.equal(transition.busy, false);
});

test('a new scene for the same stem transitions too, the same scene does not', () => {
  const transition = new VenueTransition();
  transition.update(view('drums', 0), DT, true);
  transition.update(view('drums', 0), DT, true);
  assert.equal(transition.busy, false);
  transition.update(view('drums', 1), DT, true);
  assert.equal(transition.busy, true);
});

test('with venue motion off the change is immediate', () => {
  const transition = new VenueTransition();
  transition.update(view('drums'), DT, false);
  assert.equal(transition.update(view('piano'), DT, false).stem, 'piano');
  assert.equal(transition.veil, 0);
});
