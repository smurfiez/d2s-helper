// Craft controls: read a craft run's seed and live state, forecast it with the
// shared planner, and run one allowlisted craft action. Every action goes
// through the game's own craftStep dispatch (never a DOM press, never a write).
//
// The craft simulation itself lives in src/shared/craftplan.ts; this module
// only shapes live data, guards actions and settles them.

import { guard } from "../shared/actions";
import {
	applyCraftStep,
	classBases,
	kwValue,
	newCraftState,
	offerFor,
	planCraft,
	renderOfferCards,
	verifyWave,
	type CraftCard,
	type CraftData,
	type Plan,
	type RenderedCard,
} from "../shared/craftplan";
import {
	CRAFT_CARDS_EXPR,
	CRAFT_COLLECT_EXPR,
	CRAFT_SEED_EXPR,
	CRAFT_START_EXPR,
	craftActionExpr,
} from "./expr/craft";
import type { Game } from "./game";

/** The craft action names the allowlist knows, per step kind. */
const ACTION_NAMES = {
	pick: "pickCraft",
	reroll: "pressCraftReroll",
	raise: "pressCraftRaise",
	leave: "pressCraftLeave",
} as const;

export type CraftActionStep =
	| { kind: "pick"; card: number }
	| { kind: "reroll" }
	| { kind: "raise"; card: number }
	| { kind: "leave" };

export type CraftActionResult = { ok: boolean; error: string | null };

/** Default deterministic planner budget: bounded for a 1 s tick. */
export const CRAFT_PLAN_BUDGET = { expansions: 20000, labels: 10000 } as const;

let craftData: CraftData | null = null;
let craftDataVersion = 0;
const planCache = new Map<string, Plan>();

/** The craftdata dump, set once by the shell after fixtures load. */
export function setCraftData(data: CraftData | null): void {
	craftData = data;
	craftDataVersion += 1;
	planCache.clear();
}

/** Plan once per identical input: the watcher and the card both re-ask. */
function cachedPlan(key: string, run: () => Plan): Plan {
	const hit = planCache.get(key);
	if (hit) return hit;
	const value = run();
	planCache.set(key, value);
	while (planCache.size > 8) {
		const oldest = planCache.keys().next().value;
		if (oldest === undefined) break;
		planCache.delete(oldest);
	}
	return value;
}

export function getCraftData(): CraftData | null {
	return craftData;
}

/** The craftable bases for a class (cockpit.py's table). */
export function craftBases(cls: string): string[] {
	return classBases(cls);
}

/** One reading of a craft run. */
export type CraftRead = {
	cls: string | null;
	seed: number | null;
	magicFind: number | null;
	before: boolean;
	edition: number;
	/** A craft world is running (the chooser may be closed between waves). */
	active: boolean;
	open: boolean;
	won: boolean;
	final: boolean;
	wave: number;
	picks: CraftCard[];
	deals: number;
	offer: CraftCard[];
	spent: { hatred: number; destruction: number };
	itemName: string | null;
	level: number;
};

/** The chooser view as the game renders it. */
export type CraftChooser = {
	open: boolean;
	wave: number | null;
	hatred: number;
	destruction: number;
	raising: boolean;
	reroll: boolean;
	leave: boolean;
	cards: {
		index: number;
		tier: string | number | null;
		tone: string | null;
		name: string | null;
		lines: string[];
		handicap: string | null;
		raise: boolean;
		cost: number;
	}[];
};

function num(value: unknown): number | null {
	return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function cardsOf(raw: unknown): CraftCard[] {
	if (!Array.isArray(raw)) return [];
	return raw
		.filter((entry) => entry && typeof entry.line === "string")
		.map((entry) => ({
			line: entry.line as string,
			tier: typeof entry.tier === "number" ? entry.tier : 0,
			handicap: entry.handicap && typeof entry.handicap === "object" ? entry.handicap : null,
		}));
}

/** Read the craft record and live state, or null when detached. */
export async function craftRead(game: Game): Promise<CraftRead | null> {
	guard({ kind: "read", name: "craftSeed" });
	const data = await game.evaluate(CRAFT_SEED_EXPR);
	if (!data || data.attached === false) return null;
	const spent = data.spent && typeof data.spent === "object" ? data.spent : {};
	return {
		cls: typeof data.cls === "string" ? data.cls : null,
		seed: num(data.seed),
		magicFind: num(data.magic_find),
		before: data.before === true,
		edition: typeof data.edition === "number" ? data.edition : 1,
		active: data.active === true,
		open: data.open === true,
		won: data.won === true,
		final: data.final === true,
		wave: num(data.wave) ?? 1,
		picks: cardsOf(data.state_picks),
		deals: num(data.state_deals) ?? 0,
		offer: cardsOf(data.offer_raw),
		spent: {
			hatred: num(spent.hatred) ?? 0,
			destruction: num(spent.destruction) ?? 0,
		},
		itemName: typeof data.item_name === "string" ? data.item_name : null,
		level: num(data.level) ?? 0,
	};
}

/** The roll at craft-open: seed and magic find, or null without a craft record. */
export async function craftSeed(game: Game): Promise<{ seed: number; magicFind: number } | null> {
	const read = await craftRead(game);
	if (!read || read.seed === null || read.magicFind === null) return null;
	return { seed: read.seed, magicFind: read.magicFind };
}

/** The open chooser's cards and buttons, or null when detached. */
export async function craftChooser(game: Game): Promise<CraftChooser | null> {
	guard({ kind: "read", name: "craftCards" });
	const data = await game.evaluate(CRAFT_CARDS_EXPR);
	if (!data || data.attached === false) return null;
	return {
		open: data.open === true,
		wave: num(data.wave),
		hatred: num(data.hatred) ?? 0,
		destruction: num(data.destruction) ?? 0,
		raising: data.raising === true,
		reroll: data.reroll === true,
		leave: data.leave === true,
		cards: Array.isArray(data.cards)
			? data.cards.map((card: any) => ({
					index: num(card?.index) ?? 0,
					tier: card?.tier ?? null,
					tone: typeof card?.tone === "string" ? card.tone : null,
					name: typeof card?.name === "string" ? card.name : null,
					lines: Array.isArray(card?.lines) ? card.lines.filter((l: unknown) => typeof l === "string") : [],
					handicap: typeof card?.handicap === "string" ? card.handicap : null,
					raise: card?.raise === true,
					cost: num(card?.cost) ?? 0,
				}))
			: [],
	};
}

// -- planning from live state ----------------------------------------------

export type LivePlan = {
	plan: Plan;
	/** The wave the live offer belongs to (1-based). */
	wave: number;
	/** The live offer differs from the simulation (a desync, not a reroll). */
	diverged: boolean;
	/** Deals generated this wave (the live offer is deal `deals - 1`). */
	deals: number;
	/** Rerolls still needed to reach the planned deal, when the plan wants more. */
	reroll: number;
	/** The planned card for the live offer, when the plan agrees with it. */
	pick: { wave: number; card: number; raise: number } | null;
};

/**
 * Plan from a live read. The plan resumes at the live position, and the live
 * offer is verified against the simulation before anything is returned:
 * a mismatched offer is a divergence, never a pick.
 */
export function livePlan(
	read: CraftRead,
	keep: string[],
	data: CraftData | null,
	opts: { base?: string | null; budget?: { expansions: number; labels: number } } = {},
): LivePlan | null {
	if (!data || read.seed === null || read.magicFind === null || !read.cls) return null;
	const seed = read.seed;
	const magicFind = read.magicFind;
	const cls = read.cls;
	const base = read.picks[0]?.line ?? opts.base ?? null;
	const budget = opts.budget ?? CRAFT_PLAN_BUDGET;
	const cacheKey = JSON.stringify([
		craftDataVersion,
		read.seed,
		read.magicFind,
		read.cls,
		read.edition,
		read.before,
		read.level,
		base,
		keep,
		budget,
		read.picks.map((p) => [p.line, p.tier]),
		read.deals,
		read.offer.map((p) => [p.line, p.tier]),
	]);
	const plan = cachedPlan(cacheKey, () => planCraft({
		seed,
		magicFind,
		keep,
		base,
		cls,
		level: read.level || 99,
		edition: read.edition,
		before: read.before,
		budget,
		data,
		from: read.picks.length > 0 ? { picks: read.picks, deals: 0 } : undefined,
	}));
	const wave = read.picks.length + 1;
	// Verify the live offer against the simulation at the deal the game is on.
	const predicted = offerFor(
		{
			...newCraftState(read.cls, read.seed, read.magicFind, read.before, read.edition),
			picks: read.picks,
			deals: Math.max(0, read.deals - 1),
		},
		data,
	);
	const diverged = read.offer.length > 0 && !verifyWave(read.offer.map((c) => c.line), predicted.map((c) => c.line));
	const first = plan.waves[0] ?? null;
	const liveDeal = Math.max(0, read.deals - 1);
	let reroll = 0;
	let pick: LivePlan["pick"] = null;
	if (first && first.wave === wave && !diverged) {
		if (first.rerolls > liveDeal) reroll = first.rerolls - liveDeal;
		else if (first.rerolls === liveDeal && first.pick !== null) {
			pick = { wave, card: first.pick, raise: first.raise };
		}
	}
	return { plan, wave, diverged, deals: read.deals, reroll, pick };
}

export type CraftStepResult =
	| { kind: "wait"; reroll?: number }
	| { kind: "pick"; wave: number; card: number; raise?: number }
	| { kind: "diverged"; wave: number };

/**
 * One decision for the craft queue: read the live offer, verify it against
 * the simulation, and return the planned pick. It dispatches nothing - the
 * watcher executes the pick through craftAct.
 *
 * A diverged offer returns `{kind:"diverged"}` untouched: no pick, no spend.
 */
export async function craftStep(
	game: Game,
	opts: {
		keep: string[];
		shouldStop: () => boolean;
		base?: string | null;
		data?: CraftData | null;
		budget?: { expansions: number; labels: number };
	},
): Promise<CraftStepResult> {
	if (opts.shouldStop()) return { kind: "wait" };
	const read = await craftRead(game);
	if (opts.shouldStop() || !read) return { kind: "wait" };
	if (!read.open || read.won) return { kind: "wait" };
	const live = livePlan(read, opts.keep, opts.data ?? craftData, {
		base: opts.base,
		budget: opts.budget,
	});
	if (!live) return { kind: "wait" };
	if (live.diverged) return { kind: "diverged", wave: live.wave };
	if (live.pick) {
		return {
			kind: "pick",
			wave: live.pick.wave,
			card: live.pick.card,
			...(live.pick.raise > 0 ? { raise: live.pick.raise } : {}),
		};
	}
	if (live.reroll > 0) return { kind: "wait", reroll: live.reroll };
	return { kind: "wait" };
}

// -- actions ---------------------------------------------------------------

/** Run one craft action through the game's craftStep dispatch. */
export async function craftAct(game: Game, step: CraftActionStep): Promise<CraftActionResult> {
	guard({ kind: "game-api", name: ACTION_NAMES[step.kind] });
	const data = await game.evaluate(craftActionExpr(step));
	return { ok: !!(data && data.ok), error: data && data.error ? String(data.error) : null };
}

/** Start a craft run from camp. */
export async function craftStart(game: Game): Promise<CraftActionResult> {
	guard({ kind: "game-api", name: "startCraft" });
	const data = await game.evaluate(CRAFT_START_EXPR);
	return { ok: !!(data && data.ok), error: data && data.error ? String(data.error) : null };
}

/** Collect a won craft's item. */
export async function craftCollect(game: Game): Promise<{ ok: boolean; error: string | null; item: string | null }> {
	guard({ kind: "game-api", name: "craftCollect" });
	const data = await game.evaluate(CRAFT_COLLECT_EXPR);
	return {
		ok: !!(data && data.ok),
		error: data && data.error ? String(data.error) : null,
		item: data && typeof data.item === "string" ? data.item : null,
	};
}

// -- view ------------------------------------------------------------------

export type CraftQueueEntryView = {
	id: string;
	cls: string;
	name: string;
	base: string | null;
	keep: string[];
};

export type CraftCardView = RenderedCard & {
	/** Keep lines this card matches, with the value each line reached. */
	matches: { keep: string; value: number }[];
	/** Sum of the matched values: a rough per-card quality number. */
	score: number;
};

/** The Craft card's whole state, shaped for the mainview. */
export type CraftView = {
	attached: boolean;
	active: boolean;
	open: boolean;
	won: boolean;
	final: boolean;
	cls: string | null;
	seed: number | null;
	magicFind: number | null;
	edition: number;
	wave: number;
	deals: number;
	picks: CraftCard[];
	offer: CraftCard[] | null;
	cards: CraftCardView[];
	hatred: number;
	destruction: number;
	spent: { hatred: number; destruction: number };
	plan: Plan | null;
	/** The plan wants more rerolls than the live deal. */
	reroll: number;
	diverged: boolean;
	/** Why the runway stopped: a mismatched offer or a mismatched earlier pick. */
	divergedAt: number | null;
	entry: CraftQueueEntryView | null;
};

const EMPTY_VIEW: CraftView = {
	attached: false,
	active: false,
	open: false,
	won: false,
	final: false,
	cls: null,
	seed: null,
	magicFind: null,
	edition: 1,
	wave: 1,
	deals: 0,
	picks: [],
	offer: null,
	cards: [],
	hatred: 0,
	destruction: 0,
	spent: { hatred: 0, destruction: 0 },
	plan: null,
	reroll: 0,
	diverged: false,
	divergedAt: null,
	entry: null,
};

/** Assemble the Craft card's view from one live read. */
export async function craftView(
	game: Game,
	queue: CraftQueueEntryView[],
	data: CraftData | null = craftData,
): Promise<CraftView> {
	const read = await craftRead(game);
	if (!read) return EMPTY_VIEW;
	const entry = liveEntry(queue, read.cls);
	const chooser = read.open ? await craftChooser(game) : null;
	const keep = entry?.keep ?? [];
	const base = read.picks[0]?.line ?? entry?.base ?? null;
	const wave = read.picks.length + 1;
	const liveDeal = Math.max(0, read.deals - 1);

	// The card's plan is the whole forecast from the seed, so every station
	// has its offer; the live position is then checked against it.
	const plan: Plan | null =
		data && read.seed !== null && read.magicFind !== null && read.cls
			? cachedPlan(
					JSON.stringify([
						"full",
						craftDataVersion,
						read.seed,
						read.magicFind,
						read.cls,
						read.edition,
						read.before,
						read.level,
						base,
						keep,
					]),
					() =>
						planCraft({
							seed: read.seed!,
							magicFind: read.magicFind!,
							keep,
							base,
							cls: read.cls!,
							level: read.level || 99,
							edition: read.edition,
							before: read.before,
							budget: CRAFT_PLAN_BUDGET,
							data,
						}),
				)
			: null;

	let divergedAt: number | null = null;
	for (let i = 0; i < read.picks.length; i++) {
		const pw = plan?.waves[i];
		if (!pw || pw.line !== read.picks[i]!.line) {
			divergedAt = i + 1;
			break;
		}
	}
	if (plan && divergedAt === null && read.offer.length > 0) {
		const pw = plan.waves[wave - 1];
		if (pw && liveDeal >= pw.rerolls && !verifyWave(read.offer.map((c) => c.line), pw.offer.map((c) => c.line))) {
			divergedAt = wave;
		}
	}
	const planned = plan?.waves[wave - 1];
	const reroll = planned && liveDeal < planned.rerolls ? planned.rerolls - liveDeal : 0;

	const rendered = renderOfferCards(
		read.offer,
		wave > 1 ? base : null,
		read.cls ?? "amazon",
		read.before,
		read.level || 99,
		data ?? {},
		read.edition,
	);
	const viewLines = chooser?.cards ?? [];
	const cards: CraftCardView[] = rendered.map((card, i) => {
		const lines = viewLines[i]?.lines?.length ? viewLines[i]!.lines : card.lines;
		const matches = keep
			.map((kw) => ({ keep: kw, value: kwValue(lines, kw) }))
			.filter((m): m is { keep: string; value: number } => m.value !== null);
		return {
			...card,
			lines,
			matches,
			score: Math.round(matches.reduce((sum, m) => sum + m.value, 0)),
		};
	});

	return {
		attached: true,
		active: read.active,
		open: read.open,
		won: read.won,
		final: read.final,
		cls: read.cls,
		seed: read.seed,
		magicFind: read.magicFind,
		edition: read.edition,
		wave,
		deals: read.deals,
		picks: read.picks,
		offer: read.offer.length > 0 ? read.offer : null,
		cards,
		hatred: chooser?.hatred ?? -read.spent.hatred,
		destruction: chooser?.destruction ?? -read.spent.destruction,
		spent: read.spent,
		plan,
		reroll,
		diverged: divergedAt !== null,
		divergedAt,
		entry,
	};
}

/** The first queue entry for a class - the live target. */
export function liveEntry<T extends { cls: string }>(queue: T[], cls: string | null): T | null {
	if (!cls) return queue[0] ?? null;
	return queue.find((entry) => entry.cls === cls) ?? null;
}

/** Replay a state's offer at a deal - exposed for tests and the watcher. */
export function offerAtDeal(read: CraftRead, deals: number, data: CraftData): CraftCard[] {
	return offerFor(
		{
			...newCraftState(read.cls ?? "amazon", read.seed ?? 0, read.magicFind ?? 0, read.before, read.edition),
			picks: read.picks,
			deals,
		},
		data,
	);
}

/** Apply a step to a copy of the live state - exposed for tests. */
export function applyLiveStep(read: CraftRead, step: CraftActionStep, data: CraftData): string | null {
	const state = {
		...newCraftState(read.cls ?? "amazon", read.seed ?? 0, read.magicFind ?? 0, read.before, read.edition),
		picks: [...read.picks],
		deals: read.deals,
		offer: read.offer.map((card) => ({ ...card })),
	};
	return applyCraftStep(state, step, data);
}
