// Forge advisor: pure keep-line decisions over one Forge view.
//
// The shapes here are shared by the bun forge wrapper (which reads them out
// of the game) and the mainview card (which renders them). Nothing in this
// module talks to the game: it only reasons about a snapshot.

/** One line on the item's anvil view. */
export type ForgeLine = {
	/** Stable line key from the game (`s0`, `m1`, ...). */
	key: string;
	/** Display text, e.g. "+6 All Skills". */
	value: string;
	/** Tempers currently held on this line. */
	tempers: number;
	/** The anvil view reports the line as kept/active. */
	kept: boolean;
};

/** Per-action availability, straight from the anvil view. */
export type ForgeActions = {
	temper: { open: boolean; full: boolean; magic: boolean; cost: number };
	undo: { open: boolean; line: string | null; cost: number };
	clean: { open: boolean; cost: number };
	hellforge: { open: boolean; used: boolean; failed: boolean; cost: number };
	upgrade: { open: boolean; cost: number; to: string | null };
};

export type ForgeItemView = {
	id: string;
	name: string;
	base: string | null;
	rarity: string | null;
	type: string | null;
};

export type ForgeEssence = { base: string; count: number };

/** One reading of an item's Forge view. */
export type ForgeState = {
	found: boolean;
	item: ForgeItemView | null;
	lines: ForgeLine[];
	/** Tempers held across all lines (the game's `total`). */
	tempers: number;
	/** Temper cap for the item. */
	cap: number;
	/** Highest temper count on any one line. */
	most: number;
	/** Odds (0..1) that a temper lands on a line, from the game. */
	chance: number;
	hellforged: boolean;
	/** How many times the item was upgraded through the Forge. */
	upgraded: number;
	/** The item's last forge record, if any. */
	last: string | null;
	essences: ForgeEssence[];
	actions: ForgeActions;
};

export type ForgeEstimate = {
	/** Expected temper attempts to cap the kept lines. */
	temperAttempts: number;
	/** Every kept line is capped and Hellforge has not run yet. */
	hellforgeReady: boolean;
};

const clamp01 = (n: number): number => Math.min(1, Math.max(0, n));

/** Chance as a fraction: the game gives 0..1, but a percentage is accepted too. */
function chanceFraction(chance: number): number {
	if (!Number.isFinite(chance) || chance <= 0) return 0;
	return clamp01(chance > 1 ? chance / 100 : chance);
}

/**
 * Expected temper attempts to cap the kept lines.
 *
 * Each attempt adds one temper to a uniformly random line and only succeeds
 * at the game's `chance`; a kept line is hit with probability
 * `kept / lines`. With `p = chance * kept / lines`, filling the remaining
 * `cap - tempers` slots takes `remaining / p` attempts in expectation. No
 * kept line (or no chance at all) cannot make progress, so the estimate is 0
 * and Hellforge readiness still reports honestly.
 *
 * Hellforge is ready when the item is at its cap and has not been
 * Hellforged yet - the anvil's own action flag gates the press.
 */
export function estimateForge(state: ForgeState, keep: string[]): ForgeEstimate {
	const kept = new Set(keep);
	const lines = state.lines.filter((line) => kept.has(line.key));
	const cap = Math.max(0, Math.trunc(state.cap));
	const tempers = Math.max(0, Math.trunc(state.tempers));
	const remaining = Math.max(cap - tempers, 0);
	const n = state.lines.length;
	const k = lines.length;
	const share = n > 0 ? k / n : k > 0 ? 1 : 0;
	const probability = chanceFraction(state.chance) * share;
	const temperAttempts =
		remaining === 0 ? 0 : probability > 0 ? Math.ceil(remaining / probability) : 0;
	const hellforgeReady =
		cap > 0 &&
		tempers >= cap &&
		!state.hellforged &&
		state.actions.hellforge.open;
	return { temperAttempts, hellforgeReady };
}

/**
 * Line keys worth keeping, best first.
 *
 * `bisValues` scores a line (higher is better); a line is scored by its key
 * first, then by its display text, so a caller can pass either `s0`-style
 * keys or the stat names from a BiS loadout. Only positive scores are
 * suggested; ties break toward the line that already holds more tempers,
 * then by key so the order is stable.
 */
export function suggestLines(state: ForgeState, bisValues: Record<string, number>): string[] {
	const scored: { key: string; score: number; tempers: number }[] = [];
	for (const line of state.lines) {
		const score = bisValues[line.key] ?? bisValues[line.value] ?? 0;
		if (!Number.isFinite(score) || score <= 0) continue;
		scored.push({ key: line.key, score, tempers: line.tempers });
	}
	scored.sort(
		(a, b) => b.score - a.score || b.tempers - a.tempers || a.key.localeCompare(b.key),
	);
	return scored.map((entry) => entry.key);
}
