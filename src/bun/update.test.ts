import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AuditLog } from "./audit";
import { CDP } from "./cdp";
import { startFakeCDP, type FakeCDP, type FakeCDPScript } from "./fakecdp";
import { Game } from "./game";
import { SettingsStore, defaultSettings } from "./settings";
import { installQuitVeto, setQuitWatcher, shouldVetoQuit } from "./update";
import { Watcher } from "./watcher";

const DEFAULTS = defaultSettings("darwin", "/Users/u", "/Users/u/Library/Application Support");

const fakes: FakeCDP[] = [];
const connections: CDP[] = [];
const dirs: string[] = [];

afterEach(() => {
	for (const cdp of connections.splice(0)) cdp.close();
	for (const f of fakes.splice(0)) f.close();
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
	setQuitWatcher(null);
});

const LAYOUT = {
	attached: true,
	scale: 2,
	layer: { x: 10, y: 5 },
	view: { w: 1280, h: 720, left: 0, top: 0 },
};

/**
 * Replies to the advance read after `delayMs`, so a test can observe the
 * watcher while its pass is still in flight. Everything else answers at once.
 */
function delayed(delayMs: number): FakeCDPScript {
	return (msg, reply) => {
		if (msg.method === "Input.dispatchMouseEvent") {
			reply({});
			return;
		}
		if (msg.method !== "Runtime.evaluate") {
			reply({});
			return;
		}
		const expression: string = msg.params?.expression ?? "";
		if (expression.includes("pendingChests")) {
			setTimeout(() => reply({ result: { value: { attached: true, clearing: false } } }), delayMs);
			return;
		}
		reply({ result: { value: LAYOUT } });
	};
}

async function setup(
	script: FakeCDPScript,
	clock: { t: number } = { t: 0 },
): Promise<{ watcher: Watcher }> {
	const f = startFakeCDP(script);
	fakes.push(f);
	const cdp = await CDP.connect(f.port);
	connections.push(cdp);
	const dir = mkdtempSync(join(tmpdir(), "d2s-update-"));
	dirs.push(dir);
	const settings = new SettingsStore(dir, DEFAULTS);
	const watcher = new Watcher({
		game: new Game(cdp),
		settings,
		audit: new AuditLog(),
		now: () => clock.t,
	});
	return { watcher };
}

test("an idle watcher does not veto quit", async () => {
	const { watcher } = await setup(delayed(1));
	expect(shouldVetoQuit(watcher)).toBe(false);
});

test("a latched watcher does not veto quit", async () => {
	const { watcher } = await setup(delayed(1));
	watcher.stop("user");
	expect(shouldVetoQuit(watcher)).toBe(false);
});

test("a watcher mid-action vetoes quit until the pass finishes", async () => {
	const clock = { t: 0 };
	const { watcher } = await setup(delayed(50), clock);
	clock.t = 60_000;

	const pass = watcher.tick();
	expect(shouldVetoQuit(watcher)).toBe(true);

	await pass;
	expect(shouldVetoQuit(watcher)).toBe(false);
});

test("the before-quit handler vetoes only while the tracked watcher is busy", async () => {
	type QuitEvent = { response?: { allow: boolean } };
	let handler: ((event: QuitEvent) => void) | undefined;
	const events = {
		on(name: "before-quit", fn: (event: QuitEvent) => void) {
			if (name === "before-quit") handler = fn;
		},
	};
	installQuitVeto(events);

	const clock = { t: 0 };
	const { watcher } = await setup(delayed(50), clock);
	clock.t = 60_000;
	setQuitWatcher(watcher);

	const pass = watcher.tick();
	const busy: QuitEvent = {};
	handler?.(busy);
	expect(busy.response).toEqual({ allow: false });

	await pass;
	const idle: QuitEvent = {};
	handler?.(idle);
	expect(idle.response).toBeUndefined();
});
