import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { JsRandom, MASK, imul, murmur, prngStep } from "./jsprng";
import { h1Stream, predictWave1, weightedSample } from "./craftsim";

// The fixtures are exported from the d2 repo (tools/export_lite_fixtures.py)
// and checked in under fixtures/. They are the only source of game math here.

const DIR = join(import.meta.dir, "../../fixtures");

type CraftVectors = {
	inputs: { streamSeed: number; wave1Seed: number; wave1Cls: string };
	outputs: {
		draws: number[];
		wave1: string[];
		cases: { cls: string; seed: number; mf: number; picks: number[]; waves: { offer: { line: string; tier: number; handicap: unknown }[]; deals: number }[] }[];
	};
};

const craftVectors = JSON.parse(readFileSync(join(DIR, "craft-vectors.json"), "utf-8")) as CraftVectors;

// Wave-1 base pool for the amazon, from the reference implementation
// (bot/cockpit.py CRAFT_BASES_BY_CLASS in the d2 repo). The exported
// craftdata carries affix pools and base combos, but not these per-class
// wave-1 lists, so the pool stays a test input here; the expected pick list
// comes from the fixture.
const AMAZON_BASES = [
	"War Spear",
	"Fuscina",
	"War Fork",
	"Yari",
	"Lance",
	"Edge Bow",
	"Razor Bow",
	"Cedar Bow",
	"Double Bow",
	"Short Siege Bow",
	"Large Siege Bow",
	"Rune Bow",
	"Gothic Bow",
	"Arbalest",
	"Siege Crossbow",
	"Ballista",
	"Chu-Ko-Nu",
	"War Hat",
	"Sallet",
	"Casque",
	"Basinet",
	"Winged Helm",
	"Grand Crown",
	"Death Mask",
	"Ghost Armor",
	"Serpentskin Armor",
	"Demonhide Armor",
	"Trellised Armor",
	"Linked Mail",
	"Tigulated Mail",
	"Mesh Armor",
	"Cuirass",
	"Russet Armor",
	"Templar Coat",
	"Sharktooth Armor",
	"Embossed Plate",
	"Chaos Armor",
	"Ornate Plate",
	"Mage Plate",
	"Defender",
	"Round Shield",
	"Scutum",
	"Dragon Shield",
	"Pavise",
	"Ancient Shield",
	"Demonhide Gloves",
	"Sharkskin Gloves",
	"Heavy Bracers",
	"Battle Gauntlets",
	"War Gauntlets",
	"Demonhide Boots",
	"Sharkskin Boots",
	"Mesh Boots",
	"Battle Boots",
	"War Boots",
	"Demonhide Sash",
	"Sharkskin Belt",
	"Mesh Belt",
	"Battle Belt",
	"War Belt",
	"Grim Helm",
	"Grim Shield",
	"Barbed Shield",
	"War Javelin",
	"Great Pilum",
	"Simbilan",
	"Spiculum",
	"Harpoon",
	"Tiara",
	"Jo Staff",
	"Quarterstaff",
	"Cedar Staff",
	"Gothic Staff",
	"Rune Staff",
	"Ashwood Bow",
	"Ceremonial Bow",
	"Ceremonial Spear",
	"Ceremonial Pike",
	"Ceremonial Javelin",
	"Ring",
	"Amulet",
	"Arrows",
	"Bolts",
];

test("h1 stream matches the exported golden draws", () => {
	const rng = h1Stream(craftVectors.inputs.streamSeed, 0, 0);
	expect(craftVectors.outputs.draws.map(() => rng())).toEqual(craftVectors.outputs.draws);
});

test("wave-1 prediction matches the exported golden list", () => {
	expect(predictWave1(craftVectors.inputs.wave1Seed, craftVectors.inputs.wave1Cls, { amazon: AMAZON_BASES }))
		.toEqual(craftVectors.outputs.wave1);
});

test("the golden wave-1 list is the first offer of the first golden case", () => {
	const first = craftVectors.outputs.cases[0];
	expect(first.waves[0].offer.map((card) => card.line)).toEqual(craftVectors.outputs.wave1);
});

test("wave-1 prediction is empty for unknown classes or empty pools", () => {
	expect(predictWave1(12345, "nope", { amazon: AMAZON_BASES })).toEqual([]);
	expect(predictWave1(12345, "amazon", { amazon: [] })).toEqual([]);
});

test("weighted sampling matches the reference sampler", () => {
	const pool = ["a", "b", "c"];
	expect(weightedSample(pool, () => 1, 1, () => 0)).toEqual(["a"]);
	expect(weightedSample(pool, () => 1, 1, () => 1 / 3)).toEqual(["b"]);
	expect(weightedSample(pool, () => 1, 1, () => 0.999999)).toEqual(["c"]);
	expect(weightedSample(pool, () => 1, 5, () => 0)).toEqual(["a", "b", "c"]);
	// The pool is not mutated.
	expect(pool).toEqual(["a", "b", "c"]);
	// Weights steer the pick: 1.25 is below the first item's weight of 1.5.
	expect(weightedSample(["Ring", "Sword"], (name) => (name === "Ring" ? 1.5 : 1), 1, () => 0.5)).toEqual(["Ring"]);
	expect(weightedSample(["Ring", "Sword"], (name) => (name === "Ring" ? 1.5 : 1), 1, () => 0.61)).toEqual(["Sword"]);
});

test("murmur hashes uint32 inputs and returns uint32", () => {
	for (const seed of [0, 1, 12345, 0x7fffffff, 0xffffffff]) {
		const h = murmur(seed);
		expect(Number.isInteger(h)).toBe(true);
		expect(h).toBeGreaterThanOrEqual(0);
		expect(h).toBeLessThanOrEqual(MASK);
	}
	expect(murmur(0)).toBe(0);
});

test("imul matches JS 32-bit wrapping multiplication", () => {
	expect(imul(0xffffffff, 0xffffffff)).toBe(1);
	expect(imul(65536, 65536)).toBe(0);
	expect(imul(123456789, 987654321)).toBe(Math.imul(123456789, 987654321) >>> 0);
});

test("prngStep is a deterministic mulberry32 step", () => {
	const first = prngStep(12345);
	expect(first).toEqual(prngStep(12345));
	expect(Number.isInteger(first.next)).toBe(true);
	expect(first.next).toBeGreaterThanOrEqual(0);
	expect(first.next).toBeLessThanOrEqual(MASK);
	expect(first.value).toBeGreaterThanOrEqual(0);
	expect(first.value).toBeLessThan(1);
	const second = prngStep(first.next);
	expect(second.next).not.toBe(first.next);
});

test("JsRandom walks the same states as prngStep, including seeds above 2^31", () => {
	for (const seed of [0, 16, 12345, 2884381173, 0xffffffff]) {
		const rng = new JsRandom(seed);
		let state = seed >>> 0;
		for (let i = 0; i < 4; i++) {
			const step = prngStep(state);
			expect(rng.next()).toBe(step.value);
			state = step.next;
		}
	}
});
