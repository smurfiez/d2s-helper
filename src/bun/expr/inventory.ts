// Inventory expressions, ported verbatim from the d2 repo's bot/cdp.py
// (d2bot:inventory, d2bot:item-lines, d2bot:inventory-act). Feature
// expressions live here, never in expr.ts.

// INVENTORY_EXPR: the hero's containers, held item and gold.
export const INVENTORY_EXPR = `(() => { /* d2bot:inventory */
      const g = globalThis.__d2game;
      if (!g) return { attached: false };
      const save = g.save || {};
      const cls = (g.world && g.world.player && g.world.player.cls) || (g.kit && g.kit.id) || null;
      const forgeOf = (it) => {
        const f = (it && it.forge) || {};
        return { total: Object.values(f.t || {}).reduce((a, b) => a + (Number(b) || 0), 0),
                 hf: !!f.hf, g: !!f.g, up: f.up || 0 };
      };
      const modsOf = (it) => {
        const srcs = [it.mods, it.m, it.s].filter((a) => Array.isArray(a));
        if (!srcs.length) return null;
        const out = [];
        let seen = false;
        for (const a of srcs) for (const e of a) {
          if (e) seen = true;
          const s = e && (typeof e === 'string' ? e : e.stat);
          if (s) out.push(String(s));
        }
        if (seen && !out.length) return null;
        return out;
      };
      const statsOf = (it) => (Array.isArray(it.stats) ? it.stats : [])
        .filter((s) => s && s.stat)
        .map((s) => ({ stat: String(s.stat), value: Number(s.value) || 0,
                       param: s.param === undefined || s.param === null ? null : String(s.param),
                       level: Number.isFinite(s.level) ? s.level : null }));
      // socketed is a count here; ITEM_LINES_EXPR sends the socketed names.
      const item = (it) => it ? {
        id: it.id, name: it.name || it.base || it.id, base: it.base || null,
        type: it.type || null, rarity: it.rarity || null,
        level: Number.isFinite(it.level) ? it.level : null,
        x: it.at ? it.at.x : null, y: it.at ? it.at.y : null,
        forge: forgeOf(it),
        mods: modsOf(it),
        stats: statsOf(it), ethereal: !!it.ethereal,
        defense: Number.isFinite(it.defense) ? it.defense : null,
        sockets: Number.isFinite(it.sockets) ? it.sockets : 0,
        socketed: Array.isArray(it.socketed) ? it.socketed.length : 0,
      } : null;
      const list = (arr) => (Array.isArray(arr) ? arr.filter((it) => it && it.id).map(item) : []);
      const tabs = save.stashTabs || {};
      const stash = {};
      for (const key of ['personal', 'shared1', 'shared2', 'shared3', 'shared4', 'shared5', 'shared6']) {
        stash[key] = list(key === 'personal' ? tabs[cls] : tabs[key]);
      }
      const wornOf = (obj) => {
        const out = {};
        for (const [slot, it] of Object.entries(obj || {})) out[slot] = item(it);
        return out;
      };
      const mercs = (cls && save.mercs && save.mercs[cls]) || {};
      const activeMerc = mercs.active && mercs.hired && mercs.hired[mercs.active];
      return {
        attached: true, cls, online: !!g.onlineRun, gold: save.gold ?? 0,
        cursor: save.cursor && save.cursor.item ? item(save.cursor.item) : null,
        containers: {
          inventory: list((save.inventoryByClass || {})[cls]),
          charms: list((save.charmsByClass || {})[cls]),
          stash,
        },
        uniques: list(save.uniques),
        equipped: wornOf((save.equippedByClass || {})[cls]),
        weaponSets: wornOf(Object.fromEntries(
          Object.entries((save.weaponSets || {})[cls] || {})
            .filter(([slot, it]) => slot !== 'active' && it
                    && typeof it === 'object' && it.id))),
        merc: { type: activeMerc ? mercs.active : null,
                worn: wornOf(activeMerc && activeMerc.worn) },
      };
    })()`;

// ITEM_LINES_EXPR: one item's tooltip from the game's own renderer.
export const ITEM_LINES_EXPR = `(async () => { /* d2bot:item-lines */
      const g = globalThis.__d2game;
      if (!g) return { attached: false };
      const renderer = async () => {
        if (globalThis.__d2itemLines) return globalThis.__d2itemLines;
        // Resource timing keeps only the latest 250 entries; the sprite-heavy
        // boot evicts the itemArt chunk, so also read the modulepreload link.
        const urls = new Set();
        for (const entry of performance.getEntriesByType('resource')) {
          const name = entry.name || '';
          if (name.includes('/itemArt-') && name.endsWith('.js')) urls.add(name);
        }
        for (const link of document.querySelectorAll('link[href]')) {
          const href = link.href || '';
          if (href.includes('/itemArt-') && href.endsWith('.js')) urls.add(href);
        }
        for (const url of urls) {
          let module;
          try { module = await import(url); } catch (error) { continue; }
          for (const value of Object.values(module)) {
            if (typeof value !== 'function' || value.length > 2) continue;
            const source = Function.prototype.toString.call(value);
            if (source.length < 400 && source.includes('lines:[...')
                && source.includes('price:')) {
              globalThis.__d2itemLines = value;
              return value;
            }
          }
        }
        return null;
      };
      const id = __ITEM_ID__;
      let item = null;
      let place = null;
      const seen = new Set();
      const walk = (node, at) => {
        if (item || !node || typeof node !== 'object' || seen.has(node)) return;
        seen.add(node);
        if (Array.isArray(node)) { for (const entry of node) walk(entry, at); return; }
        if (node.id === id) { item = node; place = at; return; }
        for (const key of Object.keys(node)) walk(node[key], at);
      };
      // Place is the save top-level container the item was found under:
      // stashTabs/uniques are stash; every other container that carries the
      // hero's gear (inventory/charms/equipped/weaponSets/mercs/cursor) is field.
      for (const key of Object.keys(g.save || {}))
        walk(g.save[key], (key === 'stashTabs' || key === 'uniques') ? 'stash' : 'field');
      if (!item) return { attached: true, found: false };
      const render = await renderer();
      if (!render) return { attached: true, found: true, error: 'renderer_missing' };
      const level = (g.hero && g.hero.level) || 0;
      const cls = (g.kit && g.kit.id) || (g.world && g.world.player && g.world.player.cls) || undefined;
      let view;
      try { view = render(JSON.parse(JSON.stringify(item)), cls, level); }
      catch (error) { return { attached: true, found: true,
                               error: String((error && error.message) || error) }; }
      if (!view) return { attached: true, found: true, error: 'no_view' };
      const forge = item.forge || {};
      const t = forge.t || {};
      // Per-line temper counts: the game's anvil view is the source of truth
      // for bag/equipped/swap/merc items; stash items do not resolve there,
      // so fall back to matching item.forge.t (s0/m0...) by raw stat text.
      // Every game-API access is guarded: a missing API degrades to null.
      let anvilLines = null;
      let cap = 0;
      // Location gate: the anvil view only resolves bag/equipped/swap/merc
      // items; stash items take the item.forge.t fallback matcher only.
      if (place === 'field') {
        const before = g.anvil;
        try {
          g.anvil = id;
          const anvilView = g.forgeActions(cls, level, g.save).view();
          const anvil = anvilView && anvilView.anvil;
          if (anvil) {
            anvilLines = Array.isArray(anvil.lines) ? anvil.lines : null;
            cap = anvil.cap || 0;
          }
        } catch (error) { anvilLines = null; cap = 0; }
        finally { g.anvil = before; }
      }
      const norm = (s) => String(s || '').trim().toLowerCase().replace(/\\s+/g, ' ');
      // A rendered text seen more than once is ambiguous: never assign it by
      // text match (those lines degrade to temper null, positional aside).
      const renderedCounts = new Map();
      for (const l of view.lines || []) {
        const k = norm(l && l.text);
        renderedCounts.set(k, (renderedCounts.get(k) || 0) + 1);
      }
      const temperByText = new Map();
      const dupText = new Set();
      for (const l of anvilLines || []) {
        if (!l || !l.text || !Number.isFinite(l.held)) continue;
        const k = norm(l.text);
        if (temperByText.has(k)) { dupText.add(k); continue; }
        temperByText.set(k, l.held);
      }
      for (const k of dupText) temperByText.delete(k);
      if (!temperByText.size) {
        const rawText = (e) => ((e && e.stat) || '') + ' ' + ((e && e.value) ?? '');
        const addRaw = (e, held) => {
          if (!Number.isFinite(held)) return;
          const k = norm(rawText(e));
          if (temperByText.has(k)) { dupText.add(k); return; }
          temperByText.set(k, held);
        };
        (Array.isArray(item.s) ? item.s : []).forEach((e, i) => addRaw(e, t['s' + i]));
        (Array.isArray(item.m) ? item.m : []).forEach((e, i) => addRaw(e, t['m' + i]));
        for (const k of dupText) temperByText.delete(k);
      }
      const visibleCount = (view.lines || []).filter((l) => !l.implicit).length;
      let orderedTempers = null;
      if (anvilLines && anvilLines.length === visibleCount) {
        orderedTempers = anvilLines.map((l) => (l && Number.isFinite(l.held)) ? l.held : null);
      } else if (!anvilLines) {
        const fallbackOrder = [
          ...(Array.isArray(item.s) ? item.s : []).map((e, i) => t['s' + i]),
          ...(Array.isArray(item.m) ? item.m : []).map((e, i) => t['m' + i]),
        ];
        if (fallbackOrder.length === visibleCount)
          orderedTempers = fallbackOrder.map((v) => Number.isFinite(v) ? v : null);
      }
      let visibleIdx = 0;
      return {
        attached: true, found: true, name: view.name ?? null, base: view.base ?? null,
        price: view.price ?? null, level: item.level ?? null,
        forge: { total: Object.values(t).reduce((a, b) => a + (Number(b) || 0), 0), cap,
                 hf: !!forge.hf, g: !!forge.g, up: forge.up || 0,
                 last: item.forgeLast || null, t },
        sockets: Number.isFinite(item.sockets) ? item.sockets : 0,
        // socketed is a names list here; INVENTORY_EXPR sends the count.
        socketed: (Array.isArray(item.socketed) ? item.socketed : [])
          .map((s) => (s && (s.name || s.base || s.id)) || null),
        lines: (view.lines || []).map((line) => {
          let temper = temperByText.get(norm(line.text));
          if (renderedCounts.get(norm(line.text)) > 1) temper = undefined;
          if (temper === undefined && orderedTempers && !line.implicit)
            temper = orderedTempers[visibleIdx];
          if (!line.implicit) visibleIdx += 1;
          if (temper === undefined) temper = null;
          return {
            text: line.text || '', implicit: !!line.implicit,
            unusable: !!line.unusable, range: line.range || null, temper,
          };
        }),
      };
    })()`;

/** The tooltip expression with one item id substituted. */
export function itemLinesExpr(id: string): string {
	return ITEM_LINES_EXPR.replace("__ITEM_ID__", () => JSON.stringify(id));
}

// ACT_EXPR: the game's own inventory act, with its live-run guard.
export const ACT_EXPR = `(() => { /* d2bot:inventory-act */
      const g = globalThis.__d2game;
      if (!g) return { attached: false };
      const command = __COMMAND__;
      const live = !!(g.world && !g.camp && !['select','menu'].includes(g.state))
        || g.inRun === true;
      const fmt = (r) => {
        r = r || {};
        const done = r.done || null;
        return {
          attached: true, ok: !!r.ok, error: r.error ? String(r.error) : null,
          done: done ? {
            price: done.price ?? null,
            item: done.item ? { id: done.item.id,
                                name: done.item.name || done.item.base || done.item.id } : null,
          } : null,
        };
      };
      const through = (fn) =>
        (typeof g.through === 'function' ? g.through(fn) : fn());
      // Live gear changes ride the game's logged character-screen ("gear")
      // door, exactly as its HUD buttons do (Game.logged + Game.command):
      // the open, the screen call and the close are written to the run's
      // inputLog so the replay redoes them at the same tick. A bare g.act()
      // is unlogged and parts the replay checksum.
      const liveGear = (kind) => {
        const refused = { attached: true, ok: false, error: 'in_run', kind,
                          done: null };
        const cls = command.cls
          || (g.world && g.world.player && g.world.player.cls)
          || (g.kit && g.kit.id) || null;
        if (!cls || (g.kit && g.kit.id && cls !== g.kit.id)
            || (command.owner || 'hero') !== 'hero' || command.stash
            || g.state !== 'playing' || !g.inputLog
            || typeof g.command !== 'function'
            || typeof g.logCommand !== 'function')
          return refused;
        let item = null;
        if (kind === 'unequip') {
          if (typeof command.slot !== 'string' || !command.slot)
            return refused;
        } else {
          const inv = g.save && g.save.inventoryByClass
            && g.save.inventoryByClass[cls];
          item = Array.isArray(inv) && typeof command.item === 'string'
            ? (inv.find((it) => it && it.id === command.item) || null) : null;
          if (!item) return { attached: true, ok: false, error: 'gone',
                              done: null };
          if (item.type === 'quest' || item.type === 'charm'
              || item.type === 'jewel' || item.type === 'essence')
            return refused;
        }
        let opened = false;
        try {
          g.command('character', 'playing');
          if (g.state !== 'character') return refused;
          opened = true;
          const acts = g.screenActs && g.screenActs.get('gear');
          if (!acts || typeof acts.close !== 'function') return refused;
          if (kind === 'unequip') {
            if (!g.logCommand({ screen: 'gear', call: 'unequip' },
                              [command.slot])) return refused;
            return fmt(through(() => g.act({ kind: 'unequip', cls,
              owner: 'hero', slot: command.slot })));
          }
          const args = command.slot ? [item, command.slot] : [item];
          if (!g.logCommand({ screen: 'gear', call: 'equip' }, args))
            return refused;
          return fmt(through(() => g.act({ kind: 'equip', cls,
            owner: 'hero', item: item.id,
            ...(command.slot && { slot: command.slot }), stash: false })));
        } catch (e) {
          return { attached: true, ok: false,
                   error: String((e && e.message) || e), done: null };
        } finally {
          if (opened || g.state === 'character') {
            try {
              if (g.hud && typeof g.hud.closeCharacter === 'function') {
                g.hud.closeCharacter();
              }
              if (g.state === 'character') {
                const acts = g.screenActs && g.screenActs.get('gear');
                if (acts && typeof acts.close === 'function') {
                  g.logCommand({ screen: 'gear', call: 'close' }, []);
                  through(() => acts.close());
                }
              }
            } catch (e) { /* best-effort screen close */ }
          }
        }
      };
      if (live) {
        const kind = command && command.kind ? String(command.kind) : null;
        const safeKinds = ['sell','collectAll','toStash','fromStash','readCodex',
          'setSkillMod','lootFilter','swapTwin','moveHeld','keepHeld'];
        const safeGrid = (name) => name === 'inventory' || name === 'personal'
          || (typeof name === 'string' && /^shared[1-6]$/.test(name));
        let allowed = safeKinds.includes(kind);
        if (kind === 'pickUp' || kind === 'putDown') {
          const grids = [];
          if (command.from && command.from.grid !== undefined)
            grids.push(command.from.grid);
          if (command.grid !== undefined) grids.push(command.grid);
          allowed = grids.length > 0 && grids.every(safeGrid);
        }
        // Live guard: refuse unsafe save actions; gear changes only through
        // the logged gear door.
        if (!allowed) {
          if (kind === 'equip' || kind === 'unequip') return liveGear(kind);
          return { attached: true, ok: false, error: 'in_run', kind,
                   done: null };
        }
      }
      let r;
      try { r = g.act(command) || {}; }
      catch (e) { return { attached: true, ok: false, error: String((e && e.message) || e) }; }
      return fmt(r);
    })()`;

/** The act expression with one command substituted. */
export function actExpr(command: unknown): string {
	return ACT_EXPR.replace("__COMMAND__", () => JSON.stringify(command));
}
