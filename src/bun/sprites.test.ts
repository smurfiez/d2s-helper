import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { gameDataDir, SpriteTable } from "./sprites";

const dirs: string[] = [];

afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "d2s-sprites-"));
	dirs.push(dir);
	return dir;
}

const CAP_PNG = Buffer.from("cap-png-bytes");
const UNIQUE_CAP_PNG = Buffer.from("unique-cap-png-bytes");

const dataUri = (bytes: Buffer): string => `data:image/png;base64,${bytes.toString("base64")}`;

/** A game data dir: items.json plus the PNGs it points at. */
function installData(): string {
	const dir = tempDir();
	mkdirSync(join(dir, "items"), { recursive: true });
	writeFileSync(join(dir, "items", "invcap.png"), CAP_PNG);
	writeFileSync(join(dir, "items", "uniquecap.png"), UNIQUE_CAP_PNG);
	writeFileSync(
		join(dir, "items.json"),
		JSON.stringify({
			bases: { Cap: { inv: [{ file: "items/invcap.png", width: 56, height: 56 }] } },
			uniques: { "Cap of Ages": { inv: [{ file: "items/uniquecap.png" }] } },
			sets: {},
			gems: {},
			runes: {},
			quest: {},
			pickups: {},
			objects: {},
			gemSocket: {},
		}),
	);
	return dir;
}

describe("gameDataDir", () => {
	test("darwin uses the game's Application Support data dir", () => {
		expect(gameDataDir("darwin", "/Users/u", "/unused")).toBe(
			"/Users/u/Library/Application Support/D2 Survivors/d2",
		);
	});

	test("win32 uses the game's AppData data dir", () => {
		expect(gameDataDir("win32", "C:\\Users\\u", "C:\\Users\\u\\AppData\\Roaming")).toBe(
			"C:\\Users\\u\\AppData\\Roaming\\D2 Survivors\\d2",
		);
	});
});

describe("SpriteTable", () => {
	test("resolves a base name to a data URI", () => {
		const table = new SpriteTable(installData());
		expect(table.spriteFor(null, "Cap")).toBe(dataUri(CAP_PNG));
	});

	test("a unique name wins over its base", () => {
		const table = new SpriteTable(installData());
		expect(table.spriteFor("Cap of Ages", "Cap")).toBe(dataUri(UNIQUE_CAP_PNG));
	});

	test("refuses a path that leaves the data dir", () => {
		const dir = installData();
		const outside = join(dir, "..", "secret.png");
		writeFileSync(outside, Buffer.from("secret"));
		try {
			writeFileSync(
				join(dir, "items.json"),
				JSON.stringify({ bases: { Cap: { inv: [{ file: "../secret.png" }] } } }),
			);
			const table = new SpriteTable(dir);
			expect(table.spriteFor("Cap", null)).toBeNull();
		} finally {
			unlinkSync(outside);
		}
	});

	test("a missing PNG returns null", () => {
		const dir = tempDir();
		writeFileSync(
			join(dir, "items.json"),
			JSON.stringify({ bases: { Cap: { inv: [{ file: "items/nope.png" }] } } }),
		);
		expect(new SpriteTable(dir).spriteFor("Cap", null)).toBeNull();
	});

	test("a missing items.json returns null instead of throwing", () => {
		expect(new SpriteTable(tempDir()).spriteFor("Cap", "Cap")).toBeNull();
	});

	test("repeated lookups return the cached URI", () => {
		const dir = installData();
		const table = new SpriteTable(dir);
		const first = table.spriteFor(null, "Cap");
		unlinkSync(join(dir, "items", "invcap.png"));
		expect(table.spriteFor(null, "Cap")).toBe(first);
	});
});
