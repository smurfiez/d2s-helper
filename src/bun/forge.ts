// Forge controls: list the forgeable items, read one item's anvil view, run
// an allowlisted forge act, and temper toward a keep list.
//
// Every expression is ported from the d2 mechanics repo's bot (bot/cdp.py,
// see expr/forge.ts); this module only shapes the answers, guards each
// action and settles an online (pending) result by polling the item view.

import { guard } from "../shared/actions";
import type {
	ForgeActions,
	ForgeEssence,
	ForgeItemView,
	ForgeLine,
	ForgeState,
} from "../shared/forgeadvisor";
import { FORGE_ITEMS_EXPR, forgeStateExpr, forgeStepExpr } from "./expr/forge";
import type { Game } from "./game";

/** The forge acts the game exposes; anything else is refused up front. */
export const FORGE_ACTS = ["temper", "undo", "clean", "hellforge", "upgrade"] as const;

export type ForgeAct = (typeof FORGE_ACTS)[number];

/** Where a forgeable item sits in the save. */
export type ForgePlace = "inventory" | "equipped" | "weapon-swap" | "merc";

export type ForgeItem = {
	id: string;
	name: string;
	base: string | null;
	place: ForgePlace;
	rarity: string | null;
	type: string | null;
	/** Tempers held across the item's lines. */
	total: number;
	/** The item has been Hellforged. */
	hf: boolean;
	/** Times the item was upgraded through the Forge. */
	up: number;
	last: string | null;
};

export type ForgeResult = {
	ok: boolean;
	outcome?: string;
	error?: string;
	line?: string | null;
};

export type ForgeTargetOptions = { maxSteps: number; shouldStop: () => boolean };

export type ForgeTargetResult = { steps: number; lastOutcome: string | null };

/** How long an online action may stay pending before it is reported lost. */
const PENDING_TIMEOUT_MS = 10_000;
const POLL_MS = 100;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const num = (value: unknown, fallback = 0): number => {
	if (typeof value === "boolean" || value === null || value === undefined) return fallback;
	const n = typeof value === "number" ? value : Number(value);
	return Number.isFinite(n) ? n : fallback;
};

/** Cap a count at a sane non-negative integer. */
const count = (value: unknown): number => Math.max(0, Math.trunc(num(value)));

const PLACES = new Set<string>(["inventory", "equipped", "weapon-swap", "merc"]);

function placeOf(value: unknown): ForgePlace {
	const place = typeof value === "string" ? value : "";
	return PLACES.has(place) ? (place as ForgePlace) : "inventory";
}

function actionsOf(raw: any): ForgeActions {
	const sub = (name: string) => (raw && typeof raw[name] === "object" && raw[name]) || {};
	const temper = sub("temper");
	const undo = sub("undo");
	const clean = sub("clean");
	const hellforge = sub("hellforge");
	const upgrade = sub("upgrade");
	return {
		temper: {
			open: !!temper.open,
			full: !!temper.full,
			magic: !!temper.magic,
			cost: count(temper.cost),
		},
		undo: {
			open: !!undo.open,
			line: typeof undo.line === "string" ? undo.line : null,
			cost: count(undo.cost),
		},
		clean: { open: !!clean.open, cost: count(clean.cost) },
		hellforge: {
			open: !!hellforge.open,
			used: !!hellforge.used,
			failed: !!hellforge.failed,
			cost: count(hellforge.cost),
		},
		upgrade: {
			open: !!upgrade.open,
			cost: count(upgrade.cost),
			to: typeof upgrade.to === "string" ? upgrade.to : null,
		},
	};
}

function itemViewOf(raw: any): ForgeItemView | null {
	if (!raw || typeof raw !== "object" || typeof raw.id !== "string") return null;
	return {
		id: raw.id,
		name: typeof raw.name === "string" ? raw.name : raw.id,
		base: typeof raw.base === "string" ? raw.base : null,
		rarity: typeof raw.rarity === "string" ? raw.rarity : null,
		type: typeof raw.type === "string" ? raw.type : null,
	};
}

function essencesOf(raw: any): ForgeEssence[] {
	if (!Array.isArray(raw)) return [];
	return raw
		.filter((entry) => entry && typeof entry.base === "string")
		.map((entry) => ({ base: entry.base as string, count: count(entry.count) }));
}

/** Shape the FORGE_STATE_EXPR answer into the shared ForgeState. */
export function shapeForgeState(raw: any): ForgeState {
	const lines: ForgeLine[] = Array.isArray(raw?.lines)
		? raw.lines.map((line: any, index: number) => ({
				key:
					typeof line?.key === "string" && line.key.length > 0
						? line.key
						: `s${index}`,
				value: typeof line?.text === "string" ? line.text : String(line?.text ?? ""),
				tempers: count(line?.held),
				kept: !!line?.lit,
			}))
		: [];
	return {
		found: !!raw?.found,
		item: itemViewOf(raw?.item),
		lines,
		tempers: count(raw?.total),
		cap: count(raw?.cap),
		most: count(raw?.most),
		chance: num(raw?.chance),
		hellforged: !!raw?.hf,
		upgraded: count(raw?.up),
		last: typeof raw?.last === "string" ? raw.last : null,
		essences: essencesOf(raw?.essences),
		actions: actionsOf(raw),
	};
}

/** Every forgeable item in the save (the shelf). */
export async function forgeItems(game: Game): Promise<ForgeItem[]> {
	guard({ kind: "read", name: "forgeItems" });
	const data = await game.evaluate(FORGE_ITEMS_EXPR);
	const items = Array.isArray(data?.items) ? data.items : [];
	const out: ForgeItem[] = [];
	const seen = new Set<string>();
	for (const item of items) {
		if (!item || typeof item.id !== "string" || !item.id || seen.has(item.id)) continue;
		seen.add(item.id);
		out.push({
			id: item.id,
			name: typeof item.name === "string" && item.name ? item.name : item.id,
			base: typeof item.base === "string" ? item.base : null,
			place: placeOf(item.place),
			rarity: typeof item.rarity === "string" ? item.rarity : null,
			type: typeof item.type === "string" ? item.type : null,
			total: count(item.total),
			hf: !!item.hf,
			up: count(item.up),
			last: typeof item.last === "string" ? item.last : null,
		});
	}
	return out;
}

/** One item's Forge view: lines, tempers, cap and the action flags. */
export async function forgeState(game: Game, id: string): Promise<ForgeState> {
	guard({ kind: "read", name: "forgeState" });
	const data = await game.evaluate(forgeStateExpr(id));
	return shapeForgeState(data);
}

function lineMap(state: ForgeState): Record<string, number> {
	const out: Record<string, number> = {};
	for (const line of state.lines) out[line.key] = line.tempers;
	return out;
}

function essenceTotal(state: ForgeState): number {
	return state.essences.reduce((sum, entry) => sum + entry.count, 0);
}

/** True when anything the Forge tab shows differs between two snapshots. */
export function forgeChanged(before: ForgeState, after: ForgeState): boolean {
	const b = lineMap(before);
	const a = lineMap(after);
	for (const key of new Set([...Object.keys(b), ...Object.keys(a)])) {
		if ((b[key] ?? 0) !== (a[key] ?? 0)) return true;
	}
	return (
		before.tempers !== after.tempers ||
		before.hellforged !== after.hellforged ||
		before.upgraded !== after.upgraded ||
		essenceTotal(before) !== essenceTotal(after)
	);
}

/** Classify what one forge act did from the snapshots around it. */
export function inferOutcome(
	act: ForgeAct,
	before: ForgeState,
	after: ForgeState,
): { outcome: string; line: string | null } {
	if (act === "temper") {
		if (after.tempers > before.tempers) {
			const b = lineMap(before);
			const a = lineMap(after);
			let line: string | null = null;
			for (const key of Object.keys(a)) {
				if ((a[key] ?? 0) > (b[key] ?? 0)) {
					line = key;
					break;
				}
			}
			return { outcome: "took", line };
		}
		if (essenceTotal(after) < essenceTotal(before)) return { outcome: "missed", line: null };
		return { outcome: "unknown", line: null };
	}
	if (act === "undo") {
		return after.tempers < before.tempers
			? { outcome: "undone", line: null }
			: { outcome: "unknown", line: null };
	}
	if (act === "clean") {
		return before.tempers > 0 && after.tempers === 0
			? { outcome: "cleaned", line: null }
			: { outcome: "unknown", line: null };
	}
	if (act === "hellforge") {
		if (after.hellforged && !before.hellforged) {
			return { outcome: after.tempers === 0 ? "brick" : "god", line: null };
		}
		return { outcome: "unknown", line: null };
	}
	if (act === "upgrade") {
		return after.upgraded > before.upgraded
			? { outcome: "upgraded", line: null }
			: { outcome: "unknown", line: null };
	}
	return { outcome: "unknown", line: null };
}

/**
 * Run one forge act and settle an online (pending) result.
 *
 * The act is dispatched through the 1-RTT step expression, which reads the
 * item view and calls the game's own `act` in one evaluate. Offline the game
 * answers at once with an outcome or an error. Online it answers `pending`
 * and the result lands in the save a moment later, so the item view is
 * polled until it changes (or 10 s pass) and the outcome is inferred from
 * the difference.
 *
 * An unknown act throws before anything reaches the game. `opts.shouldStop`
 * (the stop latch) is checked before dispatch and between polls.
 */
export async function forge(
	game: Game,
	id: string,
	act: ForgeAct,
	opts: { shouldStop?: () => boolean } = {},
): Promise<ForgeResult> {
	if (!FORGE_ACTS.includes(act)) {
		throw new Error(
			`unknown forge act ${JSON.stringify(act)}; expected one of ${FORGE_ACTS.join(", ")}`,
		);
	}
	guard({ kind: "game-api", name: "forge" });
	if (opts.shouldStop?.()) return { ok: false, error: "stopped" };

	const step = await game.evaluate(forgeStepExpr(id, act));
	if (!step || !step.found) return { ok: false, error: "gone" };
	const before = shapeForgeState(step.before);
	const res = step.res ?? {};
	if (res.ok) {
		return {
			ok: true,
			outcome: typeof res.outcome === "string" ? res.outcome : undefined,
			line: typeof res.line === "string" ? res.line : null,
		};
	}
	const error = typeof res.error === "string" && res.error ? res.error : "unknown";
	if (error !== "pending") return { ok: false, error };

	const deadline = Date.now() + PENDING_TIMEOUT_MS;
	for (;;) {
		if (opts.shouldStop?.()) return { ok: false, error: "stopped" };
		const after = await forgeState(game, id);
		if (!after.found) return { ok: false, error: "gone" };
		if (forgeChanged(before, after)) {
			const landed = inferOutcome(act, before, after);
			return { ok: true, outcome: landed.outcome, line: landed.line };
		}
		if (Date.now() >= deadline) return { ok: false, error: "no_answer" };
		await sleep(POLL_MS);
	}
}

/**
 * Temper one item toward a keep list, at most `opts.maxSteps` forge calls.
 *
 * Each round reads the item, tempers once while it is under the cap, and -
 * when the landed line is not kept - undoes it so the next round can reroll.
 * A temper that does not land (`missed`, `brick`, an error) stops the loop
 * instead of being retried; a successful undo is housekeeping and continues.
 * `opts.shouldStop` ends the loop between calls (the stop latch).
 */
export async function forgeTarget(
	game: Game,
	id: string,
	keep: string[],
	opts: ForgeTargetOptions,
): Promise<ForgeTargetResult> {
	const keepSet = new Set(keep);
	let steps = 0;
	let lastOutcome: string | null = null;
	while (steps < opts.maxSteps) {
		if (opts.shouldStop()) break;
		const state = await forgeState(game, id);
		if (!state.found) {
			lastOutcome = "gone";
			break;
		}
		if (state.cap > 0 && state.tempers >= state.cap) break;
		if (!state.actions.temper.open) break;

		const result = await forge(game, id, "temper", { shouldStop: opts.shouldStop });
		steps += 1;
		lastOutcome = result.outcome ?? result.error ?? null;
		if (!result.ok || lastOutcome !== "took") break;

		if (result.line && !keepSet.has(result.line)) {
			const undo = await forge(game, id, "undo", { shouldStop: opts.shouldStop });
			steps += 1;
			lastOutcome = undo.outcome ?? undo.error ?? null;
			if (!undo.ok || lastOutcome !== "undone") break;
		}
	}
	return { steps, lastOutcome };
}
