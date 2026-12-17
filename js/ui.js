import { PREFS_KEY } from './config.js';

export const $ = id => document.getElementById(id);

// localStorage can throw (private windows, blocked storage); the app must work without it.
export const prefs = {
  load() { try { return JSON.parse(localStorage.getItem(PREFS_KEY)) ?? {}; } catch { return {}; } },
  save(patch) { try { localStorage.setItem(PREFS_KEY, JSON.stringify({ ...prefs.load(), ...patch })); } catch { /* ignore */ } },
};

export const setStatus = text => { $('status').textContent = text; };

export function showError(msg) {
  const el = $('err');
  el.textContent = msg || '';
  el.classList.toggle('show', !!msg);
}

export function setPressed(id, on) { $(id).setAttribute('aria-pressed', String(!!on)); }

/** Global shortcuts. `map` is { key: handler }; ignored while typing in a form field. */
export function bindKeys(map) {
  addEventListener('keydown', e => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const t = e.target;
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName) && e.key !== 'Escape') return;
    const fn = map[e.key.length === 1 ? e.key.toLowerCase() : e.key];
    if (fn) { e.preventDefault(); fn(e); }
  });
}
