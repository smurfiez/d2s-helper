// Siege expressions, ported from the d2 mechanics repo's bot (bot/cdp.py):
// the run start (SIEGE_START_EXPR), the auto-pick latch (ENABLE_AUTO_PICK_FN)
// and the door rows (the siegeDoors slice of ADVANCE_EXPR). Kept verbatim so a
// diff against the source stays meaningful; __INFERNAL__ is filled at call time.

export const SIEGE_START_EXPR = `(async () => { /* d2bot:siege-start */
  const g = globalThis.__d2game;
  if (!g) return { attached: false };
  const activeStates = ['playing','levelUp','paused','travel','loading'];
  const allowedStates = ['camp','select','menu','dead','ending'];
  const liveNow = !!(g.world && !g.camp && !['select','menu'].includes(g.state))
    || g.inRun === true;
  if (activeStates.includes(g.state)
      || (liveNow && !allowedStates.includes(g.state)))
    return { attached: true, ok: false, error: 'in_run', how: null,
             state: g.state ?? null };
  const kit = g.kit || null;
  if (!kit) return { attached: true, ok: false, error: 'no_kit', how: null };
  if (typeof g.startAt !== 'function')
    return { attached: true, ok: false, error: 'no_startAt', how: null };
  const settled = async () => {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      if (g.world && g.world.siege)
        return { attached: true, ok: true, error: null, how: 'siege' };
      await new Promise((r) => setTimeout(r, 100));
    }
    return { attached: true, ok: false, error: 'no_transition', how: null };
  };
  try {
    await g.startAt(g.kit, {kind:'siege', infernal: __INFERNAL__});
    return await settled();
  } catch (e) {
    return { attached: true, ok: false, error: String((e && e.message) || e), how: null };
  }
})()`;

export function siegeStartExpr(infernal: boolean): string {
	return SIEGE_START_EXPR.replace("__INFERNAL__", JSON.stringify(infernal));
}

// The bot's ENABLE_AUTO_PICK_FN: offerBoons() clears autoPick whenever
// autoPickRun !== world.siege, so enabling latches this run's siege object.
export function autoPickExpr(allow: boolean): string {
	const latch = allow ? "if (g.world && g.world.siege) g.autoPickRun = g.world.siege;" : "";
	return `(() => { /* d2bot:enable-auto-pick */
  const g = globalThis.__d2game;
  if (!g) return { attached: false };
  ${latch}
  g.autoPick = ${allow ? "true" : "false"};
  return { attached: true, autoPick: !!g.autoPick, latched: !!g.autoPickRun };
})()`;
}

export const SIEGE_DOORS_EXPR = `(() => { /* d2bot:siege-doors */
  const g = globalThis.__d2game;
  if (!g) return { attached: false };
  const c = g.clearing || null;
  const rows = c && Array.isArray(c.siege) ? c.siege : [];
  return {
    attached: true,
    siege: !!(g.world && g.world.siege),
    doors: rows.map((d, i) => ({ index: i + 1, act: d.act,
                                cow: !!d.cow, thief: d.thief !== undefined,
                                leg: !!d.leg })),
  };
})()`;
