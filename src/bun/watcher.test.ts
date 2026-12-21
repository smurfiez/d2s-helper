import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AuditLog } from "./audit";
import { CDP } from "./cdp";
import { startFakeCDP, type FakeCDP, type FakeCDPScript } from "./fakecdp";
import { Game } from "./game";
import { SettingsStore, defaultSettings, type AdvancePolicy } from "./settings";
import { EXIT_GUARD_MS, Watcher, portalIndexFor } from "./watcher";

const DEFAULTS = defaultSettings("darwin", "/Users/u", "/Users/u/Library/Application Support");

const fakes: FakeCDP[] = [];
const connections: CDP[] = [];
const dirs: string[] = [];

afterEach(() => {
	for (const cdp of connections.splice(0)) cdp.close();
	for (const f of fakes.splice(0)) f.close();
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fake(script: FakeCDPScript): FakeCDP {
	const f = startFakeCDP(script);
	fakes.push(f);
	return f;
}

const LAYOUT = {
	attached: true,
	scale: 2,
	layer: { x: 10, y: 5 },
	view: { w: 1280, h: 720, left: 0, top: 0 },
};

const CLEARING = {
	attached: true,
	clearing: true,
	state: "playing",
	act: 1,
	exits: {
		ways: ["home", "next", "replay"],
		portals: [
			{ index: 0, x: 10, y: 10 },
			{ index: 1, x: 100, y: 50 },
			{ index: 2, x: 200, y: 60 },
		],
	},
	portal: null,
	siege: false,
	craft: false,
	terror: false,
};

type Scenario = { advance?: any; armed?: number | null };

/**
 * A fake game: advance reads return the scenario's clearing data, exitArmed
 * reads return `armed` until a disarm runs, state reads return the layout,
 * and mouse dispatches are acknowledged.
 */
function scripted(scenario: Scenario): FakeCDPScript {
	let armed = scenario.armed ?? null;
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
		if (expression.includes("disarmExit")) {
			armed = null;
			reply({ result: { value: 1 } });
			return;
		}
		if (expression.includes("exitArmed")) {
			reply({ result: { value: armed } });
			return;
		}
		if (expression.includes("pendingChests")) {
			reply({
				result: { value: scenario.advance ?? { attached: true, clearing: false } },
			});
			return;
		}
		reply({ result: { value: LAYOUT } });
	};
}

async function setup(
	scenario: Scenario,
	opts: { now?: () => number; policy?: AdvancePolicy } = {},
): Promise<{ f: FakeCDP; watcher: Watcher; audit: AuditLog; settings: SettingsStore }> {
	const f = fake(scripted(scenario));
	const cdp = await CDP.connect(f.port);
	connections.push(cdp);
	const dir = mkdtempSync(join(tmpdir(), "d2s-watcher-"));
	dirs.push(dir);
	const settings = new SettingsStore(dir, DEFAULTS);
	if (opts.policy) settings.update({ advancePolicy: opts.policy });
	const audit = new AuditLog();
	const watcher = new Watcher({ game: new Game(cdp), settings, audit, now: opts.now });
	return { f, watcher, audit, settings };
}

function presses(f: FakeCDP): any[] {
	return f.sent.filter(
		(m) => m.method === "Input.dispatchMouseEvent" && m.params.type === "mousePressed",
	);
}

test("portalIndexFor picks next, replay or home by policy", () => {
	expect(portalIndexFor(["home", "next", "replay"], "next")).toBe(1);
	expect(portalIndexFor(["home", "next", "replay"], "repeat")).toBe(2);
	expect(portalIndexFor(["home", "next", "replay"], "town")).toBe(0);
	expect(portalIndexFor(["home", "replay"], "next")).toBeNull();
	expect(portalIndexFor(["next", "replay"], "town")).toBeNull();
});

test("the town policy presses home with explicit permission", async () => {
	let t = 0;
	const { f, watcher } = await setup(
		{ advance: CLEARING, armed: 0 },
		{ now: () => t, policy: "town" },
	);
	t = 60_000;
	await watcher.tick();
	const pressed = presses(f);
	// Arm and confirm only happen because home was passed explicitly.
	expect(pressed).toHaveLength(2);
	expect(pressed[0]?.params).toMatchObject({
		// world (10,10) at scale 2 + layer offset, clamped to the 30px margin.
		x: 30,
		y: 30,
		button: "left",
	});
});

test("advance waits out the 4.5s guard", async () => {
	let t = 0;
	const { f, watcher } = await setup({ advance: CLEARING, armed: 1 }, { now: () => t });

	t = 1000;
	await watcher.tick();
	expect(presses(f)).toHaveLength(0);

	t = EXIT_GUARD_MS + 500;
	await watcher.tick();
	expect(presses(f)).toHaveLength(2); // arm press + confirm press

	t += 1000;
	await watcher.tick();
	expect(presses(f)).toHaveLength(2); // the guard restarts after a press
});

test("a latched watcher presses nothing", async () => {
	const { f, watcher } = await setup({ advance: CLEARING, armed: 1 }, { now: () => 60_000 });
	watcher.stop("test");
	expect(watcher.stopped).toBe(true);
	await watcher.tick();
	expect(f.sent.filter((m) => m.method === "Input.dispatchMouseEvent")).toHaveLength(0);
});

test("toggle off suppresses advance", async () => {
	const { f, watcher } = await setup({ advance: CLEARING, armed: 1 }, { now: () => 60_000 });
	watcher.setToggle("advance", false);
	await watcher.tick();
	expect(presses(f)).toHaveLength(0);
});

test("the repeat policy presses the replay portal at its own coordinates", async () => {
	let t = 0;
	const { f, watcher, audit } = await setup(
		{ advance: CLEARING, armed: 2 },
		{ now: () => t, policy: "repeat" },
	);
	t = 60_000;
	await watcher.tick();
	const pressed = presses(f);
	expect(pressed).toHaveLength(2);
	expect(pressed[0]?.params).toMatchObject({
		x: LAYOUT.layer.x + 200 * LAYOUT.scale,
		y: LAYOUT.layer.y + 60 * LAYOUT.scale,
		button: "left",
		clickCount: 1,
	});
	expect(audit.entries().map((entry) => entry.action)).toContain("input:clickExit");
});

test("no press when the policy's exit is absent", async () => {
	let t = 0;
	const advance = {
		...CLEARING,
		exits: { ways: ["home", "replay"], portals: CLEARING.exits.portals },
	};
	const { f, watcher } = await setup({ advance, armed: null }, { now: () => t });
	t = 60_000;
	await watcher.tick();
	expect(presses(f)).toHaveLength(0);
});

test("stop latches and start releases", async () => {
	const { watcher } = await setup({});
	watcher.stop("user");
	expect(watcher.stopped).toBe(true);
	watcher.start(60_000);
	try {
		expect(watcher.stopped).toBe(false);
	} finally {
		watcher.stop();
	}
});
