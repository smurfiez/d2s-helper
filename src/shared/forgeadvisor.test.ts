import { describe, expect, test } from "bun:test";

import {
	estimateForge,
	suggestLines,
	type ForgeActions,
	type ForgeState,
} from "./forgeadvisor";

const actions: ForgeActions = {
	temper: { open: true, full: false, magic: false, cost: 1 },
	undo: { open: false, line: null, cost: 3 },
	clean: { open: false, cost: 1 },
	hellforge: { open: true, used: false, failed: false, cost: 0 },
	upgrade: { open: false, cost: 0, to: null },
};

/** `cap(10)` reads as the item's temper cap in the test setup below. */
const cap = (n: number): number => n;

/** Two lines holding `held` tempers each, on an item capped at `capValue`. */
function linesAt(held: number[], capValue: number): ForgeState {
	return {
		found: true,
		item: {
			id: "i1",
			name: "Thunderstroke",
			base: "Matriarchal Javelin",
			rarity: "unique",
			type: "javelin",
		},
		lines: held.map((tempers, index) => ({
			key: `s${index}`,
			value: `line ${index}`,
			tempers,
			kept: false,
		})),
		tempers: held.reduce((sum, n) => sum + n, 0),
		cap: capValue,
		most: Math.max(0, ...held),
		chance: 1,
		hellforged: false,
		upgraded: 0,
		last: null,
		essences: [{ base: "Burning Essence of Terror", count: 40 }],
		actions,
	};
}

const stateWith = (state: ForgeState): ForgeState => state;

describe("estimateForge", () => {
	test("counts attempts to cap kept lines", () => {
		// 2 lines, 6 tempers held, cap 10: 4 slots remain. Keeping only s0
		// hits a kept line half the time, so 4 / (1 * 1/2) = 8 attempts.
		expect(estimateForge(stateWith(linesAt([2, 4], cap(10))), ["s0"]).temperAttempts).toBe(8);
	});

	test("keeping every line is one attempt per remaining slot", () => {
		expect(estimateForge(linesAt([2, 4], 10), ["s0", "s1"]).temperAttempts).toBe(4);
	});

	test("half the odds double the attempts", () => {
		const state = { ...linesAt([2, 4], 10), chance: 0.5 };
		expect(estimateForge(state, ["s0"]).temperAttempts).toBe(16);
	});

	test("a percentage chance is read as a percentage", () => {
		const percent = { ...linesAt([0, 0], 10), chance: 50 };
		const fraction = { ...linesAt([0, 0], 10), chance: 0.5 };
		expect(estimateForge(percent, ["s0"]).temperAttempts).toBe(
			estimateForge(fraction, ["s0"]).temperAttempts,
		);
	});

	test("no kept line cannot make progress", () => {
		expect(estimateForge(linesAt([2, 4], 10), []).temperAttempts).toBe(0);
	});

	test("at cap no attempts remain", () => {
		expect(estimateForge(linesAt([5, 5], 10), ["s0"]).temperAttempts).toBe(0);
	});

	test("Hellforge is ready only at cap and before it runs", () => {
		expect(estimateForge(linesAt([5, 5], 10), ["s0"]).hellforgeReady).toBe(true);
		expect(estimateForge(linesAt([4, 5], 10), ["s0"]).hellforgeReady).toBe(false);
		expect(
			estimateForge({ ...linesAt([5, 5], 10), hellforged: true }, ["s0"]).hellforgeReady,
		).toBe(false);
		expect(
			estimateForge(
				{
					...linesAt([5, 5], 10),
					actions: { ...actions, hellforge: { ...actions.hellforge, open: false } },
				},
				["s0"],
			).hellforgeReady,
		).toBe(false);
	});
});

describe("suggestLines", () => {
	test("ranks lines by BiS value, best first", () => {
		const state = linesAt([1, 2], 10);
		expect(suggestLines(state, { s0: 3, s1: 9 })).toEqual(["s1", "s0"]);
	});

	test("ignores lines with no value or a zero value", () => {
		const state = linesAt([1, 2], 10);
		expect(suggestLines(state, { s0: 0, s1: 4 })).toEqual(["s1"]);
		expect(suggestLines(state, {})).toEqual([]);
	});

	test("matches by display text when the key is not scored", () => {
		const state = linesAt([1], 10);
		expect(suggestLines(state, { "line 0": 5 })).toEqual(["s0"]);
	});

	test("ties break toward the line already holding tempers, then key", () => {
		const state = linesAt([1, 3], 10);
		expect(suggestLines(state, { s0: 5, s1: 5 })).toEqual(["s1", "s0"]);
	});
});
