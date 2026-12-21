import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Toggle } from "./settings";
import { SettingsStore, defaultSettings } from "./settings";

const DEFAULTS = defaultSettings("darwin", "/Users/u", "/Users/u/Library/Application Support");

function tempDir(): string {
	return mkdtempSync(join(tmpdir(), "d2s-settings-"));
}

test("darwin defaults point at the installed app and the existing CDP profile", () => {
	const s = defaultSettings("darwin", "/Users/u", "/Users/u/Library/Application Support");
	expect(s.gamePath).toBe("/Applications/D2 Survivors.app");
	expect(s.profileDir).toBe("/Users/u/Library/Application Support/D2 Survivors CDP");
	expect(s.cdpPort).toBe(9333);
	expect(s.advancePolicy).toBe("next");
	expect(s.toggles).toEqual({ advance: true, siegeAuto: true, craftQueue: true, levelUpNotify: true });
	expect(s.siegePrefs).toEqual({ doors: ["cow", "thief"] });
	expect(s.forgeKeep).toEqual({});
	expect(s.craftQueue).toEqual([]);
	expect(s.alwaysOnTop).toBe(false);
});

test("win32 defaults use %APPDATA% and a null game path until detected", () => {
	const s = defaultSettings("win32", "C:\\Users\\u", "C:\\Users\\u\\AppData\\Roaming");
	expect(s.gamePath).toBeNull();
	expect(s.profileDir).toBe("C:\\Users\\u\\AppData\\Roaming\\d2-lite\\game-profile");
});

test("bad JSON falls back to defaults and partial files merge", () => {
	const dir = tempDir();
	try {
		writeFileSync(join(dir, "settings.json"), "{");
		expect(new SettingsStore(dir, DEFAULTS).get()).toEqual(DEFAULTS);

		writeFileSync(join(dir, "settings.json"), JSON.stringify({ alwaysOnTop: true }));
		const merged = new SettingsStore(dir, DEFAULTS).get();
		expect(merged.alwaysOnTop).toBe(true);
		expect(merged.cdpPort).toBe(9333);
		expect(merged.advancePolicy).toBe("next");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("invalid fields keep their defaults", () => {
	const dir = tempDir();
	try {
		writeFileSync(
			join(dir, "settings.json"),
			JSON.stringify({
				cdpPort: "nope",
				advancePolicy: "sideways",
				toggles: { advance: false, siegeAuto: "yes" },
				siegePrefs: { doors: ["dragon"] },
				forgeKeep: { sword: ["atk"], bad: 7 },
				craftQueue: [
					{ id: "a" },
					{ id: "b", cls: "c", name: "n", base: null, keep: ["x"] },
				],
				alwaysOnTop: "yes",
			}),
		);
		const s = new SettingsStore(dir, DEFAULTS).get();
		expect(s.cdpPort).toBe(9333);
		expect(s.advancePolicy).toBe("next");
		expect(s.toggles.advance).toBe(false);
		expect(s.toggles.siegeAuto).toBe(true);
		expect(s.siegePrefs.doors).toEqual(["cow", "thief"]);
		expect(s.forgeKeep).toEqual({ sword: ["atk"] });
		expect(s.craftQueue.map((e) => e.id)).toEqual(["b"]);
		expect(s.alwaysOnTop).toBe(false);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("update merges field by field, validates, and persists atomically", () => {
	const dir = tempDir();
	try {
		const store = new SettingsStore(dir, DEFAULTS);
		store.update({ alwaysOnTop: true, cdpPort: 9444 });
		expect(store.get().alwaysOnTop).toBe(true);
		expect(store.get().cdpPort).toBe(9444);
		expect(store.get().advancePolicy).toBe("next");

		store.update({ toggles: { advance: false } as unknown as Record<Toggle, boolean> });
		expect(store.get().toggles.advance).toBe(false);
		expect(store.get().toggles.craftQueue).toBe(true);

		store.update({ cdpPort: -5 });
		expect(store.get().cdpPort).toBe(9444);

		const reloaded = new SettingsStore(dir, DEFAULTS).get();
		expect(reloaded).toEqual(store.get());
		expect(readdirSync(dir)).toEqual(["settings.json"]);

		const onDisk = JSON.parse(readFileSync(join(dir, "settings.json"), "utf-8")) as { alwaysOnTop: boolean };
		expect(onDisk.alwaysOnTop).toBe(true);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a store without explicit defaults uses the platform defaults", () => {
	const dir = tempDir();
	try {
		const s = new SettingsStore(dir).get();
		expect(s.cdpPort).toBe(9333);
		expect(s.advancePolicy).toBe("next");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("town is a valid advance policy and persists", () => {
	const dir = tempDir();
	try {
		const store = new SettingsStore(dir, DEFAULTS);
		expect(store.update({ advancePolicy: "town" }).advancePolicy).toBe("town");
		expect(new SettingsStore(dir, DEFAULTS).get().advancePolicy).toBe("town");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
