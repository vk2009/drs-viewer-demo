// Hawk-Eye's review colours: red = the check goes against the batter (pitching fine, impact in line, hitting),
// yellow = umpire's call, green = it saves the batter (pitched outside leg, impact outside, missing).
export const TONE = {
  red:    { hex: 0xe8222e, css: '#e8222e', ink: '#ffffff' },
  yellow: { hex: 0xffd21f, css: '#ffd21f', ink: '#1f1800' },
  green:  { hex: 0x22b14c, css: '#22b14c', ink: '#ffffff' },
};
const VERDICT_TONE = { 'OUT': 'red', 'UMPIRES CALL': 'yellow', 'NOT OUT': 'green' };
export const verdictTone = v => VERDICT_TONE[v];
export const verdictHex = v => TONE[VERDICT_TONE[v]]?.hex ?? 0xffffff;
export const verdictCss = v => TONE[VERDICT_TONE[v]]?.css ?? '#ffffff';
// The headline says whether the ball hits the stumps, as on the broadcast; the API keeps the plain OUT/NOT OUT enum.
const LABELS = { 'OUT': 'HITTING', 'NOT OUT': 'MISSING', 'UMPIRES CALL': "UMPIRE'S CALL" };
export const verdictLabel = v => LABELS[v] ?? v;

/** Tone of each review row: pitching outside leg and an impact outside the line save the batter. */
export function reviewTones(summary, verdict) {
  const call = z => (z === "UMPIRE'S CALL" || z === 'UMPIRES CALL' ? 'yellow' : null);
  const p = summary.pitching.zone, i = summary.impact.zone;
  return {
    pitching: call(p) ?? (p === 'OUTSIDE LEG' ? 'green' : 'red'),
    impact:   call(i) ?? (i === 'IN LINE' ? 'red' : 'green'),
    wickets:  verdictTone(verdict) ?? 'yellow',
  };
}

export const OBSERVED_HEX = 0x4da3ff;
export const BALL_VIS_SCALE = 1.8;     // ball is drawn larger than life so it reads on wide shots
export const REAL_SPEED_FACTOR = 0.9;  // mean forward speed / release speed (real-time playback)
export const LIVE_INTERVAL_MS = 450;   // demo tracker: one point per interval
export const PREFS_KEY = 'hawkeye.prefs.v1';
