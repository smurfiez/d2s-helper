// Town / camp expressions, ported from the d2 mechanics repo's bot
// (bot/cdp.py): the frontend menu surface and its camp navigation
// (FRONTEND_EXPR, CAMP_HERO_EXPR, CAMP_MODE_EXPR) plus the pause-menu steps
// of CRAFT_SAVE_EXIT_EXPR. Kept verbatim where the bot has them.

export const CAMP_STATE_EXPR = `(() => { /* d2bot:camp-state */
  const g = globalThis.__d2game;
  if (!g) return { attached: false };
  return { attached: true,
           state: typeof g.state === 'string' ? g.state : null,
           camp: !!g.camp };
})()`;

export const FRONTEND_EXPR = `(() => { /* d2bot:frontend */
  const f = globalThis.__d2game.frontend;
  if (!f || !f.surface) return null;
  const c = document.querySelector('canvas');
  const r = c.getBoundingClientRect();
  const view = f.surface.view || { width: 800, height: 600 };
  const scale = Math.min(r.width / view.width, r.height / view.height);
  return {
    open: [...document.body.classList].includes('frontend-open'),
    targets: (f.surface.targets || []).map((t) => ({ label: t.label, x: t.x, y: t.y,
      width: t.width, height: t.height, disabled: !!t.disabled })),
    map: {
      scale,
      offX: (r.width - view.width * scale) / 2,
      offY: (r.height - view.height * scale) / 2,
    },
  };
})()`;

export const CAMP_HERO_EXPR = `(() => { /* d2bot:camp-hero */
  const g = globalThis.__d2game;
  const slot = g.heroSlot || {};
  return (slot.kit && slot.kit.id) || (g.kit && g.kit.id) || null;
})()`;

export const CAMP_MODE_EXPR = `(() => { /* d2bot:camp-mode */
  const g = globalThis.__d2game;
  const o = g.frontend && g.frontend.actions && g.frontend.actions.online;
  return (o && o.mode) || 'softcore';
})()`;

export type SaveExitStep = "pause" | "saveExit" | "resume";

// The pause-menu subset of the bot's CRAFT_SAVE_EXIT_EXPR: pause() opens the
// menu, the first saveAndExit() asks (EXIT ANYWAY), the second confirms.
export function saveExitStepExpr(step: SaveExitStep): string {
	return `(() => { /* d2bot:save-exit-step */
  const g = globalThis.__d2game;
  if (!g) return { attached: false };
  const step = ${JSON.stringify(step)};
  let error = null;
  try {
    if (step === "pause") g.pause();
    else if (step === "saveExit") g.saveAndExit();
    else if (step === "resume") g.resume();
  } catch (e) { error = String((e && e.message) || e); }
  return { attached: true, state: g.state, exitAsked: !!g.exitAsked,
           training: !!g.training, error };
})()`;
}
