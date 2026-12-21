import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
	CRAFT_BASES_BY_CLASS,
	applyCraftStep,
	dealOffer,
	keepSuggestions,
	newCraftState,
	planCraft,
	renderEntry,
	seedFingerprint,
	verifyWave,
	wave1Offer,
	type CraftData,
} from "./craftplan";
import { predictWave1 } from "./craftsim";

// The fixtures are exported from the d2 repo (tools/export_lite_fixtures.py)
// and checked in under fixtures/. They are the only source of game math here.

const DIR = join(import.meta.dir, "../../fixtures");
const data = JSON.parse(readFileSync(join(DIR, "craftdata.json"), "utf-8")) as CraftData;
const vectors = JSON.parse(readFileSync(join(DIR, "craft-vectors.json"), "utf-8")) as {
	inputs: { streamSeed: number; wave1Seed: number; wave1Cls: string };
	outputs: {
		draws: number[];
		wave1: string[];
		cases: {
			cls: string;
			seed: number;
			mf: number;
			picks: number[];
			waves: { offer: { line: string; tier: number; handicap: unknown }[]; deals: number }[];
		}[];
	};
};

test("rendered entry lines match the exported goldens", () => {
	const entries = data["entries"] as any[];
	const goldens = data["render_goldens"] as any[];
	expect(goldens.length).toBeGreaterThan(0);
	for (const golden of goldens) {
		const entry = entries[golden.e];
		expect(entry).toBeDefined();
		expect(renderEntry(entry, golden.tier, golden.level, data)).toEqual(golden.texts);
	}
});

test("wave-1 prediction matches the golden offer of the first case", () => {
	const first = vectors.outputs.cases[0]!;
	expect(predictWave1(first.seed, first.cls, CRAFT_BASES_BY_CLASS)).toEqual(
		first.waves[0]!.offer.map((card) => card.line),
	);
	expect(wave1Offer(first.cls, first.seed, 0)).toEqual(first.waves[0]!.offer.map((card) => card.line));
});

test("offers, tiers and handicaps replay the golden craft cases", () => {
	for (const golden of vectors.outputs.cases) {
		const state = newCraftState(golden.cls, golden.seed, golden.mf);
		for (let wave = 0; wave < golden.waves.length; wave++) {
			const expected = golden.waves[wave]!;
			dealOffer(state, data);
			expect(state.deals).toBe(expected.deals);
			expect(state.offer).toEqual(expected.offer as any);
			expect(applyCraftStep(state, { kind: "pick", card: golden.picks[wave]! }, data)).toBeNull();
		}
	}
});

test("the planner is deterministic for a fixed budget", () => {
	const args = {
		seed: 16,
		magicFind: 0,
		keep: ["s0"],
		budget: { expansions: 2000, labels: 50 },
		data,
		cls: "amazon",
		base: "Russet Armor",
	};
	const a = planCraft(args);
	const b = planCraft(args);
	expect(a).toEqual(b);
});

test("an exhausted budget is labeled honestly", () => {
	const p = planCraft({
		seed: 16,
		magicFind: 0,
		keep: ["s0"],
		budget: { expansions: 1, labels: 1 },
		data,
		cls: "amazon",
		base: "Russet Armor",
	});
	expect(p.label).toBe("BUDGET_EXHAUSTED");
});

test("without craft data nothing is claimed proven", () => {
	const p = planCraft({ seed: 16, magicFind: 0, keep: ["s0"], budget: { expansions: 10, labels: 10 } });
	expect(p.label).toBe("BUDGET_EXHAUSTED");
	expect(p.picks).toEqual([]);
});

test("an empty keep list is trivially optimal", () => {
	const p = planCraft({ seed: 1, magicFind: 0, keep: [], budget: { expansions: 1, labels: 1 } });
	expect(p.label).toBe("PROVEN_OPTIMAL");
	expect(p.picks).toEqual([]);
});

test("a reachable keep line yields a proven plan with picks", () => {
	const p = planCraft({
		seed: 12345,
		magicFind: 0,
		keep: ["Enhanced Defense"],
		base: "Russet Armor",
		cls: "amazon",
		budget: { expansions: 20000, labels: 10000 },
		data,
	});
	expect(p.label).toBe("PROVEN_OPTIMAL");
	expect(p.picks.length).toBeGreaterThan(0);
	expect(p.picks[0]!.wave).toBe(1);
	for (const pick of p.picks) {
		expect(pick.wave).toBeGreaterThanOrEqual(1);
		expect(pick.wave).toBeLessThanOrEqual(7);
		expect(pick.card).toBeGreaterThanOrEqual(0);
	}
	expect(p.waves.length).toBeGreaterThan(0);
});

test("a resumed plan only covers waves still ahead", () => {
	const state = newCraftState("amazon", 12345, 0);
	dealOffer(state, data);
	expect(applyCraftStep(state, { kind: "pick", card: 2 }, data)).toBeNull();
	const picks = state.picks.slice();
	const p = planCraft({
		seed: 12345,
		magicFind: 0,
		keep: ["Enhanced Defense"],
		cls: "amazon",
		budget: { expansions: 20000, labels: 10000 },
		data,
		from: { picks, deals: 0 },
	});
	expect(p.picks.length).toBeGreaterThan(0);
	for (const pick of p.picks) expect(pick.wave).toBeGreaterThanOrEqual(2);
	for (const wave of p.waves) expect(wave.wave).toBeGreaterThanOrEqual(2);
});

test("verifyWave compares offers card for card", () => {
	expect(verifyWave(["Spiculum", "Simbilan"], ["Spiculum", "Simbilan"])).toBe(true);
	expect(verifyWave(["Spiculum", "Simbilan"], ["Spiculum", "Cuirass"])).toBe(false);
	expect(verifyWave(["Spiculum"], ["Spiculum", "Simbilan"])).toBe(false);
	expect(verifyWave([], [])).toBe(true);
	expect(verifyWave([" Spiculum "], ["Spiculum"])).toBe(true);
});

test("keep suggestions come from the rendered pool", () => {
	const lines = keepSuggestions(data, "amazon", "Russet Armor");
	expect(lines.length).toBeGreaterThan(0);
	expect(new Set(lines).size).toBe(lines.length);
});

test("the seed fingerprint is two mono groups of the full value", () => {
	expect(seedFingerprint(0x3f9ac21e)).toBe("3f9a c21e");
	expect(seedFingerprint(1)).toBe("0000 0001");
});
