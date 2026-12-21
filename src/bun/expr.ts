// Verbatim reads against the game's `__d2game` handle, ported from the d2
// mechanics repo's bot (bot/cdp.py). Each expression is a self-contained IIFE
// returning `{ attached, ... }`; Game.evaluate turns `attached: false` into
// NotAttached. Kept verbatim so a diff against the source stays meaningful.

export const STATE_EXPR = `(() => {
      const g = globalThis.__d2game;
      if (!g) return { attached: false };
      const live = !!(g.world && !g.camp && !['select','menu'].includes(g.state));
      const inRun = live || g.inRun === true;
      const w = g.world || {}, p = w.player || {};
      const af = w.afflictions || {};
      // Per-enemy immunities, replicating the game's own check (bundle
      // M2/w2/C2/D2 traced 2026-12-13; _2/b2 sunder rewrite traced
      // 2026-12-19): current resist >= 100 after base kind resist, lowered
      // curse/aura/resist channels (trunc(x/5) each when BASE >= 100 and not
      // a physical sunder break, while until > world time), then player
      // lowerResist (fire/cold/lightning/poison, keyed to base) and player
      // pierce[el] (keyed to current), floored at -100. A sunder charm
      // (player.sunder[el] > 0) breaks immunity by starting at 95 and makes
      // pierce full-effect; a physical sunder also lifts the /5 penalty on
      // curse channels. Fully defensive: a malformed enemy yields [], never
      // a thrown snapshot.
      const IMM_ELS = ['physical', 'magic', 'fire', 'lightning', 'cold', 'poison'];
      const IMM_LR = ['fire', 'cold', 'lightning', 'poison'];
      const immOf = (o) => { try {
        const baseRes = (el) => { const n = o.resists ?? o.type?.resists;
          return n ? (n[el] ?? 0) : ((o.type?.immune || []).includes(el) ? 100 : 0); };
        const w2 = (el) => {
          const i = baseRes(el);
          const sunder = i >= 100 && (w.player?.sunder?.[el] ?? 0) > 0;
          const a5 = (x) => (i >= 100 && !(sunder && el === 'physical'))
            ? Math.trunc((x ?? 0) / 5) : (x ?? 0);
          let r = sunder ? 95 : i;
          const low = o.lowered || {}, t = w.time ?? 0;
          if (low.curse && low.curse.until > t) r -= a5(low.curse.by?.[el] ?? 0);
          if (low.aura && low.aura.until > t) r -= a5(low.aura.by?.[el] ?? 0);
          if (low.resist && low.resist.until > t)
            r -= a5(Math.max(0, (low.resist.by?.[el] ?? 0)
              - (IMM_LR.includes(el) ? (w.player?.lowerResist ?? 0) : 0)));
          const pLR = IMM_LR.includes(el) ? (w.player?.lowerResist ?? 0) : 0;
          if (pLR) r -= i >= 100 ? Math.trunc(pLR / 5) : pLR;
          const pierce = w.player?.pierce?.[el] ?? 0;
          if (pierce) r -= (r >= 100 && !sunder) ? Math.trunc(pierce / 5) : pierce;
          return Math.max(-100, r);
        };
        return IMM_ELS.filter((el) => w2(el) >= 100);
      } catch { return []; } };
      const numOf = (v, d) => { if (v === null || v === undefined) return d;
        const n = (typeof v === 'number') ? v : Number(v);
        return Number.isFinite(n) ? n : d; };
      const enchOf = (o) => { try {
        const e = o && o.enchanted;
        if (!e || typeof e !== 'object') return null;
        const level = Number(e.level), point = Number(e.point), life = Number(e.life);
        return (Number.isFinite(level) && Number.isFinite(point) && Number.isFinite(life))
          ? { level, point, life } : null;
      } catch { return null; } };
      const auraOf = (o) => { try {
        const a = o && o.aura;
        if (a && typeof a === 'object')
          return { level: numOf(a.level, null), scale: numOf(a.scale, null),
                   pulse: numOf(a.pulse, null) };
      } catch {}
        return { level: null, scale: null, pulse: null }; };
      const resMapOf = (r) => { try {
        const src = (r && typeof r === 'object') ? r : {};
        const out = {};
        for (const el of ['fire', 'cold', 'lightning', 'poison', 'magic'])
          out[el] = numOf(src[el], 0);
        return out;
      } catch { return { fire: 0, cold: 0, lightning: 0, poison: 0, magic: 0 }; } };
      const resOf = (p) => resMapOf(p && p.resist);
      const absOf = (p) => { try {
        const a = (p && p.absorb && typeof p.absorb === 'object') ? p.absorb : {};
        const out = {};
        for (const el of ['fire', 'cold', 'lightning', 'poison', 'magic']) {
          const v = a[el];
          out[el] = v && typeof v === 'object'
            ? { percent: numOf(v.percent, 0), flat: numOf(v.flat, 0), perLevel: numOf(v.perLevel, 0) }
            : { percent: 0, flat: 0, perLevel: 0 };
        }
        return out;
      } catch { return { fire: { percent: 0, flat: 0, perLevel: 0 }, cold: { percent: 0, flat: 0, perLevel: 0 }, lightning: { percent: 0, flat: 0, perLevel: 0 }, poison: { percent: 0, flat: 0, perLevel: 0 }, magic: { percent: 0, flat: 0, perLevel: 0 } }; } };
      const attacksOf = (o) => { try {
        const melee = (o && o.type && Array.isArray(o.type.melee)) ? o.type.melee : [];
        const ranged = (o && o.type && Array.isArray(o.type.ranged)) ? o.type.ranged : [];
        const scan = (list) => {
          let maxD = 0, maxEff = 0, maxEffType = null, maxEffChance = 1;
          for (const at of list) {
            if (!at || typeof at !== 'object') continue;
            maxD = Math.max(maxD, numOf(at.damage, 0));
            const e = at.effect;
            if (e && typeof e === 'object') {
              const d = numOf(e.damage, 0);
              if (d > maxEff) { maxEff = d; maxEffType = (typeof e.type === 'string') ? e.type : null; maxEffChance = numOf(e.chance, 1); }
            }
          }
          return { maxD, maxEff, maxEffType, maxEffChance };
        };
        const m = scan(melee), r = scan(ranged);
        const melee0 = (melee[0] && typeof melee[0] === 'object') ? melee[0] : null;
        const ranged0 = (ranged[0] && typeof ranged[0] === 'object') ? ranged[0] : null;
        const r0e = (ranged0 && ranged0.effect && typeof ranged0.effect === 'object') ? ranged0.effect : null;
        const effPick = m.maxEff >= r.maxEff
          ? { d: m.maxEff, t: m.maxEffType, c: m.maxEffChance }
          : { d: r.maxEff, t: r.maxEffType, c: r.maxEffChance };
        return {
          maxAttackDamage: Math.max(m.maxD, r.maxD),
          maxMeleeDamage: m.maxD,
          maxRangedDamage: r.maxD,
          meleeEffectDamage: m.maxEff,
          meleeEffectType: m.maxEffType,
          meleeEffectChance: m.maxEffChance,
          melee0Damage: numOf(melee0 && melee0.damage, 0),
          ranged0Damage: numOf(ranged0 && ranged0.damage, 0),
          ranged0HasMissile: !!(ranged0 && typeof ranged0.missile === 'string'),
          ranged0EffectDamage: numOf(r0e && r0e.damage, 0),
          ranged0EffectType: (r0e && typeof r0e.type === 'string') ? r0e.type : null,
          effectDamage: effPick.d, effectType: effPick.t, effectChance: effPick.c,
        };
      } catch { return { maxAttackDamage: 0, maxMeleeDamage: 0, maxRangedDamage: 0,
                         meleeEffectDamage: 0, meleeEffectType: null, meleeEffectChance: 1,
                         melee0Damage: 0, ranged0Damage: 0, ranged0HasMissile: false,
                         ranged0EffectDamage: 0, ranged0EffectType: null,
                         effectDamage: 0, effectType: null, effectChance: 1 }; } };
      const c = document.querySelector('canvas');
      const r = c ? c.getBoundingClientRect() : { width: 0, height: 0, left: 0, top: 0 };
      let pickupCount = 0;
      const gemsOut = [];
      const chestsOut = [];
      const essRaw = [];
      for (const o of (w.pickups || [])) {
        if (o.dead) continue;
        if (o.kind !== 'xp') pickupCount++;
        if (o.kind === 'xp') {
          if (gemsOut.length < 60) gemsOut.push({ x: o.x, y: o.y, v: o.value || 1 });
        } else if (o.kind === 'chest') {
          if (chestsOut.length < 40) chestsOut.push({ x: o.x, y: o.y, value: o.value || 0 });
        } else if (!o.flight && o.kind === 'item' && o.item && o.item.type === 'essence') {
          essRaw.push(o);
        }
      }
      return {
        attached: true,
        cls: p.cls || (g.kit && g.kit.id) || null,
        state: g.state,
        inRun,
        camp: !!g.camp,
        world: !!g.world,
        online: !!g.onlineRun,
        // Online run identity + end-popup queue for the farm verdict log.
        // Guarded: onlineRun/onlineNotes shapes are internal, and a throw
        // here would blank the whole state read.
        onlineTicket: (g.onlineRun && g.onlineRun.ticket && g.onlineRun.ticket.run) || null,
        onlineMode: (g.onlineRun && g.onlineRun.mode) || null,
        // Leaderboard-book identity for server-run tracking: the hash the
        // in-game book resolved via online.me(), plus the account name
        // (pure getter) as the discovery fallback. Both null until the
        // book has been opened this session; fully guarded like above.
        lbMe: (() => { try { return g.leaderboard?.data?.me || null; } catch { return null; } })(),
        lbName: (() => { try { return g.leaderboard?.host?.online?.name?.() || null; } catch { return null; } })(),
        onlineRanked: (g.onlineRun && typeof g.onlineRun.ranked === 'boolean') ? g.onlineRun.ranked : null,
        onlineNotes: (() => { try {
          return (g.onlineNotes || []).slice(0, 4).map((n) => {
            const note = (n && n.note) || {};
            const lines = Array.isArray(note.lines)
              ? note.lines.map((l) => typeof l === 'string' ? l : ((l && l.text) || null)).filter(Boolean)
              : [];
            return { title: typeof note.title === 'string' ? note.title : null,
                     text: typeof note.text === 'string' ? note.text : null,
                     lines,
                     key: (n.ways && typeof n.ways.key === 'string') ? n.ways.key : null };
          });
        } catch { return []; } })(),
        clearing: !!g.clearing,
        levelUp: !!g.boonsOpen,
        autoPick: !!g.autoPick,
        player: { x: p.x, y: p.y, life: p.life, maxLife: p.maxLife, speed: p.speed,
                  radius: p.radius || 14,
                  revives: p.revives || 0,
                  goal: p.goal ? { x: p.goal.x, y: p.goal.y } : null,
                  cls: p.cls || (g.kit && g.kit.id) || null,
                  level: numOf(p.level, 0),
                  damageTaken: numOf(p.damageTaken, 1),
                  physicalExposed: numOf(p.physicalExposed, 1),
                  meleeTaken: numOf(p.meleeTaken, 1),
                  missileTaken: numOf(p.missileTaken, 1),
                  damageReduced: numOf(p.damageReduced, 0),
                  magicReduced: numOf(p.magicReduced, 0),
                  resists: resOf(p),
                  maxResist: resMapOf(p.maxResist),
                  absorb: absOf(p),
                  // Passive levels feed the incoming-damage model (Blood Oath
                  // redirects a share of each hit to a living demon).
                  passiveLevels: (() => { try {
                    const o = p.passiveLevels || {};
                    const out = {};
                    for (const k of Object.keys(o)) {
                      const v = o[k];
                      if (typeof v === 'number' && isFinite(v)) out[k] = v;
                    }
                    return out;
                  } catch { return {}; } })() },
        afflictions: {
          amplify: af.amplify || 0,
          decrepify: af.decrepify || 0,
          conviction: af.conviction || 0,
          convictionLeft: af.convictionLeft || 0,
          holyFreeze: af.holyFreeze || 0,
          holyFreezeLeft: af.holyFreezeLeft || 0,
          chill: af.chill || 0,
          frozen: af.frozen || 0,
          webbed: af.webbed || 0,
        },
        level: (g.hero && g.hero.level) || 0,
        act: w.act ?? null,
        difficulty: w.difficulty || null,
        terror: !!w.terror,
        siege: !!w.siege,
        craft: !!w.craft,
        craftOpen: !!(g.craftPicks && g.craftPicks.open),
        craftWon: !!(w.craft && w.craft.won),
        craftFinal: !!(w.craft && w.craft.final),
        lentTeleportReady: (p.cls || (g.kit && g.kit.id)) !== 'sorceress' && Array.isArray(w.gearHeld) && w.gearHeld.some((s) => s && s.id === 'teleport' && (s.cooldown ?? 0) <= 0.4),
        moveSkills: (() => {
          const cls = p.cls || (g.kit && g.kit.id) || '';
          const all = [];
          if (Array.isArray(w.held)) {
            for (const s of w.held) if (s && !s.rested) all.push(s);
          }
          if (Array.isArray(w.gearHeld)) {
            for (const s of w.gearHeld) if (s) all.push(s);
          }
          const has = (id) => all.some((s) => s.id === id);
          const ready = (id) => all.some((s) => s.id === id && (s.cooldown ?? 0) <= 0.4);
          const act = p.action && p.action.mode ? p.action.mode : null;
          const struckTeleport = (() => {
            const gs = p.gearSkills;
            if (!gs || typeof gs !== 'object' || Array.isArray(gs)) return false;
            return Object.entries(gs).some(([key, value]) => {
              const parts = String(key).split(':');
              const num = Number(value);
              return parts[0] === 'proc' && parts[1] === 'struck'
                && parts[2] === 'teleport' && Number.isFinite(num) && num > 0;
            });
          })();
          return {
            sorcTeleport: cls === 'sorceress' && ready('teleport'),
            dragonFlight: ready('dragonFlight'),
            charge: ready('charge') || ready('holyCharge'),
            holyCharge: ready('holyCharge'),
            leap: ready('leap') || ready('leapAttack'),
            leapAttack: ready('leapAttack'),
            airborne: act === 'S1' && (has('leap') || has('leapAttack')),
            dashing: act === 'RN' && (has('charge') || has('holyCharge')),
            struckTeleport,
          };
        })(),
        skillCooldowns: (() => {
          const out = {};
          for (const arr of [w.held, w.gearHeld]) {
            if (!Array.isArray(arr)) continue;
            for (const s of arr) {
              if (!s || !s.id || s.rested) continue;
              const cd = Number(s.cooldown);
              if (Number.isFinite(cd) && cd > 0) {
                const prev = out[s.id];
                if (prev === undefined || cd < prev) out[s.id] = Math.round(cd * 100) / 100;
              }
            }
          }
          return out;
        })(),
        merc: (w.merc && w.merc.player) ? {
          standing: !!w.merc.standing,
          type: (g.save && g.save.mercs && g.save.mercs[p.cls || (g.kit && g.kit.id)])
            ? (g.save.mercs[p.cls || (g.kit && g.kit.id)].active || null) : null,
          x: w.merc.player.x,
          y: w.merc.player.y,
          life: w.merc.player.life,
          maxLife: w.merc.player.maxLife,
          radius: w.merc.player.radius || 14,
        } : null,
        mana: (() => {
          const m = w.mana || w.shield;
          return m && Number.isFinite(m.max) && m.max > 0
            ? { mana: Number.isFinite(m.mana) ? m.mana : 0, max: m.max }
            : null;
        })(),
        worldTime: (() => {
          try {
            const dt = typeof g.difficultyTime === 'function' ? g.difficultyTime() : null;
            if (Number.isFinite(dt)) return dt;
          } catch {}
          return Number.isFinite(w.time) && Number.isFinite(w.actStart)
            ? Math.max(0, w.time - w.actStart)
            : (Number.isFinite(w.time) ? w.time : null);
        })(),
        terrorAffixes: (w.terror && Array.isArray(w.terror.affixes)) ? w.terror.affixes : [],
        terrorTier: (w.terror && w.terror.tier) ?? null,
        kills: w.kills ?? null,
        runGold: w.gold ?? null,
        xp: (g.hero && g.hero.xp) ?? null,
        pickups: pickupCount,
        enemies: (w.enemies || []).length,
        // Nearest 40, plus any elite within 900: a plain array-order cap can
        // silently drop the elite that gates the act's last wave.
        enemiesNear: (() => {
          const safeKinds = new Set(['urn', 'barrel', 'container', 'crate', 'sarcophagus', 'chest']);
          const alive = [];
          for (const o of (w.enemies || [])) {
            if (!o.dead && o.rank !== 'breakable' && !safeKinds.has(o.kind || '')) {
              const dx = o.x - p.x, dy = o.y - p.y;
              alive.push({ o, d2: dx * dx + dy * dy });
            }
          }
          alive.sort((a, b) => a.d2 - b.d2);
          const kept = alive.slice(0, 40);
          const elite = new Set(['champion', 'boss', 'actBoss', 'unique', 'prime']);
          for (let i = 40; i < alive.length && kept.length < 60; i++) {
            const entry = alive[i];
            if (entry.d2 >= 810000) break;
            if (elite.has(entry.o.rank)) kept.push(entry);
          }
          return kept.map(({ o }) => ({ x: o.x, y: o.y, kind: o.kind, rank: o.rank || 'normal',
                                        life: o.life || 0, maxLife: o.maxLife || 0,
                                        mods: Array.isArray(o.mods) ? o.mods : [],
                                        immunities: immOf(o),
                                        aura: o.aura ? (o.aura.id || o.aura) : null,
                                        name: o.name || null,
                                        held: !!o.questHeld,
                                        radius: o.radius || 0,
                                        damage: numOf(o.damage, 0),
                                        might: numOf(o.might, 1),
                                        boost: numOf(o.boost, 1),
                                        manaBurn: numOf(o.manaBurn, 0),
                                        enchanted: enchOf(o),
                                        damageTaken: numOf(o.damageTaken, 1),
                                        typeName: (o.type && typeof o.type.name === 'string') ? o.type.name : null,
                                        behaviour: (o.type && typeof o.type.behaviour === 'string') ? o.type.behaviour : null,
                                        maxAttackDamage: attacksOf(o).maxAttackDamage,
                                        maxMeleeDamage: attacksOf(o).maxMeleeDamage,
                                        maxRangedDamage: attacksOf(o).maxRangedDamage,
                                        melee0Damage: attacksOf(o).melee0Damage,
                                        ranged0Damage: attacksOf(o).ranged0Damage,
                                        ranged0HasMissile: attacksOf(o).ranged0HasMissile,
                                        ranged0EffectDamage: attacksOf(o).ranged0EffectDamage,
                                        ranged0EffectType: attacksOf(o).ranged0EffectType,
                                        meleeEffectDamage: attacksOf(o).meleeEffectDamage,
                                        meleeEffectType: attacksOf(o).meleeEffectType,
                                        meleeEffectChance: attacksOf(o).meleeEffectChance,
                                        effectDamage: attacksOf(o).effectDamage,
                                        effectType: attacksOf(o).effectType,
                                        effectChance: attacksOf(o).effectChance,
                                        auraLevel: auraOf(o).level,
                                        auraScale: auraOf(o).scale,
                                        auraPulse: auraOf(o).pulse }));
        })(),
        actBoss: (() => {
          let b = (w.actBoss && !w.actBoss.dead) ? w.actBoss : null;
          if (!b && w.craft && Array.isArray(w.craft.smiths)) {
            let bestD2 = Infinity;
            for (const s of w.craft.smiths) {
              if (!s || s.dead) continue;
              const dx = (s.x || 0) - (p.x || 0), dy = (s.y || 0) - (p.y || 0);
              const d2 = dx * dx + dy * dy;
              if (d2 < bestD2) { bestD2 = d2; b = s; }
            }
          }
          return b
            ? { x: b.x, y: b.y, life: b.life, maxLife: b.maxLife,
                kind: b.kind || null, rank: b.rank || 'actBoss',
                mods: Array.isArray(b.mods) ? b.mods : [],
                immunities: immOf(b),
                aura: b.aura ? (b.aura.id || b.aura) : null,
                name: b.name || null,
                held: !!b.questHeld,
                radius: b.radius || 0,
                damage: numOf(b.damage, 0),
                might: numOf(b.might, 1),
                boost: numOf(b.boost, 1),
                manaBurn: numOf(b.manaBurn, 0),
                enchanted: enchOf(b),
                damageTaken: numOf(b.damageTaken, 1),
                typeName: (b.type && typeof b.type.name === 'string') ? b.type.name : null,
                behaviour: (b.type && typeof b.type.behaviour === 'string') ? b.type.behaviour : null,
                maxAttackDamage: attacksOf(b).maxAttackDamage,
                maxMeleeDamage: attacksOf(b).maxMeleeDamage,
                maxRangedDamage: attacksOf(b).maxRangedDamage,
                melee0Damage: attacksOf(b).melee0Damage,
                ranged0Damage: attacksOf(b).ranged0Damage,
                ranged0HasMissile: attacksOf(b).ranged0HasMissile,
                ranged0EffectDamage: attacksOf(b).ranged0EffectDamage,
                ranged0EffectType: attacksOf(b).ranged0EffectType,
                meleeEffectDamage: attacksOf(b).meleeEffectDamage,
                meleeEffectType: attacksOf(b).meleeEffectType,
                meleeEffectChance: attacksOf(b).meleeEffectChance,
                effectDamage: attacksOf(b).effectDamage,
                effectType: attacksOf(b).effectType,
                effectChance: attacksOf(b).effectChance,
                auraLevel: auraOf(b).level,
                auraScale: auraOf(b).scale,
                auraPulse: auraOf(b).pulse }
            : null;
        })(),
        // Clearing/thief portals (the minimap's portal marks). Guarded:
        // clearing is null mid-run and its shape is internal — a throw
        // here would blank the whole state read and the live tiles.
        portals: (() => {
          try {
            const cl = g.clearing || null;
            const out = [];
            if (cl && cl.portal) out.push({ x: cl.portal.x, y: cl.portal.y });
            if (cl && cl.exits) for (const p of (cl.exits.portals || [])) out.push({ x: p.x, y: p.y });
            if (g.thiefChase && g.thiefChase.portal) out.push({ x: g.thiefChase.portal.x, y: g.thiefChase.portal.y });
            return out;
          } catch { return []; }
        })(),
        // Quest host + Cain scenery state. Guarded like shrines/portals:
        // arrived/slain are Maps live (plain objects in stubs) so arrays
        // are checked first (they inherit .keys() indices), then Map
        // keys(), then Object.keys; any throw yields null, and missing
        // sub-fields default to []/{} (absent host = empty block).
        quests: (() => {
          try {
            const nameKeys = (m) => {
              if (!m) return [];
              if (Array.isArray(m)) return [...m];
              if (typeof m.keys === 'function') return [...m.keys()];
              if (typeof m === 'object') return Object.keys(m);
              return [];
            };
            const spot = (s) => (s && Number.isFinite(s.x) && Number.isFinite(s.y))
              ? { x: s.x, y: s.y } : null;
            const cls = p.cls || (g.kit && g.kit.id) || null;
            const savedRaw = cls ? g.save?.cain?.quests?.[cls] : null;
            const logic = g.search?.stones?.logic || null;
            const spots = logic && Array.isArray(logic.spots) ? logic.spots : [];
            const lit = logic && Array.isArray(logic.lit) ? logic.lit : [];
            const cainStones = [];
            for (let i = 0; i < Math.min(5, spots.length); i++) {
              if (lit[i]) continue;
              const s = spot(spots[i]);
              if (s) cainStones.push(s);
            }
            const q = w.quests || null;
            return {
              done: q && Array.isArray(q.done) ? [...q.done] : [],
              arrived: nameKeys(q && q.arrived),
              slain: nameKeys(q && q.slain),
              saved: (savedRaw && typeof savedRaw === 'object' && !Array.isArray(savedRaw))
                ? { ...savedRaw } : {},
              cainStones,
              gibbet: spot(g.search?.gibbetSpot),
              tristramPortal: spot(g.search?.portalSpot),
            };
          } catch { return null; }
        })(),
        wave: (() => {
          const d = g.director;
          const ws = d && d.waveState;
          if (!ws) return null;
          const wv = d.waves || {};
          return { wave: ws.wave, of: ws.of, left: ws.left || 0, done: !!ws.done, elites: ws.elites || 0,
                   sent: wv.sent || 0, carry: wv.carry || 0, size: wv.size || 0 };
        })(),
        // Director spawn intent: waiting = gather phase (nothing owed to the
        // field right now), killPace = the smoothed kills/min EMA that scales
        // the wave field cap, owed = unspawned budget held back by caps/art.
        spawn: (() => {
          const d = g.director;
          return d ? { waiting: !!d.waiting, killPace: d.killPace || 0, owed: d.owed || 0 } : null;
        })(),
        // Per-skill damage table for this run (the game's own meter):
        // [{name,color,damage,share,dps}] cumulative since run start.
        // Logged per step for attribution; never scored on.
        dps: (() => {
          try { return typeof g.runTable === "function" ? g.runTable() : null; }
          catch { return null; }
        })(),
        gems: gemsOut,
        chests: chestsOut,
        // Ground essence drops (nearest 12): mid-wave they are worth a detour
        // in Siege, where a death before the clear loses them. In-flight
        // drops are already vacuumed to the hero, so they are excluded.
        essenceDrops: essRaw.length
          ? essRaw
              .filter((o) => !o.dead && !o.flight && o.kind === 'item'
                         && o.item && o.item.type === 'essence')
              .map((o) => { const dx = o.x - p.x, dy = o.y - p.y; return { o, d2: dx * dx + dy * dy }; })
              .sort((a, b) => a.d2 - b.d2)
              .slice(0, 12)
              .map(({ o }) => ({ x: o.x, y: o.y, name: o.item.name || null }))
          : [],
        // Standing scenery shrines (buffs), nearest first. Guarded: the
        // scenery shape is internal, and a throw here would blank live tiles.
        shrines: (() => {
          try {
            const all = (g.scenery?.shrines?.standing || w.shrines || []);
            if (!Array.isArray(all) || !all.length) return [];
            const out = [];
            for (const o of all) {
              const x = o.x ?? o.spot?.x, y = o.y ?? o.spot?.y;
              if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
              const dx = x - p.x, dy = y - p.y;
              out.push({ x, y, kind: o.kind || o.type || o.id || null, d2: dx * dx + dy * dy });
            }
            out.sort((a, b) => a.d2 - b.d2);
            return out.slice(0, 12).map(({ x, y, kind }) => ({ x, y, kind }));
          } catch { return []; }
        })(),
        obstacles: (() => {
          try {
            const list = g.scenery && Array.isArray(g.scenery.obstacles) ? g.scenery.obstacles : null;
            if (!list || !list.length) return [];
            const near = [];
            for (const o of list) {
              const r = o && o.kind && Number(o.kind.block);
              if (!Number.isFinite(r) || r <= 0) continue;
              const dx = o.x - p.x, dy = o.y - p.y;
              const d2 = dx * dx + dy * dy;
              if (d2 <= 129600) near.push({ x: Math.round(o.x * 10) / 10, y: Math.round(o.y * 10) / 10, r, d2 });
            }
            near.sort((a, b) => a.d2 - b.d2);
            return near.slice(0, 24).map(({ x, y, r }) => ({ x, y, r }));
          } catch { return []; }
        })(),
        wallMask: (() => {
          try {
            if (!w.walls || typeof w.walls.nearestOpen !== 'function') return 0;
            let mask = 0;
            for (let j = 0; j < 24; j++) {
              const a = (j * Math.PI * 2) / 24;
              const ca = Math.cos(a), sa = Math.sin(a);
              let hit = false;
              for (const dist of [60, 110]) {
                const rx = p.x + ca * dist, ry = p.y + sa * dist;
                const op = w.walls.nearestOpen(rx, ry);
                if (op && Math.hypot(op.x - rx, op.y - ry) > 12) { hit = true; break; }
              }
              if (hit) mask |= (1 << j);
            }
            return mask;
          } catch { return 0; }
        })(),
        // All 4 essences always reported in fixed order, zeros included, so
        // a depleted stack reads as 0 rather than vanishing from the panel.
        essences: ['Burning Essence of Terror', 'Charged Essence of Hatred',
                   'Festering Essence of Destruction', "Larzuk's Essence"]
          .map((base) => {
            const stacks = ((g.save && g.save.essences) || [])
              .filter((e) => e && e.base === base);
            const held = stacks.reduce((sum, e) => sum + (Number.isFinite(e.count) ? e.count : 0), 0);
            const room = stacks.some((e) => (Number.isFinite(e.count) ? e.count : 1) < 99);
            return { base, count: held, room };
          }),
        // Pandemonium key counts from the save's key registry (pk1 Terror,
        // pk2 Hate, pk3 Destruction); all three always reported, zeros too,
        // so a missing type is visible at a glance.
        keys: [['pk1', 'Key of Terror'], ['pk2', 'Key of Hate'],
               ['pk3', 'Key of Destruction']]
          .map(([code, base]) => {
            const held = ((g.save || {}).pandemonium || {})[code];
            return { base, count: Array.isArray(held) ? held.length : 0 };
          }),
        gold: (g.save && g.save.gold) ?? null,
        // Charsi's permanent ranks bought with banked gold: save.ranks holds
        // counts up to each rank's maximum, save.extraRanks the past-maximum
        // extras. All ranks reported (zeros too) with their maximum, so owned
        // vs missing/at-max reads at a glance.
        ranks: [['strength', 'Strength', 10], ['dexterity', 'Dexterity', 10],
                ['vitality', 'Vitality', 10], ['energy', 'Energy', 10],
                ['goldFind', 'Gold Find', 10], ['magicFind', 'Magic Find', 10],
                ['damageReduced', 'Damage Reduced', 5],
                ['replenish', 'Replenish Life', 5],
                ['rerolls', 'Reroll', 3], ['skips', 'Skip', 3],
                ['banishes', 'Banish', 3], ['resurrect', 'Resurrect', 2],
                ['frw', 'Faster Run/Walk', 5], ['fcr', 'Faster Cast Rate', 5],
                ['sellPrice', 'Sell Price', 5], ['potions', 'Potion Healing', 5],
                ['experience', 'Experience', 5],
                ['firePierce', 'Fire Pierce', 5], ['coldPierce', 'Cold Pierce', 5],
                ['lightningPierce', 'Lightning Pierce', 5],
                ['poisonPierce', 'Poison Pierce', 5],
                ['physicalPierce', 'Physical Pierce', 5],
                ['mercLife', 'Mercenary Life', 5],
                ['mercResist', 'Mercenary Resistances', 5],
                ['mercDefense', 'Mercenary Defense', 5]]
          .map(([code, base, maxRank]) => {
            const held = ((g.save || {}).ranks || {})[code];
            const extra = ((g.save || {}).extraRanks || {})[code];
            return { base, count: Number.isFinite(held) ? held : 0,
                     extra: Number.isFinite(extra) ? extra : 0, max: maxRank };
          }),
        backpack: (() => {
          const bag = (((g.save || {}).inventoryByClass || {})[p.cls] || []);
          return (Array.isArray(bag) ? bag : [])
            .filter((it) => it && it.id)
            .map((it) => ({ id: it.id, name: it.name || it.base || it.id,
                           base: it.base || null,
                           type: it.type || null, rarity: it.rarity || null }));
        })(),
        hostiles: (() => {
          const kept = [];
          for (const m of (w.hostiles || [])) {
            if (m.dead) continue;
            const dx = p.x - m.x, dy = p.y - m.y;
            const d = Math.hypot(dx, dy);
            const vx = m.vx || 0, vy = m.vy || 0;
            if (d < 95 || m.guided || (vx === 0 && vy === 0) || dx * vx + dy * vy >= 0) {
              kept.push({ m, d2: d * d });
            }
          }
          return kept
            .sort((a, b) => a.d2 - b.d2)
            .slice(0, 40)
            .map(({ m }) => ({
              x: m.x, y: m.y, vx: m.vx || 0, vy: m.vy || 0,
              radius: m.radius || 0,
              damage: m.damage || 0,
              effectDamage: (m.effectDamage || m.effect_damage || (m.effect && m.effect.damage) || 0),
              effectType: (m.effect && typeof m.effect.type === 'string') ? m.effect.type : (typeof m.effectType === 'string' ? m.effectType : null),
              magic: !!m.magic,
              guided: !!m.guided,
            }));
        })(),
        layer: { x: g.layer.position.x, y: g.layer.position.y },
        scale: g.scale,
        inventoryFullAt: g.lastInventoryFull && g.lastInventoryFull.world === w
          ? g.lastInventoryFull.at : null,
        view: { w: r.width, h: r.height, left: r.left, top: r.top },
        classes: [...document.body.classList],
      };
    })()`;

export const ADVANCE_EXPR = `(() => {
      const g = globalThis.__d2game;
      if (!g) return { attached: false };
      const w = g.world || {}, c = g.clearing || null;
      const hero = g.hero || {};
      const pending = Array.isArray(hero.pendingChests) ? hero.pendingChests.length : 0;
      if (!c) return { attached: true, clearing: false, state: g.state, act: w.act,
                       time: w.time, pending };
      let exits = null;
      if (c.exits) {
        exits = {
          ways: Array.isArray(c.ways) ? c.ways.slice() : [],
          portals: (c.exits.portals || []).map((p, i) => ({ index: i, x: p.x, y: p.y })),
          labels: (c.exits.labels || []).map((l, i) => ({
            index: i, x: l.x, y: l.y, width: l.width, height: l.height,
            text: typeof l.text === 'string' ? l.text : '',
          })),
        };
      }
      return {
        attached: true, clearing: true, state: g.state, act: w.act, time: w.time,
        at: c.at,
        portal: c.portal ? { x: c.portal.x, y: c.portal.y } : null,
        portalAge: c.portal ? +(w.time - c.portalAt).toFixed(2) : null,
        age: c.portalAt ? +(w.time - c.portalAt).toFixed(2) : null,
        exits, pending, chest: !!c.chest,
        smith: c.smith && Number.isFinite(c.smith.x) && Number.isFinite(c.smith.y)
          ? { x: c.smith.x, y: c.smith.y } : null,
        terror: !!w.terror, siege: !!w.siege, craft: !!w.craft,
        craftWon: !!(w.craft && w.craft.won),
        siegeDoors: Array.isArray(c.siege) ? c.siege.map((d, i) => ({
          index: i + 1, act: d.act, cow: !!d.cow,
          thief: d.thief !== undefined, leg: !!d.leg,
        })) : null,
      };
    })()`;

export const EXIT_ARMED_EXPR = `(() => { const g = globalThis.__d2game; return g && g.exitArmed ? g.exitArmed.index : null; })()`;

export const CHARACTER_EXPR = `(() => {
  const g = globalThis.__d2game;
  if (!g) return { attached: false };
  const p = (g.world && g.world.player) || {};
  const save = g.save || {};
  const cls = p.cls || (g.kit && g.kit.id) || null;
  const hero = g.hero || {};
  const build = hero.build || {};
  const kept = ((((save.heroes || {})[cls] || {}).kept || {}).build) || {};
  const has = (v) => Array.isArray(v) ? v.length > 0 : !!(v && Object.keys(v).length);
  const live = has(build.skills) || has(build.passives) ? build : kept;
  const skillMods = p.skillMods || {};
  const skills = (live.skills || []).map((s) => ({ id: s.id, level: s.level || 0,
                                                  mod: skillMods[s.id] || null }));
  const rawPassives = live.passives || [];
  const keptPassives = kept.passives || {};
  const passives = Array.isArray(rawPassives)
    ? rawPassives.map((id) => ({ id, level: typeof keptPassives[id] === 'number' ? keptPassives[id] : null }))
    : Object.entries(rawPassives).map(([id, level]) => ({ id, level }));
  const equipped = {};
  const equippedDetail = {};
  const forgeOf = (it) => {
    const f = (it && it.forge) || {};
    return { total: Object.values(f.t || {}).reduce((a, b) => a + (Number(b) || 0), 0),
             hf: !!f.hf, g: !!f.g, up: f.up || 0 };
  };
  const worn = (save.equippedByClass || {})[cls] || {};
  for (const [slot, item] of Object.entries(worn)) {
    equipped[slot] = item ? (item.name || item.base || null) : null;
    equippedDetail[slot] = item ? {
      id: item.id || null, name: item.name || item.base || null,
      rarity: item.rarity || null, base: item.base || null, forge: forgeOf(item),
    } : null;
  }
  const gearHeldList = (g.world && Array.isArray(g.world.gearHeld)) ? g.world.gearHeld : [];
  const restedGear = new Set(Array.isArray(p.restedGear) ? p.restedGear : []);
  const gearHeldLevel = (id) => {
    const s = gearHeldList.find((entry) => entry && entry.id === id);
    if (s && Number.isFinite(s.level)) return Math.trunc(s.level);
    if (s && Number.isFinite(s.lvl)) return Math.trunc(s.lvl);
    return null;
  };
  const gearSkills = [];
  const gearSeen = new Set();
  const kindById = {};
  const addGearSkill = (id, kind, trigger, level) => {
    if (!id || restedGear.has(id)) return;
    const dedupKey = kind + '|' + id + '|' + (trigger || '');
    if (gearSeen.has(dedupKey)) return;
    gearSeen.add(dedupKey);
    gearSkills.push({ id, kind, trigger: trigger || null,
                      level: Number.isFinite(level) ? Math.trunc(level) : null,
                      morphable: false });
  };
  const rawGearSkills = (p.gearSkills && typeof p.gearSkills === 'object'
                         && !Array.isArray(p.gearSkills)) ? p.gearSkills : {};
  for (const [key, value] of Object.entries(rawGearSkills)) {
    const parts = String(key).split(':');
    const kind = parts[0];
    if (!['proc', 'charge', 'aura', 'oskill', 'own'].includes(kind)) continue;
    let id = null, trigger = null, suffix = undefined;
    if (kind === 'proc') { trigger = parts[1] || null; id = parts[2] || null; suffix = parts[3]; }
    else { id = parts[1] || null; suffix = parts[2]; }
    if (!id) continue;
    if (!(id in kindById)) kindById[id] = { kind, trigger };
    const num = Number(value);
    if (!Number.isFinite(num) || num <= 0) continue;
    if (restedGear.has(id)) continue;
    const suffixNum = (suffix !== undefined && suffix !== '') ? Number(suffix) : NaN;
    const level = Number.isFinite(suffixNum) ? suffixNum
      : (Number.isFinite(num) ? num : gearHeldLevel(id));
    addGearSkill(id, kind, trigger, level);
  }
  const rawSkillLevels = (p.skillLevels && typeof p.skillLevels === 'object'
                          && !Array.isArray(p.skillLevels)) ? p.skillLevels : {};
  const skillLevelIds = new Set(Object.keys(rawSkillLevels));
  for (const [id, value] of Object.entries(rawSkillLevels)) {
    if (!id || restedGear.has(id)) continue;
    const num = Number(value);
    if (!Number.isFinite(num) || num <= 0) continue;
    addGearSkill(id, 'own', null, num);
  }
  const presentGearIds = new Set(gearSkills.map((entry) => entry.id));
  for (const s of gearHeldList) {
    if (!s || !s.id || restedGear.has(s.id) || presentGearIds.has(s.id)) continue;
    const known = kindById[s.id];
    const kind = known ? known.kind : (skillLevelIds.has(s.id) ? 'own' : 'oskill');
    const trigger = (known && known.kind === 'proc') ? known.trigger : null;
    const level = Number.isFinite(s.level) ? s.level
      : (Number.isFinite(s.lvl) ? s.lvl : null);
    addGearSkill(s.id, kind, trigger, level);
  }
  const merc = (() => {
    try {
      const mercCls = cls || (g.kit && g.kit.id) || null;
      const mercSave = (save.mercs && mercCls) ? save.mercs[mercCls] : null;
      const mercType = mercSave ? mercSave.active : null;
      if (!mercType) return null;
      const hiredAll = (mercSave.hired && typeof mercSave.hired === 'object')
        ? mercSave.hired : {};
      const hired = hiredAll[mercType];
      if (!hired || typeof hired !== 'object') return null;
      const picks = Array.isArray(hired.picks)
        ? hired.picks.filter((x) => typeof x === 'string') : [];
      const mercGearSkills = [];
      const mercSeen = new Set();
      const addMercGearSkill = (id, kind, trigger, level) => {
        if (!id) return;
        const dedupKey = kind + '|' + id + '|' + (trigger || '');
        if (mercSeen.has(dedupKey)) return;
        mercSeen.add(dedupKey);
        mercGearSkills.push({ id, kind, trigger: trigger || null,
                              level: Number.isFinite(level) ? Math.trunc(level) : null,
                              morphable: false });
      };
      const parseMercKey = (key, fallbackLevel) => {
        const parts = String(key).split(':');
        const kind = parts[0];
        if (!['proc', 'charge', 'aura', 'oskill', 'own'].includes(kind)) return;
        let id = null, trigger = null, suffix = undefined;
        if (kind === 'proc') { trigger = parts[1] || null; id = parts[2] || null; suffix = parts[3]; }
        else { id = parts[1] || null; suffix = parts[2]; }
        if (!id) return;
        const suffixNum = (suffix !== undefined && suffix !== '') ? Number(suffix) : NaN;
        const fb = Number(fallbackLevel);
        const level = Number.isFinite(suffixNum) ? suffixNum
          : (Number.isFinite(fb) ? fb : null);
        addMercGearSkill(id, kind, trigger, level);
      };
      const mercWorn = (hired.worn && typeof hired.worn === 'object'
                        && !Array.isArray(hired.worn)) ? hired.worn : {};
      for (const item of Object.values(mercWorn)) {
        if (!item || typeof item !== 'object') continue;
        const addEntry = (entry) => {
          if (typeof entry === 'string') { parseMercKey(entry, null); return; }
          if (entry && typeof entry === 'object' && typeof entry.stat === 'string') {
            parseMercKey(entry.stat, entry.value);
          }
        };
        if (Array.isArray(item.mods)) for (const e of item.mods) addEntry(e);
        if (Array.isArray(item.s)) for (const e of item.s) addEntry(e);
        if (Array.isArray(item.m)) for (const e of item.m) addEntry(e);
      }
      const liveMercGear = (g.world && g.world.merc && g.world.merc.player
                            && g.world.merc.player.gearSkills
                            && typeof g.world.merc.player.gearSkills === 'object'
                            && !Array.isArray(g.world.merc.player.gearSkills))
        ? g.world.merc.player.gearSkills : {};
      for (const [key, value] of Object.entries(liveMercGear)) {
        parseMercKey(key, value);
      }
      const liveAuraLevels = {};
      for (const [key, value] of Object.entries(liveMercGear)) {
        const parts = String(key).split(':');
        if (parts[0] !== 'aura' || !parts[1]) continue;
        const suffixNum = (parts[2] !== undefined && parts[2] !== '') ? Number(parts[2]) : NaN;
        const num = Number(value);
        const lvl = Number.isFinite(suffixNum) ? suffixNum
          : (Number.isFinite(num) ? num : null);
        if (lvl !== null && lvl > 0) liveAuraLevels[parts[1]] = lvl;
      }
      const knownAuras = new Set(['prayer', 'defiance', 'blessedAim', 'thorns',
        'holyFreeze', 'might', 'conviction', 'fanaticism', 'meditation',
        'concentration', 'holyShock', 'redemption', 'cleansing', 'salvation',
        'vigor', 'sanctuary']);
      const auras = {};
      for (const pick of picks) if (knownAuras.has(pick)) auras[pick] = 1;
      for (const entry of mercGearSkills) {
        if (entry.kind !== 'aura') continue;
        const lvl = (Number.isFinite(entry.level) && entry.level > 0)
          ? entry.level
          : (liveAuraLevels[entry.id] ?? 1);
        auras[entry.id] = lvl;
      }
      return { type: mercType, picks, auras, gearSkills: mercGearSkills };
    } catch { return null; }
  })();
  const resist = p.resist || {};
  return {
    attached: true, cls, level: hero.level || p.level || 0,
    attributes: live.attributes || build.attributes || null,
    skills, passives, equipped, equippedDetail, gearSkills, merc,
    trees: Array.isArray(live.trees) ? live.trees : null,
    slots: (typeof live.slots === 'number' ? live.slots : null),
    mods: [...new Set(Object.values(skillMods))],
    stats: {
      ias: p.ias ?? null, fcr: p.fcr ?? null, frw: p.frw ?? null,
      magicFind: p.magicFind ?? null, goldGain: p.goldGain ?? null,
      defense: p.defense ?? null, block: p.block ?? null, allSkills: p.allSkills ?? null,
      life: p.life ?? null, maxLife: p.maxLife ?? null,
      resist: { fire: resist.fire ?? null, cold: resist.cold ?? null,
                lightning: resist.lightning ?? null, poison: resist.poison ?? null },
    },
  };
})()`;
