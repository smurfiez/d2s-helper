import { readFileSync } from "node:fs";
import { join } from "node:path";

// The fixture files are exported from the d2 repo
// (tools/export_lite_fixtures.py) and checked in under fixtures/.
// They are the only source of game math in this app - nothing here
// re-derives a formula.

export type BuildStamp = { gameBuild: string; appSha256: string };

export type CraftVectors = {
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

export type SortVectors = {
	cases: {
		container: string;
		cls: string;
		items: { id: string; x: number; y: number }[];
		targets: Record<string, [number, number]>;
		grid: [number, number];
		sizes: Record<string, [number, number]>;
		expected: { commands: unknown[]; blocked: string[] };
	}[];
};

export type Footprints = { cell: number; bases: Record<string, [number, number]> };

export type Fixtures = {
	stamp: BuildStamp;
	craftVectors: CraftVectors;
	sortVectors: SortVectors;
	footprints: Footprints;
	craftdata: unknown;
};

let cache: { dir: string; fixtures: Fixtures } | null = null;

function readJson<T>(dir: string, name: string): T {
	return JSON.parse(readFileSync(join(dir, name), "utf-8")) as T;
}

export function loadFixtures(dir: string): Fixtures {
	if (cache && cache.dir === dir) return cache.fixtures;
	const fixtures: Fixtures = {
		stamp: readJson<BuildStamp>(dir, "build-stamp.json"),
		craftVectors: readJson<CraftVectors>(dir, "craft-vectors.json"),
		sortVectors: readJson<SortVectors>(dir, "sort-vectors.json"),
		footprints: readJson<Footprints>(dir, "footprints.json"),
		craftdata: readJson<unknown>(dir, "craftdata.json"),
	};
	cache = { dir, fixtures };
	return fixtures;
}

export function stampMismatch(fixtures: Fixtures, runningBuild: string | null): boolean {
	return runningBuild !== null && runningBuild !== fixtures.stamp.gameBuild;
}
