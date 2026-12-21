// Forge expressions, ported verbatim from the d2 mechanics repo's bot
// (bot/cdp.py): FORGE_ITEMS_EXPR, FORGE_STATE_EXPR and the forge action /
// step wrappers. Feature expressions live in their own module so expr.ts
// stays a single-writer file.

/** Every forgeable item in the save, with the essence stacks (d2bot:forge-items). */
export const FORGE_ITEMS_EXPR = `(() => { /* d2bot:forge-items */
      const g = globalThis.__d2game;
      if (!g) return { attached: false };
      const save = g.save || {};
      const skip = new Set(['charm', 'jewel', 'essence', 'quest']);
      const found = [], seen = new Set(), walked = new Set();
      const walk = (node, place) => {
        if (!node || typeof node !== 'object' || found.length >= 500) return;
        if (walked.has(node)) return;
        walked.add(node);
        if (Array.isArray(node)) { for (const entry of node) walk(entry, place); return; }
        if (typeof node.id === 'string' && node.id && !seen.has(node.id)
            && node.rarity !== 'magic'
            && (node.base || node.rarity) && !skip.has(node.type)) {
          seen.add(node.id);
          const forge = node.forge || {};
          found.push({ id: node.id, name: node.name || node.base || node.id,
                       base: node.base || null, rarity: node.rarity || null,
                       type: node.type || null, place,
                       total: Object.values(forge.t || {}).reduce((a, b) => a + (Number(b) || 0), 0),
                       hf: !!forge.hf, up: forge.up || 0, last: node.forgeLast || null });
        }
        for (const key of Object.keys(node)) walk(node[key], place);
      };
      const cls = (g.kit && g.kit.id) || (g.world && g.world.player && g.world.player.cls) || null;
      const bag = (cls && save.inventoryByClass && save.inventoryByClass[cls]) || [];
      walk(bag, 'inventory');
      const worn = (save.equippedByClass && save.equippedByClass[cls]) || {};
      for (const entry of Object.values(worn)) walk(entry, 'equipped');
      walk((save.weaponSets && save.weaponSets[cls]) || {}, 'weapon-swap');
      const mercs = (cls && save.mercs && save.mercs[cls]) || {};
      const activeMerc = mercs.active && mercs.hired && mercs.hired[mercs.active];
      walk(activeMerc && activeMerc.worn, 'merc');
      return { attached: true, items: found,
               essences: ['Burning Essence of Terror', 'Charged Essence of Hatred',
                          'Festering Essence of Destruction', "Larzuk's Essence"]
                 .map((base) => {
                   const held = (save.essences || []).filter((e) => e && e.base === base)
                     .reduce((sum, e) => sum + (Number.isFinite(e.count) ? e.count : 0), 0);
                   return { base, count: held };
                 }) };
    })()`;

// The game's own anvil view (forgeActions().view().anvil) is the source of
// truth for lines, cap and the action flags; the raw s/m walk is the fallback
// for when the game cannot resolve the item id. __ITEM_ID__ is replaced with
// a JSON-quoted id.
export const FORGE_STATE_EXPR = `(() => { /* d2bot:forge-state */
      const g = globalThis.__d2game;
      if (!g) return { attached: false };
      const id = __ITEM_ID__;
      const save = g.save || {};
      const essences = ['Burning Essence of Terror', 'Charged Essence of Hatred',
                        'Festering Essence of Destruction', "Larzuk's Essence"]
        .map((base) => {
          const held = (save.essences || []).filter((e) => e && e.base === base)
            .reduce((sum, e) => sum + (Number.isFinite(e.count) ? e.count : 0), 0);
          return { base, count: held };
        });
      const tOf = (item) => ((item && item.forge && item.forge.t) || {});
      const totalOf = (t) => Object.values(t).reduce((a, b) => a + (Number(b) || 0), 0);
      const itemView = (item) => item
        ? { id: item.id, name: item.name || item.base || item.id,
            rarity: item.rarity || null, base: item.base || null, type: item.type || null }
        : null;
      const actions = (v) => ({
        temper: { open: !!(v && v.temper && v.temper.open),
                  full: !!(v && v.temper && v.temper.full),
                  magic: !!(v && v.temper && v.temper.magic),
                  cost: (v && v.temper && v.temper.cost) || 0 },
        undo: { open: !!(v && v.undo && v.undo.open),
                line: (v && v.undo && v.undo.line) ?? null,
                cost: (v && v.undo && v.undo.cost) || 0 },
        clean: { open: !!(v && v.clean && v.clean.open),
                 cost: (v && v.clean && v.clean.cost) || 0 },
        hellforge: { open: !!(v && v.hellforge && v.hellforge.open),
                     used: !!(v && v.hellforge && v.hellforge.used),
                     failed: !!(v && v.hellforge && v.hellforge.failed),
                     cost: (v && v.hellforge && v.hellforge.cost) || 0 },
        upgrade: { open: !!(v && v.upgrade && v.upgrade.open),
                   cost: (v && v.upgrade && v.upgrade.cost) || 0,
                   to: (v && v.upgrade && v.upgrade.to) ?? null },
      });
      const find = () => {
        let hit = null;
        const seen = new Set();
        const walk = (node) => {
          if (hit || !node || typeof node !== 'object' || seen.has(node)) return;
          seen.add(node);
          if (Array.isArray(node)) { for (const entry of node) walk(entry); return; }
          if (node.id === id && (node.base || node.rarity)) { hit = node; return; }
          for (const key of Object.keys(node)) walk(node[key]);
        };
        for (const key of Object.keys(save)) walk(save[key]);
        return hit;
      };
      const fallback = () => {
        const item = find();
        const t = tOf(item);
        const raw = (lines, prefix) => (lines || []).map((e, i) => ({
          key: prefix + i,
          text: ((e && e.stat) || '') + ' ' + ((e && e.value) ?? ''),
          held: t[prefix + i] || 0,
          lit: true,
        }));
        const forge = (item && item.forge) || {};
        return { attached: true, found: !!item, fallback: true, item: itemView(item),
                 total: totalOf(t), cap: 0, most: 0, chance: 0,
                 hf: !!forge.hf, up: forge.up || 0, last: (item && item.forgeLast) || null,
                 t, lines: item ? [...raw(item.s, 's'), ...raw(item.m, 'm')] : [],
                 essences, ...actions(null) };
      };
      const cls = (g.kit && g.kit.id) || (g.world && g.world.player && g.world.player.cls) || null;
      const level = (g.hero && g.hero.level) || 0;
      const before = g.anvil;
      let view = null;
      try {
        g.anvil = id;
        view = g.forgeActions(cls, level, g.save).view();
      } finally {
        g.anvil = before;
      }
      const v = view && view.anvil;
      if (!v) return fallback();
      const item = v.item || {};
      const forge = item.forge || {};
      const t = forge.t || {};
      return { attached: true, found: true, fallback: false, item: itemView(item),
               total: totalOf(t), cap: v.cap || 0, most: v.most || 0, chance: v.chance || 0,
               hf: !!forge.hf, up: forge.up || 0, last: item.forgeLast || null, t,
               lines: (v.lines || []).map((l) => ({ text: l.text || '', key: l.key || null,
                 held: l.held || 0, lit: !!l.lit })),
               essences, ...actions(v) };
    })()`;

/** FORGE_STATE_EXPR with the item id substituted (JSON-quoted). */
export function forgeStateExpr(itemId: string): string {
  return FORGE_STATE_EXPR.replace("__ITEM_ID__", JSON.stringify(itemId));
}

/** Derive a parameterized function from an IIFE expression (the bot's _iife_fn). */
function iifeFn(expression: string, params: readonly string[]): string {
  const head = "(() => {";
  const tail = "})()";
  if (!expression.startsWith(head) || !expression.endsWith(tail)) {
    throw new Error(`not an IIFE expression: ${expression.slice(0, 40)}...`);
  }
  const body = expression.slice(head.length, expression.length - tail.length);
  return `(${params.join(", ")}) => {${body}}`;
}

/** FORGE_STATE_EXPR as `(__ITEM_ID__) => { ... }` */
export const FORGE_STATE_FN = iifeFn(FORGE_STATE_EXPR, ["__ITEM_ID__"]);

/** One forge act as an expression (d2bot:forge-action). */
export const FORGE_ACTION_EXPR = `(() => { /* d2bot:forge-action */
      const g = globalThis.__d2game;
      if (!g) return { attached: false };
      const r = g.act({ kind: 'forge',
                        cls: (g.kit && g.kit.id) || (g.world && g.world.player && g.world.player.cls) || null,
                        item: __ITEM_ID__, act: __ACT__ });
      const forge = (r && r.done && r.done.forge) || null;
      return { attached: true, ok: !!(r && r.ok), error: (r && r.error) || null,
               outcome: forge ? (forge.outcome || null) : null,
               line: forge ? (forge.line || null) : null };
    })()`;

/** FORGE_ACTION_EXPR with the item id and act substituted (JSON-quoted). */
export function forgeActionExpr(itemId: string, act: string): string {
  return FORGE_ACTION_EXPR.replace("__ITEM_ID__", JSON.stringify(itemId)).replace(
    "__ACT__",
    JSON.stringify(act),
  );
}

// 1-RTT forge step: read the before-view (the forge-state fn above), then
// run the act in the same call - a missing item never reaches g.act.
export const FORGE_STEP_FN =
  "(__ITEM_ID__, __ACT__) => {" +
  " const __before = (" + FORGE_STATE_FN + ")(__ITEM_ID__);" +
  " if (!__before || !__before.attached)" +
  " return {attached:false, found:false, before:__before, res:null};" +
  " if (!__before.found)" +
  " return {attached:true, found:false, before:__before, res:null};" +
  " const g = globalThis.__d2game;" +
  " if (!g) return {attached:false, found:false, before:__before, res:null};" +
  " const r = g.act({kind:'forge'," +
  " cls:(g.kit&&g.kit.id)||(g.world&&g.world.player&&g.world.player.cls)||null," +
  " item:__ITEM_ID__, act:__ACT__});" +
  " const forge=(r&&r.done&&r.done.forge)||null;" +
  " return {attached:true, found:true, before:__before," +
  " res:{attached:true, ok:!!(r&&r.ok), error:(r&&r.error)||null," +
  " outcome:forge?(forge.outcome||null):null," +
  " line:forge?(forge.line||null):null}}; }";

/** FORGE_STEP_FN called with the item id and act (JSON-quoted). */
export function forgeStepExpr(itemId: string, act: string): string {
  return `(${FORGE_STEP_FN})(${JSON.stringify(itemId)}, ${JSON.stringify(act)})`;
}
