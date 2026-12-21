import { describe, expect, test } from "bun:test";
import {
	armWhile,
	formatState,
	queueOrder,
	stopKeydown,
	windowSizeFor,
	type QueueCard,
	type Snapshot,
} from "./viewmodel";

const attached: Pick<Snapshot, "attached" | "act" | "tier" | "siege" | "craft"> = {
	attached: true,
	act: 3,
	tier: 7,
	siege: false,
	craft: false,
};

describe("formatState", () => {
	test("detached reads as not attached", () => {
		expect(formatState({ ...attached, attached: false })).toBe("not attached");
	});

	test("act in roman numerals, tier in arabic", () => {
		expect(formatState(attached)).toBe("III·7");
		expect(formatState({ ...attached, act: 4 })).toBe("IV·7");
		expect(formatState({ ...attached, act: 9 })).toBe("IX·7");
		expect(formatState({ ...attached, act: 14 })).toBe("XIV·7");
	});

	test("missing act or tier is a question mark", () => {
		expect(formatState({ ...attached, act: null })).toBe("?·7");
		expect(formatState({ ...attached, tier: null })).toBe("III·?");
	});

	test("siege and craft screens are appended", () => {
		expect(formatState({ ...attached, siege: true })).toBe("III·7 · siege");
		expect(formatState({ ...attached, craft: true })).toBe("III·7 · craft");
		expect(formatState({ ...attached, siege: true, craft: true })).toBe(
			"III·7 · siege · craft",
		);
	});
});

const levelup = (index: number): QueueCard => ({
	kind: "levelup",
	cards: [{ index, name: `card ${index}`, text: "" }],
});
const door = (): QueueCard => ({ kind: "siege-door", doors: [{ index: 0, flag: "cow" }] });
const boon = (): QueueCard => ({ kind: "siege-boon", cards: [] });
const craft = (): QueueCard => ({ kind: "craft-offer", cards: [] });
const cleared = (): QueueCard => ({
	kind: "tier-cleared",
	portals: [{ index: 1, way: "next" }],
});

describe("queueOrder", () => {
	test("levelup, then siege, then craft, then tier cleared", () => {
		const input = [cleared(), craft(), boon(), door(), levelup(1)];
		expect(queueOrder(input).map((card) => card.kind)).toEqual([
			"levelup",
			"siege-boon",
			"siege-door",
			"craft-offer",
			"tier-cleared",
		]);
	});

	test("keeps input order inside a kind", () => {
		const first = levelup(1);
		const second = levelup(2);
		expect(queueOrder([second, first])).toEqual([second, first]);
	});

	test("does not mutate the input", () => {
		const input = [cleared(), levelup(1)];
		queueOrder(input);
		expect(input[0]!.kind).toBe("tier-cleared");
	});

	test("empty queue stays empty", () => {
		expect(queueOrder([])).toEqual([]);
	});
});

describe("stopKeydown", () => {
	const key = (k: string, repeat = false) => ({ key: k, repeat }) as KeyboardEvent;

	test("Escape latches the watcher", () => {
		expect(stopKeydown(key("Escape"))).toBe(true);
	});

	test("held Escape does not latch twice", () => {
		expect(stopKeydown(key("Escape", true))).toBe(false);
	});

	test("other keys and modifiers keep running", () => {
		expect(stopKeydown(key("a"))).toBe(false);
		expect(stopKeydown(key("Enter"))).toBe(false);
	});
});

describe("armWhile", () => {
	test("armed only while the game page is visible", () => {
		expect(armWhile(true)).toBe(true);
		expect(armWhile(false)).toBe(false);
	});

	test("the stop latch outranks visibility", () => {
		expect(armWhile(true, true)).toBe(false);
		expect(armWhile(false, true)).toBe(false);
		expect(armWhile(true, false)).toBe(true);
	});
});

describe("windowSizeFor", () => {
	test("compact is the small helper window", () => {
		expect(windowSizeFor("compact")).toEqual({ width: 380, height: 560 });
	});

	test("expanded is the pre-maximize fallback size", () => {
		expect(windowSizeFor("expanded")).toEqual({ width: 1100, height: 760 });
	});
});
