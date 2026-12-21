import { expect, test } from "bun:test";
import { join } from "node:path";

import { loadFixtures, stampMismatch } from "./fixtures";

const DIR = join(import.meta.dir, "../../fixtures");

test("loads the checked-in fixtures and parses the build stamp", () => {
	const f = loadFixtures(DIR);
	expect(f.stamp.gameBuild).toMatch(/^\d{4}\.\d{4}\.\d+$/);
	expect(f.stamp.appSha256).toMatch(/^[0-9a-f]{64}$/);
	expect(f.craftVectors.outputs.draws).toHaveLength(8);
	expect(f.craftVectors.outputs.cases.length).toBeGreaterThan(0);
	expect(Object.keys(f.footprints.bases).length).toBeGreaterThan(0);
	expect(f.sortVectors.cases.length).toBeGreaterThan(0);
});

test("stamp mismatch is only reported when a different build is known", () => {
	const f = loadFixtures(DIR);
	expect(stampMismatch(f, null)).toBe(false);
	expect(stampMismatch(f, f.stamp.gameBuild)).toBe(false);
	expect(stampMismatch(f, "2000.0101.1")).toBe(true);
});
