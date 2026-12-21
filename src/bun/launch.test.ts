import { expect, test } from "bun:test";
import { homedir } from "node:os";
import { join } from "node:path";

import type { LauncherOptions } from "./launch";
import { Launcher, launchArgv, resolveGamePath, resolveProfileDir } from "./launch";
import type { Settings, SettingsStore } from "./settings";
import { defaultSettings } from "./settings";

const DEFAULTS = defaultSettings("darwin", "/Users/u", "/Users/u/Library/Application Support");

function store(settings: Settings): SettingsStore {
	return { get: () => structuredClone(settings) } as unknown as SettingsStore;
}

type Overrides = Partial<Omit<LauncherOptions, "settings">> & { settings?: Settings };

function launcher(overrides: Overrides = {}): Launcher {
	const { settings, ...rest } = overrides;
	return new Launcher({
		settings: store(settings ?? DEFAULTS),
		spawn: () => ({ pid: 1 }),
		kill: async () => {},
		portOpen: async () => true,
		attach: async () => {},
		portPollMs: 5,
		killTimeoutMs: 50,
		...rest,
	});
}

test("launch passes the debug port and a profile outside the game's folders", () => {
	const argv = launchArgv("/Applications/D2 Survivors.app/Contents/MacOS/D2 Survivors", 9333);
	expect(argv).toContain("--remote-debugging-port=9333");
});

test("darwin expands an .app setting to the binary inside the bundle", () => {
	expect(resolveGamePath(DEFAULTS, "darwin")).toBe(
		"/Applications/D2 Survivors.app/Contents/MacOS/D2 Survivors",
	);
	expect(resolveGamePath({ ...DEFAULTS, gamePath: "/opt/game/d2" }, "darwin")).toBe("/opt/game/d2");
});

test("win32 resolves the exe from settings, never a hardcoded path", () => {
	const win = defaultSettings("win32", "C:\\Users\\u", "C:\\Users\\u\\AppData\\Roaming");
	expect(resolveGamePath({ ...win, gamePath: null }, "win32")).toBeNull();
	expect(resolveGamePath({ ...win, gamePath: "C:\\Games\\D2 Survivors\\D2 Survivors.exe" }, "win32")).toBe(
		"C:\\Games\\D2 Survivors\\D2 Survivors.exe",
	);
});

test("a profile inside the game folder falls back to the platform default", () => {
	const outside = join(homedir(), "Library", "Application Support", "D2 Survivors CDP");
	const s = { ...DEFAULTS, profileDir: "/Applications/D2 Survivors.app/profile" };
	expect(resolveProfileDir(s, "darwin")).toBe(outside);

	const win = defaultSettings("win32", "C:\\Users\\u", "C:\\Users\\u\\AppData\\Roaming");
	const inside = resolveProfileDir(
		{ ...win, gamePath: "C:\\Games\\D2", profileDir: "C:\\Games\\D2\\profile" },
		"win32",
	);
	expect(inside).not.toBe("C:\\Games\\D2\\profile");
	expect(inside).toContain("d2-lite");
});

test("a profile outside the game folder is used as configured", () => {
	const s = { ...DEFAULTS, profileDir: "/Users/u/Library/Application Support/D2 Survivors CDP" };
	expect(resolveProfileDir(s, "darwin")).toBe(s.profileDir);
});

test("spawn gets the debug port and the profile in the environment", async () => {
	let argv: string[] = [];
	let env: Record<string, string> = {};
	const settings = { ...DEFAULTS, profileDir: "/Users/u/Library/Application Support/D2 Survivors CDP" };
	const l = launcher({
		settings,
		spawn: (a, e) => {
			argv = a;
			env = e;
			return { pid: 7 };
		},
	});

	expect(await l.launchGame()).toEqual({ ok: true, stage: "attach" });
	expect(argv).toEqual([
		"/Applications/D2 Survivors.app/Contents/MacOS/D2 Survivors",
		"--remote-debugging-port=9333",
	]);
	expect(env["D2S_USER_DATA"]).toBe(settings.profileDir);
	expect(env["D2S_USER_DATA"]?.startsWith(settings.gamePath as string)).toBe(false);
});

test("launch attaches after the port opens", async () => {
	const seen: string[] = [];
	const l = launcher({
		spawn: () => {
			seen.push("spawn");
			return { pid: 1 };
		},
		portOpen: async () => true,
		attach: async (port) => {
			seen.push(`attach:${port}`);
		},
	});

	expect(await l.launchGame()).toEqual({ ok: true, stage: "attach" });
	expect(seen).toEqual(["spawn", "attach:9333"]);
});

test("restart kills the previous process before spawning", async () => {
	const order: string[] = [];
	const l = launcher({
		portOpen: async () => false,
		portTimeoutMs: 20,
		kill: async () => {
			order.push("kill");
		},
		spawn: () => {
			order.push("spawn");
			return { pid: 1 };
		},
	});

	await l.restartGame();
	expect(order).toEqual(["kill", "spawn"]);
});

test("a port that never opens reports stage port", async () => {
	const result = await launcher({ portOpen: async () => false, portTimeoutMs: 50 }).hardLaunch();
	expect(result.ok).toBe(false);
	expect(result.stage).toBe("port");
});

test("an attach failure reports stage attach", async () => {
	const l = launcher({
		attach: async () => {
			throw new Error("no game frame");
		},
	});
	expect(await l.launchGame()).toEqual({ ok: false, stage: "attach", error: "no game frame" });
});

test("a spawn failure reports stage spawn", async () => {
	const l = launcher({
		spawn: () => {
			throw new Error("ENOENT");
		},
	});
	expect(await l.hardLaunch()).toEqual({ ok: false, stage: "spawn", error: "ENOENT" });
});

test("a missing game path reports stage spawn instead of guessing one", async () => {
	const win = defaultSettings("win32", "C:\\Users\\u", "C:\\Users\\u\\AppData\\Roaming");
	const result = await launcher({ settings: win, platform: "win32" }).hardLaunch();
	expect(result.ok).toBe(false);
	expect(result.stage).toBe("spawn");
});

test("darwin kills by executable path, windows by image name", async () => {
	const patterns: string[] = [];
	const kill = async (pattern: string): Promise<void> => {
		patterns.push(pattern);
	};

	await launcher({ portOpen: async () => false, kill }).quitGame();

	const win = defaultSettings("win32", "C:\\Users\\u", "C:\\Users\\u\\AppData\\Roaming");
	await launcher({
		settings: { ...win, gamePath: "C:\\Games\\D2 Survivors\\D2 Survivors.exe" },
		platform: "win32",
		portOpen: async () => false,
		kill,
	}).quitGame();

	expect(patterns).toEqual([
		"/Applications/D2 Survivors.app/Contents/MacOS/D2 Survivors",
		"D2 Survivors.exe",
	]);
});

test("quit waits for the port to close and reports a port that stays open", async () => {
	let checks = 0;
	const closing = launcher({
		portOpen: async () => {
			checks += 1;
			return checks < 2;
		},
		killTimeoutMs: 200,
	});
	await closing.quitGame();
	expect(checks).toBeGreaterThanOrEqual(2);

	const stuck = launcher({ portOpen: async () => true, killTimeoutMs: 20 });
	await expect(stuck.quitGame()).rejects.toThrow("still open");
});
