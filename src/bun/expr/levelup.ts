// Level-up (and Siege boon) chooser expression, ported from the d2 mechanics
// repo's bot (LEVEL_UP_EXPR in bot/cdp.py). The chooser is real DOM
// (button.choice with an onclick), unlike the canvas menus. Kept verbatim for
// the DOM/geometry/guard parts so a diff against the source stays meaningful;
// the bot's RNG-forecast fields are left out (this app has no simulator).

export const CHOOSER_EXPR = `(() => { /* d2bot:level-up-cards */
  const g = globalThis.__d2game;
  if (!g) return { attached: false };
  const closed = { attached: true, open: false, cards: [], reroll: null,
                   skip: null, banish: null, banishing: false,
                   opened_at: null, guard_age_ms: null };
  const el = document.getElementById('level-up')
    || document.getElementById('level-up-slots')?.closest('.overlay');
  if (!el) return closed;
  const box = document.getElementById('choices') || el;
  const visible = !el.classList.contains('hidden')
    && getComputedStyle(el).display !== 'none';
  if (!visible) return closed;
  // The D2 overlay draws card text into canvases, so textContent is empty. The card
  // objects it was given are kept at hud.d2.offer.views, index-aligned with the buttons.
  const views = (g.hud && g.hud.d2 && g.hud.d2.offer && g.hud.d2.offer.views) || [];
  const cards = [...box.querySelectorAll('button.d2-choice, button.choice')].map((b, i) => {
    const r = b.getBoundingClientRect();
    const v = views[i] || {};
    const strong = b.querySelector('strong');
    const label = b.getAttribute('aria-label') || b.getAttribute('title') || '';
    return {
      index: i,
      title: (strong && strong.textContent) || v.title || label || '',
      rarity: (strong && strong.className) || v.rarity || '',
      subtitle: v.subtitle || (b.querySelector('em') || {}).textContent || '',
      text: (v.text || label || (b.textContent || '')).trim().slice(0, 240),
      key: v.key || null,
      x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height,
    };
  });
  const btnInfo = (id) => {
    const b = document.getElementById(id);
    if (!b) return null;
    const r = b.getBoundingClientRect();
    const m = (b.textContent || '').match(/(\\d+)\\s*$/);
    return { x: r.left + r.width / 2, y: r.top + r.height / 2,
             w: r.width, h: r.height, disabled: !!b.disabled,
             count: m ? parseInt(m[1], 10) : null,
             text: (b.textContent || '').trim().slice(0, 40) };
  };
  // grace is the 1.2 s card fade-in; presses during it only arm the click guard.
  const hud = g.hud || {};
  const grace = hud.grace && typeof hud.grace === 'object' ? hud.grace : null;
  const openedAt = (grace && typeof grace.openedAt === 'number') ? grace.openedAt : null;
  return { attached: true, open: true, cards,
           reroll: btnInfo('reroll'), skip: btnInfo('skip'), banish: btnInfo('banish'),
           banishing: el.classList.contains('banishing'),
           opened_at: openedAt,
           guard_age_ms: openedAt === null ? null : performance.now() - openedAt };
})()`;
