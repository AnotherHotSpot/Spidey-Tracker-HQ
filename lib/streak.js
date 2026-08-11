// Longest consecutive-day run in a sorted, de-duplicated list of 'YYYY-MM-DD'.
//
// Its own module because both sides need it: the Habits card renders "best
// streak" from the heatmap history, and backend/lib/habits.js reports streaks
// from the API. One implementation means the two can never disagree about what
// counts as a streak. Pure and dependency-light so `node --test` can import it.
import { addDays } from './format.js';

export function bestStreak(dates) {
  let best = 0;
  let run = 0;
  let prev = null;
  for (const d of dates) {
    run = prev && addDays(prev, 1) === d ? run + 1 : 1;
    if (run > best) best = run;
    prev = d;
  }
  return best;
}
