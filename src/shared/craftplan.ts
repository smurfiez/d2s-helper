// Craft forecasting and planning: a TypeScript port of bot/craftsim.py and
// the best-first engine in bot/craftsearch.py from the d2 repo.
//
// The game math here is a port, never a re-derivation: offer RNG streams,
// pool selection, tier rolls, handicaps and line rendering all come from the
// reference implementation, and the checked-in fixtures (craft-vectors.json,
// craftdata.json) are the conformance vectors.
//
// Pure functions only: no game access, no filesystem, no save writes. The bun
// side (src/bun/craft.ts) feeds it live state and executes its picks.

import { h1Stream, weightedSample } from "./craftsim";

// -- data shapes ------------------------------------------------------------

/** The craftdata.json dump (see tools/export_lite_fixtures.py in the d2 repo). */
export type CraftData = Record<string, any>;

export type CraftStat = {
	stat: string;
	min: number;
	max: number;
	param?: number;
	level?: [number, number];
};

export type CraftEntry = {
	key: string;
	kind?: string;
	group: string;
	stats?: CraftStat[];
};

export type Handicap = {
	id: string;
	tier: number;
	kind?: string;
	picks?: string[];
};

/** One raw offer card: a pool key, its tier and the handicap roll. */
export type CraftCard = { line: string; tier: number; handicap: Handicap | null };

/** The simulated craft state (mirrors craftsim.new_state). */
export type CraftState = {
	cls: string;
	seed: number;
	magicFind: number;
	before: boolean;
	edition: number;
	picks: CraftCard[];
	deals: number;
	offer: CraftCard[] | null;
	left: boolean;
	spent: { hatred: number; destruction: number };
};

/** A step the game's craftStep action accepts. */
export type CraftStep =
	| { kind: "pick"; card: number }
	| { kind: "reroll" }
	| { kind: "raise"; card: number }
	| { kind: "leave" };

// -- small helpers ----------------------------------------------------------

const JEWELLERY: ReadonlySet<string> = new Set(["Ring", "Amulet"]);
const ELEMENTS = ["fire", "cold", "lightning", "poison", "magic", "physical"];
const SOCKETS_BY_TIER: Record<number, (number | null)[]> = {
	6: [2, 3, 5, 6],
	5: [1, 2, 4, 5],
	4: [1, 2, 3, 4],
	3: [null, 1, 2, 3],
	2: [null, null, 1, 2],
	1: [null, null, null, 1],
};
export const RAISE_COSTS = [1, 2, 3] as const;

const jsRound = (x: number): number => Math.floor(x + 0.5);

const popcount = (n: number): number => {
	let v = n >>> 0;
	v = v - ((v >>> 1) & 0x55555555);
	v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
	return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
};

function isRecord(value: unknown): value is Record<string, any> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asArray<T = any>(value: unknown): T[] {
	return Array.isArray(value) ? (value as T[]) : [];
}

// -- per-class wave-1 base pools ---------------------------------------------
// The craftdata export carries affix pools and base combos but not the
// per-class wave-1 lists, so this table is copied verbatim from the reference
// implementation's game data (CRAFT_BASES_BY_CLASS in bot/cockpit.py). It is
// data, not a formula; the offer itself is still the ported RNG.

export const CRAFT_BASES_BY_CLASS: Record<string, string[]> = {
	amazon: [
		"War Spear", "Fuscina", "War Fork", "Yari",
		"Lance", "Edge Bow", "Razor Bow", "Cedar Bow",
		"Double Bow", "Short Siege Bow", "Large Siege Bow", "Rune Bow",
		"Gothic Bow", "Arbalest", "Siege Crossbow", "Ballista",
		"Chu-Ko-Nu", "War Hat", "Sallet", "Casque",
		"Basinet", "Winged Helm", "Grand Crown", "Death Mask",
		"Ghost Armor", "Serpentskin Armor", "Demonhide Armor", "Trellised Armor",
		"Linked Mail", "Tigulated Mail", "Mesh Armor", "Cuirass",
		"Russet Armor", "Templar Coat", "Sharktooth Armor", "Embossed Plate",
		"Chaos Armor", "Ornate Plate", "Mage Plate", "Defender",
		"Round Shield", "Scutum", "Dragon Shield", "Pavise",
		"Ancient Shield", "Demonhide Gloves", "Sharkskin Gloves", "Heavy Bracers",
		"Battle Gauntlets", "War Gauntlets", "Demonhide Boots", "Sharkskin Boots",
		"Mesh Boots", "Battle Boots", "War Boots", "Demonhide Sash",
		"Sharkskin Belt", "Mesh Belt", "Battle Belt", "War Belt",
		"Grim Helm", "Grim Shield", "Barbed Shield", "War Javelin",
		"Great Pilum", "Simbilan", "Spiculum", "Harpoon",
		"Tiara", "Jo Staff", "Quarterstaff", "Cedar Staff",
		"Gothic Staff", "Rune Staff", "Ashwood Bow", "Ceremonial Bow",
		"Ceremonial Spear", "Ceremonial Pike", "Ceremonial Javelin", "Ring",
		"Amulet", "Arrows", "Bolts",
	],
	assassin: [
		"War Hat", "Sallet", "Casque", "Basinet",
		"Winged Helm", "Grand Crown", "Death Mask", "Ghost Armor",
		"Serpentskin Armor", "Demonhide Armor", "Trellised Armor", "Linked Mail",
		"Tigulated Mail", "Mesh Armor", "Cuirass", "Russet Armor",
		"Templar Coat", "Sharktooth Armor", "Embossed Plate", "Chaos Armor",
		"Ornate Plate", "Mage Plate", "Defender", "Round Shield",
		"Scutum", "Dragon Shield", "Pavise", "Ancient Shield",
		"Demonhide Gloves", "Sharkskin Gloves", "Heavy Bracers", "Battle Gauntlets",
		"War Gauntlets", "Demonhide Boots", "Sharkskin Boots", "Mesh Boots",
		"Battle Boots", "War Boots", "Demonhide Sash", "Sharkskin Belt",
		"Mesh Belt", "Battle Belt", "War Belt", "Grim Helm",
		"Grim Shield", "Barbed Shield", "Quhab", "Wrist Spike",
		"Fascia", "Hand Scythe", "Greater Claws", "Greater Talons",
		"Scissors Quhab", "Tiara", "Jo Staff", "Quarterstaff",
		"Cedar Staff", "Gothic Staff", "Rune Staff", "Ring",
		"Amulet",
	],
	barbarian: [
		"Hatchet", "Cleaver", "Twin Axe", "Crowbill",
		"Naga", "Military Axe", "Bearded Axe", "Tabar",
		"Gothic Axe", "Ancient Axe", "Gladius", "Cutlass",
		"Shamshir", "Tulwar", "Dimensional Blade", "Battle Sword",
		"Rune Sword", "Ancient Sword", "Espandon", "Dacian Falx",
		"Tusk Sword", "Gothic Sword", "Zweihander", "Executioner Sword",
		"War Spear", "Fuscina", "War Fork", "Yari",
		"Lance", "Lochaber Axe", "Bill", "Battle Scythe",
		"Partizan", "Bec-de-Corbin", "Grim Scythe", "War Hat",
		"Sallet", "Casque", "Basinet", "Winged Helm",
		"Grand Crown", "Death Mask", "Ghost Armor", "Serpentskin Armor",
		"Demonhide Armor", "Trellised Armor", "Linked Mail", "Tigulated Mail",
		"Mesh Armor", "Cuirass", "Russet Armor", "Templar Coat",
		"Sharktooth Armor", "Embossed Plate", "Chaos Armor", "Ornate Plate",
		"Mage Plate", "Defender", "Round Shield", "Scutum",
		"Dragon Shield", "Pavise", "Ancient Shield", "Demonhide Gloves",
		"Sharkskin Gloves", "Heavy Bracers", "Battle Gauntlets", "War Gauntlets",
		"Demonhide Boots", "Sharkskin Boots", "Mesh Boots", "Battle Boots",
		"War Boots", "Demonhide Sash", "Sharkskin Belt", "Mesh Belt",
		"Battle Belt", "War Belt", "Grim Helm", "Grim Shield",
		"Barbed Shield", "Francisca", "Hurlbat", "Tiara",
		"Jo Staff", "Quarterstaff", "Cedar Staff", "Gothic Staff",
		"Rune Staff", "Jawbone Visor", "Lion Helm", "Rage Mask",
		"Savage Helmet", "Slayer Guard", "Ring", "Amulet",
	],
	druid: [
		"Cudgel", "Barbed Club", "Flanged Mace", "Jagged Star",
		"Knout", "Battle Hammer", "War Club", "Martel de Fer",
		"War Hat", "Sallet", "Casque", "Basinet",
		"Winged Helm", "Grand Crown", "Death Mask", "Ghost Armor",
		"Serpentskin Armor", "Demonhide Armor", "Trellised Armor", "Linked Mail",
		"Tigulated Mail", "Mesh Armor", "Cuirass", "Russet Armor",
		"Templar Coat", "Sharktooth Armor", "Embossed Plate", "Chaos Armor",
		"Ornate Plate", "Mage Plate", "Defender", "Round Shield",
		"Scutum", "Dragon Shield", "Pavise", "Ancient Shield",
		"Demonhide Gloves", "Sharkskin Gloves", "Heavy Bracers", "Battle Gauntlets",
		"War Gauntlets", "Demonhide Boots", "Sharkskin Boots", "Mesh Boots",
		"Battle Boots", "War Boots", "Demonhide Sash", "Sharkskin Belt",
		"Mesh Belt", "Battle Belt", "War Belt", "Grim Helm",
		"Grim Shield", "Barbed Shield", "Tiara", "Jo Staff",
		"Quarterstaff", "Cedar Staff", "Gothic Staff", "Rune Staff",
		"Alpha Helm", "Griffon Headdress", "Hunter's Guise", "Sacred Feathers",
		"Totemic Mask", "Ring", "Amulet",
	],
	necromancer: [
		"Poignard", "Rondel", "Cinquedeas", "Stiletto",
		"War Hat", "Sallet", "Casque", "Basinet",
		"Winged Helm", "Grand Crown", "Death Mask", "Ghost Armor",
		"Serpentskin Armor", "Demonhide Armor", "Trellised Armor", "Linked Mail",
		"Tigulated Mail", "Mesh Armor", "Cuirass", "Russet Armor",
		"Templar Coat", "Sharktooth Armor", "Embossed Plate", "Chaos Armor",
		"Ornate Plate", "Mage Plate", "Defender", "Round Shield",
		"Scutum", "Dragon Shield", "Pavise", "Ancient Shield",
		"Demonhide Gloves", "Sharkskin Gloves", "Heavy Bracers", "Battle Gauntlets",
		"War Gauntlets", "Demonhide Boots", "Sharkskin Boots", "Mesh Boots",
		"Battle Boots", "War Boots", "Demonhide Sash", "Sharkskin Belt",
		"Mesh Belt", "Battle Belt", "War Belt", "Grim Helm",
		"Grim Shield", "Barbed Shield", "Battle Dart", "War Dart",
		"Tiara", "Jo Staff", "Quarterstaff", "Cedar Staff",
		"Gothic Staff", "Rune Staff", "Burnt Wand", "Petrified Wand",
		"Tomb Wand", "Grave Wand", "Mummified Trophy", "Fetish Trophy",
		"Sexton Trophy", "Cantor Trophy", "Hierophant Trophy", "Ring",
		"Amulet",
	],
	paladin: [
		"Cudgel", "Barbed Club", "Flanged Mace", "Jagged Star",
		"Knout", "Battle Hammer", "War Club", "Martel de Fer",
		"War Hat", "Sallet", "Casque", "Basinet",
		"Winged Helm", "Grand Crown", "Death Mask", "Ghost Armor",
		"Serpentskin Armor", "Demonhide Armor", "Trellised Armor", "Linked Mail",
		"Tigulated Mail", "Mesh Armor", "Cuirass", "Russet Armor",
		"Templar Coat", "Sharktooth Armor", "Embossed Plate", "Chaos Armor",
		"Ornate Plate", "Mage Plate", "Defender", "Round Shield",
		"Scutum", "Dragon Shield", "Pavise", "Ancient Shield",
		"Demonhide Gloves", "Sharkskin Gloves", "Heavy Bracers", "Battle Gauntlets",
		"War Gauntlets", "Demonhide Boots", "Sharkskin Boots", "Mesh Boots",
		"Battle Boots", "War Boots", "Demonhide Sash", "Sharkskin Belt",
		"Mesh Belt", "Battle Belt", "War Belt", "Grim Helm",
		"Grim Shield", "Barbed Shield", "Tiara", "Jo Staff",
		"Quarterstaff", "Cedar Staff", "Gothic Staff", "Rune Staff",
		"Rune Scepter", "Holy Water Sprinkler", "Divine Scepter", "Akaran Targe",
		"Akaran Rondache", "Protector Shield", "Gilded Shield", "Royal Shield",
		"Ring", "Amulet",
	],
	sorceress: [
		"War Hat", "Sallet", "Casque", "Basinet",
		"Winged Helm", "Grand Crown", "Death Mask", "Ghost Armor",
		"Serpentskin Armor", "Demonhide Armor", "Trellised Armor", "Linked Mail",
		"Tigulated Mail", "Mesh Armor", "Cuirass", "Russet Armor",
		"Templar Coat", "Sharktooth Armor", "Embossed Plate", "Chaos Armor",
		"Ornate Plate", "Mage Plate", "Defender", "Round Shield",
		"Scutum", "Dragon Shield", "Pavise", "Ancient Shield",
		"Demonhide Gloves", "Sharkskin Gloves", "Heavy Bracers", "Battle Gauntlets",
		"War Gauntlets", "Demonhide Boots", "Sharkskin Boots", "Mesh Boots",
		"Battle Boots", "War Boots", "Demonhide Sash", "Sharkskin Belt",
		"Mesh Belt", "Battle Belt", "War Belt", "Grim Helm",
		"Grim Shield", "Barbed Shield", "Tiara", "Glowing Orb",
		"Crystalline Globe", "Cloudy Sphere", "Sparkling Ball", "Swirling Crystal",
		"Jo Staff", "Quarterstaff", "Cedar Staff", "Gothic Staff",
		"Rune Staff", "Ring", "Amulet",
	],
	warlock: [
		"Gladius", "Cutlass", "Shamshir", "Tulwar",
		"Dimensional Blade", "Battle Sword", "Rune Sword", "Ancient Sword",
		"Espandon", "Dacian Falx", "Tusk Sword", "Gothic Sword",
		"Zweihander", "Executioner Sword", "Poignard", "Rondel",
		"Cinquedeas", "Stiletto", "War Hat", "Sallet",
		"Casque", "Basinet", "Winged Helm", "Grand Crown",
		"Death Mask", "Ghost Armor", "Serpentskin Armor", "Demonhide Armor",
		"Trellised Armor", "Linked Mail", "Tigulated Mail", "Mesh Armor",
		"Cuirass", "Russet Armor", "Templar Coat", "Sharktooth Armor",
		"Embossed Plate", "Chaos Armor", "Ornate Plate", "Mage Plate",
		"Defender", "Round Shield", "Scutum", "Dragon Shield",
		"Pavise", "Ancient Shield", "Demonhide Gloves", "Sharkskin Gloves",
		"Heavy Bracers", "Battle Gauntlets", "War Gauntlets", "Demonhide Boots",
		"Sharkskin Boots", "Mesh Boots", "Battle Boots", "War Boots",
		"Demonhide Sash", "Sharkskin Belt", "Mesh Belt", "Battle Belt",
		"War Belt", "Grim Helm", "Grim Shield", "Barbed Shield",
		"Battle Dart", "War Dart", "Tiara", "Jo Staff",
		"Quarterstaff", "Cedar Staff", "Gothic Staff", "Rune Staff",
		"Burnt Text", "Dark Tome", "Dark Codex", "Possessed Compendium",
		"Possessed Grimoire", "Ring", "Amulet",
	],
};

/** The class's craftable bases in the game's order (cockpit.py's table). */
export function classBases(cls: string): string[] {
	return CRAFT_BASES_BY_CLASS[cls] ?? [];
}

/** Every class's bases, de-duplicated in class order ("any base" selects). */
export function allCraftBases(): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const bases of Object.values(CRAFT_BASES_BY_CLASS)) {
		for (const base of bases) {
			if (!seen.has(base)) {
				seen.add(base);
				out.push(base);
			}
		}
	}
	return out;
}

/** The classes, in the game's class-table order. */
export const CRAFT_CLASSES = [
	"amazon",
	"sorceress",
	"necromancer",
	"paladin",
	"barbarian",
	"druid",
	"assassin",
	"warlock",
] as const;

// -- pool selection and offer simulation ------------------------------------

/**
 * Bundle C1/k1 from the dumped pool table: the base+class+side pool for an
 * edition. edition 0 selects the legacy `|0` pools when present.
 */
export function poolFor(
	data: CraftData,
	base: string,
	cls: string,
	before = false,
	edition: number | null = 1,
): CraftEntry[] {
	const combos = isRecord(data["combos"]) ? data["combos"] : {};
	const pools = asArray<CraftEntry[]>(data["pools"]);
	const key = `${base}|${cls}|${before ? 1 : 0}`;
	let idx = combos[key];
	if (edition !== null && edition === 0) {
		const legacy = combos[`${key}|0`];
		if (legacy !== undefined) idx = legacy;
	}
	return idx !== undefined && idx !== null ? (pools[idx] ?? []) : [];
}

/** Bundle b1: group plus per-stat clash tags. */
export function clashKeys(entry: CraftEntry): string[] {
	const out = [entry.group];
	for (const stat of entry.stats ?? []) {
		out.push(`d:${stat.stat}|${stat.param === undefined ? "" : stat.param}`);
	}
	return out;
}

/** Bundle u1: stat value at a tier, or null when the tier cannot roll it. */
export function statValue(mn: number, mx: number, tier: number): number | null {
	const r = Math.min(mn, mx);
	const i = Math.max(mn, mx);
	const span = i - r + 1;
	const offset = Math.max(0, 4 - span);
	if (tier < offset) return null;
	if (span < 4) return r + (tier - offset);
	return Math.floor(r + ((i - r) * tier) / 3 + 0.5);
}

function eliteSockets(base: string, data: CraftData): number {
	let elite = base;
	for (const chain of asArray<string[]>(data["ri_chains"])) {
		if (chain.length > 1 && chain[1] === base) {
			elite = chain.length > 2 ? chain[2]! : base;
			break;
		}
	}
	const sockets = isRecord(data["sockets"]) ? data["sockets"][elite] : undefined;
	const list = asArray<number>(sockets);
	return Math.max(0, ...(list.length ? list : [0]));
}

/** Bundle f1: the socket count this base can roll at a tier, or null. */
export function socketsAt(base: string, tier: number, data: CraftData): number | null {
	const row = SOCKETS_BY_TIER[Math.min(6, eliteSockets(base, data))] ?? [null, null, null, null];
	return row[tier] ?? null;
}

/** Bundle FJe: the lowest tier whose stats can all roll. */
export function minTier(entry: CraftEntry, base: string, data: CraftData): number {
	for (let tier = 0; tier < 4; tier++) {
		if (entry.kind === "socket") {
			if (socketsAt(base, tier, data) !== null) return tier;
		} else if ((entry.stats ?? []).every((s) => statValue(s.min, s.max, tier) !== null)) {
			return tier;
		}
	}
	return 3;
}

/** Bundle v7: diminishing-returns magic-find bonus. */
export function magicFindBonus(magicFind: number, cap: number | null): number {
	const n = Math.max(0, magicFind);
	if (cap === null || n === 0) return Math.trunc(n);
	return Math.floor((n * cap) / (n + cap));
}

/** Bundle hJe/gJe: the magic-find-weighted tier roll. */
export function tierRoll(magicFind: number, rng: () => number, data: CraftData): number {
	const cap = isRecord(data["v7"]) ? (data["v7"]["unique"] ?? null) : null;
	const t = 1 + magicFindBonus(magicFind, cap) / 100;
	const raw = [50 / (t * t), 30, 15 * t, 5 * t];
	const total = raw[0]! + raw[1]! + raw[2]! + raw[3]!;
	let r = rng();
	for (let tier = 0; tier < raw.length; tier++) {
		const p = raw[tier]! / total;
		if (r < p) return tier;
		r -= p;
	}
	return 3;
}

/** Bundle A1: uniform sampling without replacement. */
export function sampleUniform<T>(pool: readonly T[], n: number, rng: () => number): T[] {
	const items = pool.slice();
	const out: T[] = [];
	while (out.length < n && items.length > 0) {
		out.push(items.splice(Math.min(items.length - 1, Math.trunc(rng() * items.length)), 1)[0]!);
	}
	return out;
}

/** Bundle zJe: the handicap roll for a tier (consumes RNG like the game). */
export function rollHandicap(tier: number, rng: () => number, data: CraftData): Handicap | null {
	const f1 = asArray<Record<string, any>>(data["f1"]);
	const candidates = f1.filter((f) => {
		const values = asArray<number | null>(f["values"]);
		return tier < values.length && values[tier] !== null;
	});
	if (candidates.length === 0) return null;
	const picked = candidates[Math.min(candidates.length - 1, Math.trunc(rng() * candidates.length))]!;
	const h: Handicap = { id: String(picked["id"]), tier };
	if (h.id === "damage") {
		h.kind = ELEMENTS[Math.min(ELEMENTS.length - 1, Math.trunc(rng() * ELEMENTS.length))];
	} else if (h.id === "eliteAffix") {
		h.picks = sampleUniform(asArray<string>(data["nue"]), 2, rng);
	} else if (h.id === "aura") {
		h.picks = sampleUniform(asArray<string>(data["pue"]), 2, rng);
	}
	return h;
}

/** Bundle L1: the base pool minus lines clashing with picks so far. */
export function availablePool(state: CraftState, data: CraftData): CraftEntry[] {
	const base = state.picks[0];
	if (!base) return [];
	const pool = poolFor(data, base.line, state.cls, state.before, state.edition);
	const byKey = new Map(pool.map((e) => [e.key, e]));
	const taken = new Set<string>();
	for (const pick of state.picks.slice(1)) {
		const entry = byKey.get(pick.line);
		if (entry) for (const c of clashKeys(entry)) taken.add(c);
	}
	return pool.filter((e) => !clashKeys(e).some((c) => taken.has(c)));
}

/**
 * Bundle R1: the offer for the current state (no deals mutation). Wave 1
 * draws from the class's base pool; later waves draw from the clash-filtered
 * item pool.
 */
export function offerFor(
	state: CraftState,
	data: CraftData,
	x1Pools: Record<string, string[]> = CRAFT_BASES_BY_CLASS,
): CraftCard[] {
	const rng = h1Stream(state.seed, state.picks.length, state.deals);
	if (state.picks.length === 0) {
		const pool = x1Pools[state.cls] ?? [];
		return weightedSample([...pool], (name) => (JEWELLERY.has(name) ? 1.5 : 1), 4, rng).map(
			(line) => ({ line, tier: 0, handicap: null }),
		);
	}
	const base = state.picks[0]!.line;
	const pool = availablePool(state, data);
	const byKey = new Map(pool.map((e) => [e.key, e]));
	const offer: CraftCard[] = [];
	for (const key of sampleUniform(pool.map((e) => e.key), 4, rng)) {
		const entry = byKey.get(key)!;
		const tier = Math.max(tierRoll(state.magicFind, rng, data), minTier(entry, base, data));
		offer.push({ line: key, tier, handicap: rollHandicap(tier, rng, data) });
	}
	return offer;
}

/** A fresh simulated craft state (craftsim.new_state). */
export function newCraftState(
	cls: string,
	seed: number,
	magicFind: number,
	before = false,
	edition = 1,
): CraftState {
	return {
		cls,
		seed: seed >>> 0,
		magicFind,
		before,
		edition,
		picks: [],
		deals: 0,
		offer: null,
		left: false,
		spent: { hatred: 0, destruction: 0 },
	};
}

export function craftDone(state: CraftState): boolean {
	return state.left || state.picks.length >= 7;
}

/** Bundle z1: generate the offer if none is pending (deals++). */
export function dealOffer(
	state: CraftState,
	data: CraftData,
	x1Pools: Record<string, string[]> = CRAFT_BASES_BY_CLASS,
): void {
	if (state.offer || craftDone(state)) return;
	state.offer = offerFor(state, data, x1Pools);
	state.deals += 1;
}

/**
 * Bundle B1: apply one craft step; returns an error string or null.
 * A pick resets deals to 0 - the next offer re-keys off picks alone.
 */
export function applyCraftStep(
	state: CraftState,
	step: CraftStep,
	data: CraftData,
	x1Pools: Record<string, string[]> = CRAFT_BASES_BY_CLASS,
	hatred = 1e18,
	destruction = 1e18,
): string | null {
	if (craftDone(state)) return "done";
	if (step.kind === "leave") {
		if (state.picks.length > 0) {
			state.left = true;
			state.offer = null;
			return null;
		}
		return "no_base";
	}
	const offer = state.offer;
	if (!offer || offer.length === 0) return "no_offer";
	if (step.kind === "reroll") {
		if (hatred - state.spent.hatred < 1) return "essence";
		state.spent.hatred += 1;
		state.offer = offerFor(state, data, x1Pools);
		state.deals += 1;
		return null;
	}
	const idx = step.card;
	if (!Number.isInteger(idx) || idx < 0 || idx >= offer.length) return "card";
	const card = offer[idx]!;
	if (step.kind === "raise") {
		if (!card.handicap) return "base";
		if (card.tier >= 3) return "top";
		const cost = RAISE_COSTS[card.tier] ?? 0;
		if (destruction - state.spent.destruction < cost) return "essence";
		state.spent.destruction += cost;
		const tier = card.tier + 1;
		offer[idx] = { ...card, tier, handicap: { ...card.handicap, tier } };
		return null;
	}
	state.picks.push(card);
	state.offer = null;
	state.deals = 0;
	return null;
}

// -- line rendering ---------------------------------------------------------
// Bundle E3/nqe/N1 ports: the chooser line text for a pool entry at a tier.
// Stat templates and tables come from the craftdata fixture.

const U4 = [
	"amazon",
	"sorceress",
	"necromancer",
	"paladin",
	"barbarian",
	"druid",
	"assassin",
	"warlock",
];
const T3 = [
	["mindamage", "maxdamage", "strModMinDamage", "strModMinDamageRange"],
	["firemindam", "firemaxdam", "strModFireDamage", "strModFireDamageRange"],
	["lightmindam", "lightmaxdam", "strModLightningDamage", "strModLightningDamageRange"],
	["magicmindam", "magicmaxdam", "strModMagicDamage", "strModMagicDamageRange"],
	["coldmindam", "coldmaxdam", "strModColdDamage", "strModColdDamageRange"],
];
const TQE: Record<number, string> = { 1: "Returned" };
const WARLOCK_CLASS = {
	code: "war",
	allSkills: "to Warlock Skill Levels",
	tabs: ["+%d to Demon Skills", "+%d to Eldritch Skills", "+%d to Chaos Skills"],
	only: "(Warlock Only)",
};

function classAt(data: CraftData, idx: number): Record<string, any> | null {
	if (!Number.isInteger(idx) || idx < 0) return null;
	const classes = asArray<Record<string, any>>(data["classes"]);
	if (idx < classes.length) return classes[idx]!;
	if (idx === 7) return WARLOCK_CLASS;
	return null;
}

/** Bundle C3: %d/%s/%% substitution; %+d adds a sign. */
function c3(template: string, ...args: (number | string)[]): string {
	let i = 0;
	return String(template).replace(/%(\+?)([ds%])/g, (_m, plus: string, kind: string) => {
		if (kind === "%") return "%";
		const a = args[i++] ?? 0;
		const s = typeof a === "string" ? a : String(a);
		return plus && typeof a === "number" && a >= 0 ? `+${s}` : s;
	});
}

const w3 = (a: number): string => (a >= 0 ? `+${a}` : `${a}`);

function u3(name: string): string {
	let s = String(name ?? "").replace(/[^A-Za-z ]/g, "");
	s = s.replace(/ (\w)/g, (m) => (m[1] ?? "").toUpperCase());
	return s ? s[0]!.toLowerCase() + s.slice(1) : s;
}

const y3 = (term: Record<string, any>): number =>
	term["param"] === undefined || term["param"] === null ? 0 : Number(term["param"]);

function skillOf(data: CraftData, term: Record<string, any>): Record<string, any> | null {
	const param = term["param"];
	if (param === undefined || param === null) return null;
	const skills = isRecord(data["skills"]) ? data["skills"] : {};
	return skills[String(param)] ?? null;
}

function l3(skill: Record<string, any> | null, data: CraftData): string | null {
	if (!skill) return null;
	const t = u3(skill["skill"] ?? "");
	return asArray<string>(data["zkeys"]).includes(t) ? t : null;
}

function ownSkill(skill: Record<string, any> | null, data: CraftData): string | null {
	if (!skill) return null;
	const t = u3(skill["skill"] ?? "");
	if (asArray<string>(data["bkeys"]).includes(t) || (t === "telekinesis" && skill["cls"] === "sor")) {
		return t;
	}
	return null;
}

function v3(skill: Record<string, any> | null, data: CraftData): string | null {
	const found = l3(skill, data);
	if (found !== null) return found;
	const own = ownSkill(skill, data);
	if (own && asArray<string>(data["ya"]).includes(own)) return own;
	const n = skill ? u3(skill["skill"] ?? "") : "";
	if (n && asArray<string>(data["ha"]).includes(n)) return n;
	return null;
}

function coolnote(text: string, skillId: string | null, data: CraftData): string {
	if (skillId && asArray<string>(data["pa"]).includes(skillId)) return `${text} (5s cooldown)`;
	return text;
}

function ma(skillId: string | null, value: number, data: CraftData): number {
	if (skillId && asArray<string>(data["pa"]).includes(skillId)) return Math.min(40, value);
	return value;
}

/** Bundle nqe: one stat term to display text (or null). */
function nqe(term: Record<string, any>, sdef: Record<string, any>, level: number, data: CraftData): string | null {
	const a = Number(term["value"]);
	const neg = sdef["neg"];
	const pos = sdef["pos"] ?? "";
	const label = a < 0 && neg ? String(neg) : String(pos);
	const val = sdef["val"];

	const s = (rendered: string): string => {
		if (val === 0) return label;
		if (val === 1) return `${rendered} ${label}`;
		return `${label} ${rendered}`;
	};

	const shift = sdef["shift"] === undefined || sdef["shift"] === null ? 3 : Number(sdef["shift"]);
	const scaled = Math.floor((a * level) / 2 ** shift);
	const skill = skillOf(data, term);
	let skillCls: string | null = null;
	if (skill && skill["cls"]) {
		const classes = asArray<Record<string, any>>(data["classes"]);
		for (let i = 0; i < classes.length; i++) {
			if (classes[i]!["code"] === skill["cls"]) {
				skillCls = U4[i] ?? null;
				break;
			}
		}
	}

	const only = (clsName: string | null): string => {
		if (!clsName || !U4.includes(clsName)) return "";
		const entry = classAt(data, U4.indexOf(clsName));
		return entry ? String(entry["only"] ?? "") : "";
	};

	switch (sdef["func"]) {
		case 1:
			return s(w3(a));
		case 2:
			return s(`${a}%`);
		case 3:
			return s(`${a}`);
		case 4:
			return s(`${w3(a)}%`);
		case 5:
			return s(`${Math.floor((a * 100) / 128)}%`);
		case 6:
			return `${s(w3(scaled))} ${sdef["str2"] ?? ""}`;
		case 7:
			return `${s(`${scaled}%`)} ${sdef["str2"] ?? ""}`;
		case 8:
			return `${s(`${w3(scaled)}%`)} ${sdef["str2"] ?? ""}`;
		case 9:
			return `${s(`${scaled}`)} ${sdef["str2"] ?? ""}`;
		case 11:
			return a > 0 ? c3(label, 1, Math.floor(100 / a)) : null;
		case 12:
			return a > 1 ? s(w3(a)) : label;
		case 13: {
			const param = term["param"];
			let idx = param === undefined || param === null ? -1 : Number(param);
			if (idx === -1 && param !== undefined && param !== null) idx = 7;
			const clsName = Number.isInteger(idx) && idx >= 0 && idx < U4.length ? U4[idx]! : null;
			const klass = classAt(data, idx);
			return clsName && klass ? `${w3(a)} ${klass["allSkills"] ?? ""}` : null;
		}
		case 14: {
			let t = y3(term);
			if (t === -3 || t === -2 || t === -1) t = 24 + t;
			const ci = Math.floor(t / 3);
			const clsName = ci >= 0 && ci < U4.length ? U4[ci]! : null;
			const klass = classAt(data, ci);
			if (clsName && klass) {
				const tabs = asArray<string>(klass["tabs"]);
				return `${c3(tabs[t % 3] ?? "", a)} ${klass["only"] ?? ""}`;
			}
			return null;
		}
		case 15: {
			if (!skill) return null;
			const text = c3(
				label,
				a,
				term["level"] === undefined || term["level"] === null ? 1 : Number(term["level"]),
				String(skill["name"] ?? ""),
			);
			const m3 = isRecord(data["m3"]) ? data["m3"] : {};
			const note = term["stat"] in m3 ? v3(skill, data) : null;
			return note ? coolnote(text, note, data) : text;
		}
		case 16:
			return skill ? c3(label, a, String(skill["name"] ?? "")) : null;
		case 19:
			return c3(label, a);
		case 20:
			return s(`${-a}%`);
		case 21:
			return s(`${-a}`);
		case 23: {
			const param = term["param"];
			const idx = param === undefined || param === null ? -1 : Number(param);
			const tag = TQE[idx];
			return tag ? `${a}% ${label} ${tag}` : `${a}% ${label}`;
		}
		case 24: {
			if (!skill) return null;
			const noteId = v3(skill, data);
			const charges = noteId ? ma(noteId, a, data) : a;
			const lvl = term["level"] === undefined || term["level"] === null ? 1 : Number(term["level"]);
			const strings = isRecord(data["strings"]) ? data["strings"] : {};
			return `${strings["strchrlvl"] ?? ""} ${lvl} ${skill["name"] ?? ""} ${c3(label, charges, a)}`;
		}
		case 27: {
			if (!skill) return null;
			const strings = isRecord(data["strings"]) ? data["strings"] : {};
			return `${w3(a)} ${strings["ItemStast1k"] ?? ""} ${skill["name"] ?? ""} ${only(skillCls)}`.trim();
		}
		case 28: {
			if (!skill) return null;
			const strings = isRecord(data["strings"]) ? data["strings"] : {};
			return `${w3(a)} ${strings["ItemStast1k"] ?? ""} ${skill["name"] ?? ""}`;
		}
		default:
			return null;
	}
}

/** Bundle rqe: merge same stat+param terms without a level. */
function rqe(terms: Record<string, any>[]): Record<string, any>[] {
	const out: Record<string, any>[] = [];
	const index = new Map<string, number>();
	for (const term of terms) {
		if (term["level"] !== undefined && term["level"] !== null) {
			out.push({ ...term });
			continue;
		}
		const param = term["param"];
		const key = `${term["stat"]}|${param === undefined || param === null ? "" : param}`;
		const at = index.get(key);
		if (at === undefined) {
			index.set(key, out.length);
			out.push({ ...term });
		} else {
			out[at] = { ...out[at]!, value: out[at]!["value"] + term["value"] };
		}
	}
	return out;
}

/** Bundle E3 (chooser path): rendered line texts, ordered by priority. */
function renderTerms(terms: Record<string, any>[], level: number, data: CraftData): string[] {
	const stats = isRecord(data["stats"]) ? data["stats"] : {};
	const strings = isRecord(data["strings"]) ? data["strings"] : {};
	const a = rqe(terms);
	const used = new Set<number>();
	const out: [string, number][] = [];

	const find = (stat: string): number | null => {
		for (let i = 0; i < a.length; i++) {
			if (a[i]!["stat"] === stat && !used.has(i)) return i;
		}
		return null;
	};

	const emit = (text: string, consumed: number[]): void => {
		for (const i of consumed) used.add(i);
		const prios = consumed.map((i) => Number(stats[a[i]!["stat"]]?.["priority"] ?? 0));
		out.push([text, prios.length > 0 ? Math.max(...prios) : 0]);
	};

	const d = find("item_maxdamage_percent");
	const f = find("item_mindamage_percent");
	if (d !== null && f !== null && a[d]!["value"] === a[f]!["value"]) {
		emit(`+${a[d]!["value"]}% ${strings["strModEnhancedDamage"] ?? ""}`, [d, f]);
	} else if (d !== null && f === null) {
		emit(`+${a[d]!["value"]}% ${strings["strModEnhancedDamage"] ?? ""}`, [d]);
	}

	for (const [smin, smax, strOne, strRange] of T3) {
		const ia = find(smin!);
		const ib = find(smax!);
		if (ia === null || ib === null) continue;
		const consumed = [ia, ib];
		if (smin === "coldmindam") {
			const cold = find("coldlength");
			if (cold !== null) consumed.push(cold);
		}
		if (a[ia]!["value"] === a[ib]!["value"]) {
			emit(c3(strings[strOne!] ?? "", a[ia]!["value"]), consumed);
		} else {
			emit(c3(strings[strRange!] ?? "", a[ia]!["value"], a[ib]!["value"]), consumed);
		}
	}

	const p = find("poisonmindam");
	const m = find("poisonmaxdam");
	const h = find("poisonlength");
	if (p !== null && m !== null && h !== null) {
		const lo = jsRound((a[p]!["value"] * a[h]!["value"]) / 256);
		const hi = jsRound((a[m]!["value"] * a[h]!["value"]) / 256);
		const dur = jsRound(a[h]!["value"] / 25);
		if (lo === hi) emit(c3(strings["strModPoisonDamage"] ?? "", lo, dur), [p, m, h]);
		else emit(c3(strings["strModPoisonDamageRange"] ?? "", lo, hi, dur), [p, m, h]);
	}

	const groups = isRecord(data["groups"]) ? data["groups"] : {};
	for (const gid of Object.keys(groups).sort((x, y) => Number(x) - Number(y))) {
		const gdef = groups[gid] ?? {};
		const members: (number | null)[] = [];
		for (const stat of Object.keys(stats)) {
			if (Number(stats[stat]?.["group"]) !== Number(gid)) continue;
			members.push(find(stat));
		}
		if (members.length === 0 || members.some((i) => i === null)) continue;
		const values = members.map((i) => a[i!]!["value"] as number);
		if (!values.every((v) => v === values[0])) continue;
		const r = values[0]!;
		const label = r < 0 && gdef["neg"] ? String(gdef["neg"]) : String(gdef["pos"] ?? "");
		let text: string;
		if (gdef["func"] === 19) text = c3(label, r);
		else if (gdef["val"] === 2) text = `${label} ${w3(r)}`;
		else text = `${w3(r)} ${label}`;
		emit(text, members.filter((i): i is number => i !== null));
	}

	for (let idx = 0; idx < a.length; idx++) {
		if (used.has(idx)) continue;
		const term = a[idx]!;
		const sdef = stats[term["stat"]];
		const text = sdef ? nqe(term, sdef, level, data) : null;
		if (text) emit(text, [idx]);
		else used.add(idx);
	}

	out.sort((x, y) => y[1] - x[1]);
	return out.map(([text]) => text);
}

/** Bundle T1: stat values for a line entry at a tier (null if unrollable). */
export function termsForEntry(entry: CraftEntry, tier: number): Record<string, any>[] | null {
	const terms: Record<string, any>[] = [];
	for (const s of entry.stats ?? []) {
		const value = statValue(s.min, s.max, tier);
		if (value === null) return null;
		const term: Record<string, any> = { stat: s.stat, value };
		if (s.param !== undefined && s.param !== null) term["param"] = s.param;
		if (s.level) {
			term["level"] = jsRound(s.level[0] + ((s.level[1] - s.level[0]) * tier) / 3);
		}
		terms.push(term);
	}
	return terms;
}

/** Rendered chooser lines for a pool entry (null when it cannot roll). */
export function renderEntry(entry: CraftEntry, tier: number, level: number, data: CraftData): string[] | null {
	const terms = termsForEntry(entry, tier);
	if (terms === null) return null;
	return renderTerms(terms, level, data);
}

/** Base-aware chooser lines: socket entries use the base's socket table. */
export function renderEntryForBase(
	base: string,
	entry: CraftEntry,
	tier: number,
	level: number,
	data: CraftData,
): string[] | null {
	if (entry.kind === "socket") {
		const n = socketsAt(base, tier, data);
		if (n === null) return null;
		const strings = isRecord(data["strings"]) ? data["strings"] : {};
		return [`${strings["Socketable"] ?? "Socketed"} (${n})`];
	}
	return renderEntry(entry, tier, level, data);
}

/** Bundle ZUe: display text for a handicap roll ("" when absent). */
export function handicapText(handicap: Handicap | null | undefined, data: CraftData): string {
	if (!handicap) return "";
	const entry = asArray<Record<string, any>>(data["f1"]).find((f) => f["id"] === handicap.id);
	if (!entry) return "";
	const tier = handicap.tier;
	const values = asArray<number | null>(entry["values"]);
	const t = Number.isInteger(tier) && tier >= 0 && tier < values.length ? values[tier] : null;
	const hid = handicap.id;
	if (t === null && hid !== "smiths" && hid !== "noBelt") return "";
	const ofNames = isRecord(data["of_names"]) ? data["of_names"] : {};
	const names = (handicap.picks ?? [])
		.slice(0, t ?? 0)
		.map((p) => ofNames[p] ?? p)
		.join(", ");
	switch (hid) {
		case "damage": {
			const kind = handicap.kind ?? "";
			const cap = kind ? kind[0]!.toUpperCase() + kind.slice(1) : "";
			return `${t}% ${cap} Damage`;
		}
		case "fcr":
			return `${t}% Faster Cast Rate`;
		case "ias":
			return `${t}% Increased Attack Speed`;
		case "resist":
			return `All Resistances ${t}`;
		case "regen":
			return `${t}% Life Regeneration`;
		case "healing":
			return `${t}% Healing`;
		case "speed":
			return `${t}% Faster Run/Walk`;
		case "monsters":
			return `+${t}% Monsters Each Wave`;
		case "monsterDamage":
			return `Monsters Deal +${t}% Damage`;
		case "monsterLife":
			return `Monsters Have +${t}% Life`;
		case "eliteAffix":
			return `Elites: ${names}`;
		case "packs":
			return `+${t}% Elite Packs`;
		case "aura":
			return `Uniques: ${names}`;
		case "noBelt":
			return "No Potions in the Belt";
		case "smiths":
			return (t ?? 0) >= 2 ? "Griswold and Hephasto Join The Smith" : "Griswold Joins The Smith";
		default:
			return "";
	}
}

export type RenderedCard = {
	index: number;
	line: string;
	tier: number;
	tone: string;
	name: string | null;
	lines: string[];
	handicap: Handicap | null;
	handicapText: string;
};

/** Chooser-shaped cards for a raw offer (wave 1 when base is null). */
export function renderOfferCards(
	offer: CraftCard[] | null,
	base: string | null,
	cls: string,
	before: boolean,
	level: number,
	data: CraftData,
	edition: number | null = 1,
): RenderedCard[] {
	const cards: RenderedCard[] = [];
	const pool = base ? poolFor(data, base, cls, before, edition) : [];
	const byKey = new Map(pool.map((e) => [e.key, e]));
	const tones = ["normal", "magic", "rare", "unique"];
	for (let i = 0; i < (offer ?? []).length; i++) {
		const raw = offer![i]!;
		if (base === null) {
			cards.push({
				index: i,
				line: raw.line,
				tier: 0,
				tone: "normal",
				name: raw.line,
				lines: [raw.line],
				handicap: raw.handicap,
				handicapText: handicapText(raw.handicap, data),
			});
			continue;
		}
		const entry = byKey.get(raw.line);
		let lines: string[] | null = null;
		if (entry && entry.kind === "socket") {
			lines = renderEntryForBase(base, entry, raw.tier, level, data);
			if (lines === null) {
				const strings = isRecord(data["strings"]) ? data["strings"] : {};
				lines = [`${strings["Socketable"] ?? "Socketed"} (0)`];
			}
		} else {
			lines = entry ? renderEntry(entry, raw.tier, level, data) : null;
		}
		const tone = tones[raw.tier] ?? "normal";
		cards.push({
			index: i,
			line: raw.line,
			tier: raw.tier,
			tone,
			name: null,
			lines: lines ?? [raw.line],
			handicap: raw.handicap,
			handicapText: handicapText(raw.handicap, data),
		});
	}
	return cards;
}

/** Candidate keep lines for a class/base: every rendered line the pool can roll. */
export function keepSuggestions(
	data: CraftData,
	cls: string,
	base: string | null,
	level = 99,
	before = false,
	edition = 1,
): string[] {
	const pools = base
		? [poolFor(data, base, cls, before, edition)]
		: classBases(cls).map((b) => poolFor(data, b, cls, before, edition));
	const seen = new Set<string>();
	const out: string[] = [];
	for (const pool of pools) {
		for (const entry of pool) {
			for (let tier = 0; tier < 4; tier++) {
				const lines = base
					? renderEntryForBase(base, entry, tier, level, data)
					: renderEntry(entry, tier, level, data);
				for (const line of lines ?? []) {
					if (seen.has(line)) continue;
					seen.add(line);
					out.push(line);
				}
			}
		}
	}
	return out;
}

/** Keyword value: the best number on a line containing `kw` (craftsim._kw_value). */
export function kwValue(lines: readonly string[] | null | undefined, kw: string): number | null {
	const needle = String(kw).trim().toLowerCase();
	if (!needle) return null;
	let best: number | null = null;
	for (const line of lines ?? []) {
		const text = String(line ?? "");
		if (!text.toLowerCase().includes(needle)) continue;
		const m = text.match(/\d+(?:\.\d+)?/);
		const v = m ? Number(m[0]) : 0;
		best = best === null ? v : Math.max(best, v);
	}
	return best;
}

// -- compiled target -------------------------------------------------------

type Compiled = {
	base: string;
	pool: CraftEntry[];
	byKey: Map<string, number>;
	clash: string[][];
	socketSkip: boolean[];
	tierVals: number[][][];
	coverMasks: number[][];
	staticBest: number[];
	options: number[][];
	maxCov: number;
	minPicks: number[] | null;
	full: number;
};

function compileTarget(
	data: CraftData,
	base: string,
	cls: string,
	before: boolean,
	edition: number,
	level: number,
	keywords: string[],
): Compiled {
	const pool = poolFor(data, base, cls, before, edition);
	const byKey = new Map(pool.map((e, i) => [e.key, i]));
	const clash = pool.map(clashKeys);
	const K = keywords.length;
	const tierLines: (string[] | null)[][] = pool.map((entry) =>
		Array.from({ length: 4 }, (_t, tier) => renderEntryForBase(base, entry, tier, level, data)),
	);
	const socketEid = pool.findIndex((e) => e.kind === "socket");
	const socketTarget =
		socketEid >= 0 &&
		keywords.some((kw) => kwValue(tierLines[socketEid]?.[3], kw) !== null);
	const socketSkip = pool.map((e) => e.kind === "socket" && !socketTarget);
	const tierVals = pool.map((_e, eid) =>
		Array.from({ length: 4 }, (_t, tier) =>
			keywords.map((kw) => {
				const v = kwValue(tierLines[eid]?.[tier], kw);
				return v === null ? -1 : v;
			}),
		),
	);
	const staticBest = keywords.map((_kw, ki) => {
		let best = -1;
		for (let eid = 0; eid < pool.length; eid++) {
			if (socketSkip[eid]) continue;
			best = Math.max(best, tierVals[eid]![3]![ki]!);
		}
		return best;
	});
	const coverMasks = pool.map((_e, eid) =>
		Array.from({ length: 4 }, (_t, tier) => {
			let mask = 0;
			if (!socketSkip[eid]) {
				for (let ki = 0; ki < K; ki++) {
					const v = tierVals[eid]![tier]![ki]!;
					if (v >= 0 && staticBest[ki]! >= 0 && v >= staticBest[ki]!) mask |= 1 << ki;
				}
			}
			return mask;
		}),
	);
	const options = coverMasks.map((masks) => [...new Set(masks.filter((m) => m !== 0))].sort((a, b) => a - b));
	const maxCov = options.reduce((best, opts) => Math.max(best, ...opts.map(popcount), 0), 0);
	const full = (1 << K) - 1;
	let minPicks: number[] | null = null;
	if (K <= 10) {
		const size = 1 << K;
		const exact = new Array<number>(size).fill(7);
		exact[0] = 0;
		let frontier = new Set<number>([0]);
		const uniqOpts = [...new Set(options.flat())].sort((a, b) => a - b);
		for (let lvl = 1; lvl <= 6; lvl++) {
			const next = new Set<number>();
			for (const m of frontier) for (const o of uniqOpts) next.add(m | o);
			for (const m of next) if (exact[m] === 7) exact[m] = lvl;
			frontier = next;
			if (frontier.size === 0) break;
		}
		const need = [...exact];
		for (let bit = 0; bit < K; bit++) {
			for (let mask = 0; mask < size; mask++) {
				if ((mask >> bit) & 1) continue;
				const sup = need[mask | (1 << bit)]!;
				if (sup < need[mask]!) need[mask] = sup;
			}
		}
		minPicks = need;
	}
	return {
		base,
		pool,
		byKey,
		clash,
		socketSkip,
		tierVals,
		coverMasks,
		staticBest,
		options,
		maxCov,
		minPicks,
		full,
	};
}

function minPicksFor(comp: Compiled, uncovered: number): number {
	if (comp.minPicks) return comp.minPicks[uncovered] ?? 99;
	if (comp.maxCov <= 0) return 99;
	return Math.ceil(popcount(uncovered) / comp.maxCov);
}

// -- planner ---------------------------------------------------------------

export type PlanLabel = "PROVEN_OPTIMAL" | "PROVEN_INFEASIBLE" | "BUDGET_EXHAUSTED";

export type PlanPick = { wave: number; card: number; raise?: number };

/** One forecast wave: the final deal's offer and the planned pick. */
export type PlanWave = {
	wave: number;
	/** The offer at the planned deal (after the wave's rerolls). */
	offer: CraftCard[];
	/** Index of the planned card in `offer`, or null when only forecast. */
	pick: number | null;
	/** Raise presses applied to the picked card before picking. */
	raise: number;
	/** Rendered lines of the picked card at its final tier. */
	lines: string[];
	/** The picked card's pool key (the base name on wave 1). */
	line: string;
	/** Rerolls spent within this wave before the planned deal. */
	rerolls: number;
};

export type Plan = {
	label: PlanLabel;
	picks: PlanPick[];
	score: number;
	/** Every wave the plan reaches, with its forecast offer. */
	waves: PlanWave[];
	totals: { rerolls: number; raises: number };
	/** Which deterministic budget cut the search short. */
	exhausted?: "expansions" | "labels";
};

type PathEntry = {
	wave: number;
	rerolls: number;
	raises: number;
	fed: number;
	card: number;
	eid: number;
	tier: number;
	line: string;
	lines: string[];
	offer: CraftCard[];
};

type Label = {
	base: string | null;
	pickcount: number;
	taken: string[];
	covered: number;
	time: number;
	fed: number;
	ceh: number;
	eids: number[];
	path: PathEntry[];
};

type Deal = Label & { r: number };

type HeapNode = {
	prio: [number, number, number];
	seq: number;
	kind: 0 | 1;
	label?: Label;
	deal?: Deal;
};

/** A small deterministic binary heap ordered by (prio, insertion order). */
class Heap {
	private readonly items: HeapNode[] = [];

	get size(): number {
		return this.items.length;
	}

	private less(a: HeapNode, b: HeapNode): boolean {
		for (let i = 0; i < 3; i++) {
			const d = a.prio[i]! - b.prio[i]!;
			if (d !== 0) return d < 0;
		}
		return a.seq < b.seq;
	}

	push(node: HeapNode): void {
		const items = this.items;
		items.push(node);
		let i = items.length - 1;
		while (i > 0) {
			const parent = (i - 1) >> 1;
			if (!this.less(items[i]!, items[parent]!)) break;
			[items[i], items[parent]] = [items[parent]!, items[i]!];
			i = parent;
		}
	}

	pop(): HeapNode | undefined {
		const items = this.items;
		const top = items[0];
		const last = items.pop();
		if (items.length > 0 && last !== undefined) {
			items[0] = last;
			let i = 0;
			for (;;) {
				const left = i * 2 + 1;
				const right = left + 1;
				let best = i;
				if (left < items.length && this.less(items[left]!, items[best]!)) best = left;
				if (right < items.length && this.less(items[right]!, items[best]!)) best = right;
				if (best === i) break;
				[items[i], items[best]] = [items[best]!, items[i]!];
				i = best;
			}
		}
		return top;
	}
}

const W_RAISE_COST = [0, 1, 2, 3];

export type PlanArgs = {
	seed: number;
	magicFind: number;
	keep: string[];
	base?: string | null;
	budget: { expansions: number; labels: number };
	/** The character class; needed for pools. Defaults to the base's class. */
	cls?: string;
	level?: number;
	edition?: number;
	before?: boolean;
	/** The craftdata dump. Without it nothing can be proven. */
	data?: CraftData;
	/**
	 * Resume from a live position: picks already made and deals already
	 * generated this wave. The returned plan covers only what is still ahead.
	 */
	from?: { picks: CraftCard[]; deals: number };
};

/** The class whose pool contains a base, in class-table order. */
export function classForBase(data: CraftData, base: string): string | null {
	for (const cls of CRAFT_CLASSES) {
		if (poolFor(data, base, cls, false, 1).length > 0) return cls;
	}
	return null;
}

/**
 * Best-first craft planning, ported from bot/craftsearch.py's lazy engine.
 *
 * States expand deal 0; deals chain r+1. Deterministic counters
 * (`expansions` = deals evaluated, `labels` = states popped) replace the
 * Python engine's wall clock, so equal inputs always give equal plans.
 * Targets use static-pool-best semantics: a keep line is satisfied only at
 * the best tier-3 value the unfiltered pool can offer.
 */
export function planCraft(args: PlanArgs): Plan {
	const data = args.data;
	const keywords = (args.keep ?? []).map((kw) => String(kw).trim()).filter((kw) => kw.length > 0);
	if (keywords.length === 0) {
		return { label: "PROVEN_OPTIMAL", picks: [], score: 0, waves: [], totals: { rerolls: 0, raises: 0 } };
	}
	if (!data) {
		return {
			label: "BUDGET_EXHAUSTED",
			picks: [],
			score: 0,
			waves: [],
			totals: { rerolls: 0, raises: 0 },
			exhausted: "labels",
		};
	}
	const before = args.before === true;
	const edition = args.edition ?? 1;
	const level = args.level ?? 99;
	const seed = args.seed >>> 0;
	const magicFind = args.magicFind;
	const targetBase = args.base ? String(args.base) : null;
	const cls =
		args.cls ??
		(targetBase ? classForBase(data, targetBase) : null) ??
		Object.keys(CRAFT_BASES_BY_CLASS)[0]!;
	const x1Pools: Record<string, string[]> = { [cls]: classBases(cls) };

	const compCache = new Map<string, Compiled>();
	const compiled = (base: string): Compiled => {
		const hit = compCache.get(base);
		if (hit) return hit;
		const comp = compileTarget(data, base, cls, before, edition, level, keywords);
		compCache.set(base, comp);
		return comp;
	};

	const offerCache = new Map<string, { line: string; eid: number; tier: number; handicap: Handicap | null }[]>();
	const takenKey = (taken: string[]): string => [...taken].sort().join("\u0001");

	/** One offer of a simulated deal, keyed like the Python engine's cache. */
	const offerAt = (
		base: string | null,
		pickcount: number,
		taken: string[],
		eids: number[],
		r: number,
	): { line: string; eid: number; tier: number; handicap: Handicap | null }[] => {
		const key = `${base ?? ""}|${pickcount}|${takenKey(taken)}|${r}`;
		const hit = offerCache.get(key);
		if (hit) return hit;
		const picks: CraftCard[] = [];
		if (base) {
			const comp = compiled(base);
			picks.push({ line: base, tier: 0, handicap: null });
			for (const eid of eids) picks.push({ line: comp.pool[eid]!.key, tier: 0, handicap: null });
		}
		const state: CraftState = {
			cls,
			seed,
			magicFind,
			before,
			edition,
			picks,
			deals: r,
			offer: null,
			left: false,
			spent: { hatred: 0, destruction: 0 },
		};
		const comp = base ? compiled(base) : null;
		const out = offerFor(state, data, x1Pools)
			.map((card) => {
				if (!comp) return { line: card.line, eid: -1, tier: card.tier, handicap: card.handicap };
				const eid = comp.byKey.get(card.line);
				return eid === undefined
					? null
					: { line: card.line, eid, tier: card.tier, handicap: card.handicap };
			})
			.filter((v): v is { line: string; eid: number; tier: number; handicap: Handicap | null } => v !== null);
		offerCache.set(key, out);
		return out;
	};

	type Partial = { covered: number; path: PathEntry[]; time: number; score: number };
	let bestPartial: Partial | null = null;

	const heap = new Heap();
	let seq = 0;
	let expansions = 0;
	let labels = 0;
	let exhausted: "expansions" | "labels" | null = null;

	const push = (prio: [number, number, number], kind: 0 | 1, payload: Label | Deal): void => {
		const node: HeapNode = { prio, seq: seq++, kind };
		if (kind === 0) node.label = payload as Label;
		else node.deal = payload as Deal;
		heap.push(node);
	};

	const pathScore = (base: string | null, path: PathEntry[]): number => {
		if (!base) return 0;
		const comp = compiled(base);
		const best = new Array<number>(keywords.length).fill(-1);
		for (const p of path) {
			if (p.eid < 0) continue;
			for (let ki = 0; ki < keywords.length; ki++) {
				const v = comp.tierVals[p.eid]?.[p.tier]?.[ki] ?? -1;
				if (v > best[ki]!) best[ki] = v;
			}
		}
		return Math.round(best.reduce((sum, v) => sum + Math.max(0, v), 0));
	};

	const notePartial = (label: Label): void => {
		if (label.pickcount === 0) return;
		const covered = popcount(label.covered);
		const bestCovered = bestPartial === null ? -1 : popcount(bestPartial.covered);
		if (bestPartial === null || covered > bestCovered || (covered === bestCovered && label.time < bestPartial.time)) {
			bestPartial = {
				covered: label.covered,
				path: label.path,
				time: label.time,
				score: pathScore(label.base, label.path),
			};
		}
	};

	const memo = new Map<string, { covered: number; fed: number; ceh: number }[]>();
	const memoKey = (label: Label): string =>
		`${label.base ?? ""}|${label.pickcount}|${takenKey(label.taken)}`;
	const dominated = (label: Label): boolean => {
		for (const lab of memo.get(memoKey(label)) ?? []) {
			if ((lab.covered & label.covered) === label.covered && lab.fed <= label.fed && lab.ceh <= label.ceh) {
				return true;
			}
		}
		return false;
	};
	const record = (label: Label): void => {
		const key = memoKey(label);
		const list = memo.get(key) ?? [];
		list.push({ covered: label.covered, fed: label.fed, ceh: label.ceh });
		memo.set(key, list);
	};

	const wavesOf = (path: PathEntry[]): PlanWave[] =>
		path.map((p) => ({
			wave: p.wave,
			offer: p.offer,
			pick: p.card,
			raise: p.raises,
			lines: p.lines,
			line: p.line,
			rerolls: p.rerolls,
		}));

	const goalWaves = (label: Label): PlanWave[] | null => {
		const base = label.base!;
		const comp = compiled(base);
		const taken = [...label.taken];
		const eids = [...label.eids];
		const path = [...label.path];
		let count = label.pickcount;
		while (count < 7) {
			const offers = offerAt(base, count, taken, eids, 0);
			const chosen = offers.findIndex((o) => !comp.socketSkip[o.eid]);
			if (chosen < 0) return null;
			const o = offers[chosen]!;
			path.push({
				wave: count + 1,
				rerolls: 0,
				raises: 0,
				fed: 0,
				card: chosen,
				eid: o.eid,
				tier: o.tier,
				lines: renderEntryForBase(base, comp.pool[o.eid]!, o.tier, level, data) ?? [comp.pool[o.eid]!.key],
				line: comp.pool[o.eid]!.key,
				offer: offers.map(({ line, tier, handicap }) => ({ line, tier, handicap })),
			});
			for (const c of comp.clash[o.eid]!) taken.push(c);
			eids.push(o.eid);
			count += 1;
		}
		return wavesOf(path);
	};

	// Seed: wave 1 starts fresh; a resumed plan starts from the live picks,
	// with the current wave treated as just started (deals 0).
	let start: Label;
	if (args.from && args.from.picks.length > 0) {
		const picks = args.from.picks;
		const base = picks[0]!.line;
		const comp = compiled(base);
		const eids: number[] = [];
		const taken: string[] = [];
		let covered = 0;
		for (const pick of picks.slice(1)) {
			const eid = comp.byKey.get(pick.line);
			if (eid === undefined) continue;
			eids.push(eid);
			for (const c of comp.clash[eid]!) taken.push(c);
			covered |= comp.coverMasks[eid]?.[pick.tier] ?? 0;
		}
		start = { base, pickcount: picks.length, taken, covered, time: 0, fed: 0, ceh: 0, eids, path: [] };
	} else {
		start = { base: null, pickcount: 0, taken: [], covered: 0, time: 0, fed: 0, ceh: 0, eids: [], path: [] };
	}

	push([0, 0, 0], 1, { ...start, r: 0 });

	while (heap.size > 0) {
		const node = heap.pop()!;
		if (node.kind === 0) {
			const label = node.label!;
			labels += 1;
			if (labels > args.budget.labels) {
				exhausted = "labels";
				break;
			}
			notePartial(label);
			const base = label.base;
			if (base && label.covered === compiled(base).full) {
				const waves = goalWaves(label);
				if (waves) {
					return {
						label: "PROVEN_OPTIMAL",
						picks: waves
							.filter((w) => w.pick !== null)
							.map((w) => ({
								wave: w.wave,
								card: w.pick!,
								...(w.raise > 0 ? { raise: w.raise } : {}),
							})),
						score: pathScore(base, label.path),
						waves,
						totals: {
							rerolls: label.path.reduce((sum, p) => sum + p.rerolls, 0),
							raises: label.path.reduce((sum, p) => sum + p.raises, 0),
						},
					};
				}
				continue;
			}
			const rem = 7 - label.pickcount;
			if (base && minPicksFor(compiled(base), compiled(base).full & ~label.covered) > rem) continue;
			if (dominated(label)) continue;
			record(label);
			push([label.time, label.fed, label.ceh], 1, { ...label, r: 0 });
			continue;
		}

		const deal = node.deal!;
		expansions += 1;
		if (expansions > args.budget.expansions) {
			exhausted = "expansions";
			break;
		}
		const base = deal.base;
		const offers = offerAt(base, deal.pickcount, deal.taken, deal.eids, deal.r);

		if (base === null) {
			// Wave 1: choose a base. Every card is a candidate unless a
			// target base is set; then the first deal offering it dominates
			// every later deal (the rest depends only on the base identity).
			let foundTarget = false;
			offers.forEach((offer, idx) => {
				if (targetBase && offer.line !== targetBase) return;
				foundTarget = true;
				const path: PathEntry[] = [
					...deal.path,
					{
						wave: 1,
						rerolls: deal.r,
						raises: 0,
						fed: 0,
						card: idx,
						eid: -1,
						tier: 0,
						lines: [offer.line],
						line: offer.line,
						offer: offers.map(({ line, tier, handicap }) => ({ line, tier, handicap })),
					},
				];
				push([deal.time + deal.r, deal.fed, deal.ceh + deal.r], 0, {
					...deal,
					base: offer.line,
					pickcount: 1,
					path,
				});
			});
			if (!(foundTarget && targetBase)) {
				push([deal.time + deal.r + 1, deal.fed, deal.ceh + deal.r + 1], 1, { ...deal, r: deal.r + 1 });
			}
			continue;
		}

		push([deal.time + deal.r + 1, deal.fed, deal.ceh + deal.r + 1], 1, { ...deal, r: deal.r + 1 });

		const comp = compiled(base);
		const rem = 7 - deal.pickcount;
		const uncovered = comp.full & ~deal.covered;
		const junkSeen = new Set<string>();
		for (let idx = 0; idx < offers.length; idx++) {
			const offer = offers[idx]!;
			if (comp.socketSkip[offer.eid]) continue;
			const t0 = offer.tier;
			const tiers = offer.handicap
				? Array.from({ length: Math.max(0, 4 - t0) }, (_x, i) => t0 + i)
				: [t0];
			for (const tf of tiers) {
				const raises = offer.handicap ? tf - t0 : 0;
				const fedAdd = raises
					? Array.from({ length: raises }, (_x, i) => RAISE_COSTS[t0 + i] ?? 0).reduce((a, b) => a + b, 0)
					: 0;
				const gain = comp.coverMasks[offer.eid]?.[tf] ?? 0;
				const taken = [...deal.taken, ...comp.clash[offer.eid]!];
				if (gain === 0) {
					if (raises !== 0) continue;
					if (minPicksFor(comp, uncovered) > rem - 1) continue;
					const tKey = takenKey(taken);
					if (junkSeen.has(tKey)) continue;
					junkSeen.add(tKey);
				}
				const entry: PathEntry = {
					wave: deal.pickcount + 1,
					rerolls: deal.r,
					raises,
					fed: fedAdd,
					card: idx,
					eid: offer.eid,
					tier: tf,
					lines: renderEntryForBase(base, comp.pool[offer.eid]!, tf, level, data) ?? [comp.pool[offer.eid]!.key],
					line: comp.pool[offer.eid]!.key,
					offer: offers.map(({ line, tier, handicap }) => ({ line, tier, handicap })),
				};
				const time = deal.time + deal.r + (W_RAISE_COST[raises] ?? 0);
				push([time, deal.fed + fedAdd, deal.ceh + deal.r], 0, {
					...deal,
					pickcount: deal.pickcount + 1,
					taken,
					covered: deal.covered | gain,
					time,
					fed: deal.fed + fedAdd,
					ceh: deal.ceh + deal.r,
					eids: [...deal.eids, offer.eid],
					path: [...deal.path, entry],
				});
			}
		}
	}

	const label: PlanLabel = exhausted ? "BUDGET_EXHAUSTED" : "PROVEN_INFEASIBLE";
	const partial = bestPartial as Partial | null;
	const path = label === "BUDGET_EXHAUSTED" ? (partial?.path ?? []) : [];
	return {
		label,
		picks: path.map((p) => ({ wave: p.wave, card: p.card, ...(p.raises > 0 ? { raise: p.raises } : {}) })),
		score: label === "BUDGET_EXHAUSTED" ? (partial?.score ?? 0) : 0,
		waves: label === "BUDGET_EXHAUSTED" ? wavesOf(path) : [],
		totals: {
			rerolls: path.reduce((sum, p) => sum + p.rerolls, 0),
			raises: path.reduce((sum, p) => sum + p.raises, 0),
		},
		...(exhausted ? { exhausted } : {}),
	};
}

/** A wave-1 offer's base names for a deal sequence. */
export function wave1Offer(cls: string, seed: number, deals: number): string[] {
	const state = newCraftState(cls, seed, 0);
	state.deals = deals;
	return offerFor(state, {}).map((card) => card.line);
}

/** Whether the live offer matches the forecast, card for card. */
export function verifyWave(live: string[], predicted: string[]): boolean {
	const norm = (list: string[]): string[] =>
		(list ?? []).map((line) => String(line ?? "").trim()).filter((line) => line.length > 0);
	const a = norm(live);
	const b = norm(predicted);
	if (a.length !== b.length) return false;
	return a.every((line, i) => line === b[i]);
}

/** Shorten a seed for display: two mono groups, full value in the title. */
export function seedFingerprint(seed: number): string {
	const hex = (seed >>> 0).toString(16).padStart(8, "0");
	return `${hex.slice(0, 4)} ${hex.slice(4)}`;
}

/** One rendered line per card, for compact lists. */
export function cardLine(lines: readonly string[]): string {
	return lines[0] ?? "";
}
