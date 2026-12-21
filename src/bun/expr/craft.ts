// Craft expressions, ported from the d2 mechanics repo's bot (bot/cdp.py):
// the craft record read (CRAFT_SEED_EXPR), the open chooser (CRAFT_CARDS_EXPR),
// the start/collect wrappers and the craftStep action. Feature expressions live
// in their own module so expr.ts stays a single-writer file.

/**
 * The craft record rolled at craft-open plus the live world state: seed,
 * magicFind, picks, deals, offer and spent balances (d2bot:craft-seed).
 */
export const CRAFT_SEED_EXPR = `(() => { /* d2bot:craft-seed */
      const g = globalThis.__d2game;
      if (!g) return { attached: false };
      const cls = (g.kit && g.kit.id) || (g.world && g.world.player && g.world.player.cls) || null;
      const rec = cls && g.save && g.save.crafts ? g.save.crafts[cls] : null;
      const cw = g.world && g.world.craft ? g.world.craft : null;
      const state = cw ? cw.state : null;
      const normCards = (arr) => Array.isArray(arr)
        ? arr.map((o) => (o && typeof o.line === 'string'
          ? { line: o.line,
              tier: typeof o.tier === 'number' ? o.tier : 0,
              handicap: (o.handicap && typeof o.handicap === 'object') ? o.handicap : null }
          : null)).filter(Boolean)
        : null;
      return {
        attached: true,
        cls,
        seed: rec && typeof rec.seed === 'number' ? rec.seed >>> 0 : null,
        magic_find: rec && typeof rec.magicFind === 'number' ? rec.magicFind : null,
        steps: rec && Array.isArray(rec.steps) ? rec.steps.length : 0,
        before: rec && typeof rec.at === 'number'
          ? rec.at < Date.UTC(2026, 11, 5, 10, 58) : false,
        active: !!(g.world && g.world.craft),
        open: !!(g.craftPicks && g.craftPicks.open),
        won: !!(cw && cw.won),
        final: !!(cw && cw.final),
        between: !!(cw && cw.between),
        wave: cw && typeof cw.wave === 'number' ? cw.wave + 1 : null,
        state_picks: state && Array.isArray(state.picks) ? normCards(state.picks) : [],
        state_deals: state && typeof state.deals === 'number' ? state.deals : 0,
        edition: state ? (typeof state.edition === 'number' ? state.edition : 0) : null,
        offer_raw: state && Array.isArray(state.offer) ? normCards(state.offer) : null,
        spent: state && state.spent ? { hatred: state.spent.hatred || 0,
                                        destruction: state.spent.destruction || 0 } : null,
        item_name: rec
          ? ((rec.item && (rec.item.name || rec.item.base)) || rec.itemName || rec.name || null)
          : null,
        level: (g.hero && g.hero.level) || 0,
      };
    })()`;

/**
 * The open chooser's view: card lines/tones/tiers and the reroll/raise/leave
 * availability, from the game's own craftPickView (d2bot:craft-cards).
 * Read-only: every action goes through the game's craftStep action.
 */
export const CRAFT_CARDS_EXPR = `(() => { /* d2bot:craft-cards */
      const g = globalThis.__d2game;
      if (!g) return { attached: false };
      const closed = { attached: true, open: false, wave: null, hatred: 0,
                       destruction: 0, cards: [], reroll: false, leave: false,
                       raising: false };
      if (!g.craftPicks || !g.craftPicks.open) return closed;
      let view = null;
      try { view = typeof g.craftPickView === 'function' ? g.craftPickView() : null; }
      catch (e) { view = null; }
      const viewCards = (view && Array.isArray(view.cards)) ? view.cards : [];
      const rawOffer = (g.world && g.world.craft && g.world.craft.state
        && Array.isArray(g.world.craft.state.offer)) ? g.world.craft.state.offer : [];
      const cards = viewCards.map((v, i) => ({
        index: i,
        tier: v.tier ?? null,
        tone: v.tone ?? null,
        name: v.name ?? null,
        lines: Array.isArray(v.lines)
          ? v.lines.map((l) => typeof l === 'string' ? l : ((l && l.text) || '')).filter(Boolean)
          : [],
        handicap: v.handicap ?? null,
        handicap_raw: (rawOffer[i] && rawOffer[i].handicap) || null,
        raise: !!v.raise,
        cost: Number(v.cost) || 0,
      }));
      const waveMatch = view && typeof view.title === 'string'
        ? view.title.match(/Wave\\s+(\\d+)/) : null;
      const cw = g.world && g.world.craft;
      return {
        attached: true, open: true,
        wave: waveMatch ? parseInt(waveMatch[1], 10)
          : (cw && typeof cw.wave === 'number' ? cw.wave + 1 : null),
        hatred: view ? (Number(view.hatred) || 0) : 0,
        destruction: view ? (Number(view.destruction) || 0) : 0,
        raising: !!document.querySelector('.craft-pick.raising'),
        reroll: !!(view && view.reroll),
        leave: !!(view && view.leave),
        cards,
      };
    })()`;

/** Start a Tools of the Trade craft run from camp (d2bot:craft-start). */
export const CRAFT_START_EXPR = `(async () => { /* d2bot:craft-start */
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
      const settled = async () => {
        const deadline = Date.now() + 15000;
        while (Date.now() < deadline) {
          if (g.world && g.world.craft)
            return { attached: true, ok: true, error: null, how: 'craft' };
          await new Promise((r) => setTimeout(r, 100));
        }
        return { attached: true, ok: false, error: 'no_transition', how: null };
      };
      try {
        await g.startAt(g.kit, {kind:'craft'});
        return await settled();
      } catch (e) {
        return { attached: true, ok: false, error: String((e && e.message) || e), how: null };
      }
    })()`;

/**
 * Collect a won craft run's item. The game's craftCollect() returns a bare
 * boolean, so success and the item come from the crafts record (d2bot:craft-collect).
 */
export const CRAFT_COLLECT_EXPR = `(() => { /* d2bot:craft-collect */
      const g = globalThis.__d2game;
      if (!g) return { attached: false };
      const kitId = g.kit && g.kit.id;
      const recOf = () => (g.save && g.save.crafts && kitId) ? g.save.crafts[kitId] : null;
      const pendingOf = (rec) => !!(rec && rec.won && !rec.claimed && !rec.refused);
      let r;
      try { r = g.craftCollect(); }
      catch (e) { return { attached: true, ok: false,
                           error: String((e && e.message) || e), item: null,
                           item_id: null, pending: pendingOf(recOf()) }; }
      const rec = recOf();
      const claimedId = rec && typeof rec.claimed === 'string' && rec.claimed
        ? rec.claimed : null;
      let found = null;
      if (claimedId) {
        const save = g.save || {}, tabs = save.stashTabs || {};
        const findIn = (arr) => {
          if (!Array.isArray(arr)) return null;
          for (const it of arr) if (it && it.id === claimedId) return it;
          return null;
        };
        found = findIn((save.inventoryByClass || {})[kitId])
          || findIn((save.charmsByClass || {})[kitId])
          || findIn(tabs[kitId])
          || findIn(tabs.shared1) || findIn(tabs.shared2) || findIn(tabs.shared3)
          || findIn(tabs.shared4) || findIn(tabs.shared5) || findIn(tabs.shared6)
          || findIn(save.uniques)
          || (save.cursor && save.cursor.item && save.cursor.item.id === claimedId
              ? save.cursor.item : null);
      }
      const item = found ? (found.name || found.base || found.id) : null;
      const ok = r === true || !!item;
      return { attached: true, ok, error: ok ? null : (rec && rec.refused ? 'craft:refused'
                 : claimedId ? 'craft:claimed' : rec && rec.won ? 'craft:unproven' : 'craft:none'),
               item: ok ? (item || claimedId) : null, item_id: ok ? claimedId : null,
               pending: pendingOf(rec) };
    })()`;

/** One craftStep through the game's own action dispatch (d2bot:craft-action). */
export const CRAFT_ACTION_EXPR = `(() => { /* d2bot:craft-action */
      const g = globalThis.__d2game;
      if (!g) return { attached: false };
      const cls = (g.kit && g.kit.id) || (g.world && g.world.player && g.world.player.cls) || null;
      if (!cls) return { attached: true, ok: false, error: 'no_class' };
      let r = null;
      try { r = g.act({ kind: 'craftStep', cls, step: __STEP__ }); }
      catch (e) { return { attached: true, ok: false, error: String((e && e.message) || e) }; }
      return { attached: true, ok: !!(r && r.ok), error: (r && r.error) || null,
               done: (r && r.done) || null };
    })()`;

/** CRAFT_ACTION_EXPR with the step substituted (JSON). */
export function craftActionExpr(step: unknown): string {
	return CRAFT_ACTION_EXPR.replace("__STEP__", JSON.stringify(step));
}
