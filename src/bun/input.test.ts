import { afterEach, expect, test } from "bun:test";

import { CDP } from "./cdp";
import { startFakeCDP, type FakeCDP, type FakeCDPScript } from "./fakecdp";
import { Game } from "./game";
import { clickExit, disarmExit, pressPortal, pressWorld, worldToCss } from "./input";

const fakes: FakeCDP[] = [];
const connections: CDP[] = [];

function fake(script: FakeCDPScript): FakeCDP {
	const f = startFakeCDP(script);
	fakes.push(f);
	return f;
}

async function connect(f: FakeCDP): Promise<CDP> {
	const cdp = await CDP.connect(f.port);
	connections.push(cdp);
	return cdp;
}

afterEach(() => {
	for (const cdp of connections.splice(0)) cdp.close();
	for (const f of fakes.splice(0)) f.close();
});

const LAYOUT = {
	attached: true,
	scale: 2,
	layer: { x: 10, y: 5 },
	view: { w: 1280, h: 720, left: 0, top: 0 },
};

type Scenario = { state?: any; armed?: number | null; armedAfterDisarm?: number | null };

/**
 * A fake game: state reads return the layout, exitArmed reads return `armed`
 * until the disarm expression runs (then `armedAfterDisarm`), and mouse
 * dispatches are acknowledged.
 */
function scripted(scenario: Scenario): { script: FakeCDPScript; disarms: () => number } {
	let armed = scenario.armed ?? null;
	let disarms = 0;
	const script: FakeCDPScript = (msg, reply) => {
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
			disarms += 1;
			armed = scenario.armedAfterDisarm ?? null;
			reply({ result: { value: 1 } });
			return;
		}
		if (expression.includes("exitArmed")) {
			reply({ result: { value: armed } });
			return;
		}
		reply({ result: { value: scenario.state ?? LAYOUT } });
	};
	return { script, disarms: () => disarms };
}

function presses(f: FakeCDP): any[] {
	return f.sent.filter(
		(m) => m.method === "Input.dispatchMouseEvent" && m.params.type === "mousePressed",
	);
}

function releases(f: FakeCDP): any[] {
	return f.sent.filter(
		(m) => m.method === "Input.dispatchMouseEvent" && m.params.type === "mouseReleased",
	);
}

test("worldToCss maps world units to CSS pixels without DPR", () => {
	expect(worldToCss({ scale: 2, layer: { x: 10, y: 5 } }, 100, 50)).toEqual({ x: 210, y: 105 });
});

test("clickExit refuses index 0 without explicitHome", async () => {
	const { script } = scripted({ armed: 0 });
	const f = fake(script);
	const game = new Game(await connect(f));
	await expect(clickExit(game, 10, 10, 0)).resolves.toEqual({ ok: false, reason: "home_refused" });
	expect(presses(f)).toHaveLength(0);
});

test("a wrong armed exit is disarmed and refused, never confirmed", async () => {
	const { script, disarms } = scripted({ armed: 2, armedAfterDisarm: null });
	const f = fake(script);
	const game = new Game(await connect(f));
	await expect(clickExit(game, 10, 10, 1)).resolves.toEqual({
		ok: false,
		reason: "wrong_exit_armed",
	});
	expect(presses(f)).toHaveLength(1);
	expect(releases(f)).toHaveLength(1);
	expect(disarms()).toBe(1);
});

test("no second press when nothing arms", async () => {
	const { script } = scripted({ armed: null });
	const f = fake(script);
	const game = new Game(await connect(f));
	await expect(clickExit(game, 10, 10, 1)).resolves.toEqual({ ok: false, reason: "not_armed" });
	expect(presses(f)).toHaveLength(1);
});

test("the chosen exit is armed then confirmed at the same point", async () => {
	const { script, disarms } = scripted({ armed: 1 });
	const f = fake(script);
	const game = new Game(await connect(f));
	await expect(clickExit(game, 10, 10, 1)).resolves.toEqual({ ok: true });
	const pressed = presses(f);
	expect(pressed).toHaveLength(2);
	expect(pressed[1].params).toMatchObject({ x: pressed[0].params.x, y: pressed[0].params.y });
	expect(disarms()).toBe(0);
});

test("home is confirmed only with explicitHome", async () => {
	const { script } = scripted({ armed: 0 });
	const f = fake(script);
	const game = new Game(await connect(f));
	await expect(clickExit(game, 10, 10, 0, { explicitHome: true })).resolves.toEqual({ ok: true });
	expect(presses(f)).toHaveLength(2);
});

test("pressWorld presses at the mapped CSS point with a left click", async () => {
	const { script } = scripted({ armed: null });
	const f = fake(script);
	const game = new Game(await connect(f));
	await expect(pressWorld(game, 100, 50)).resolves.toEqual({ ok: true });
	expect(presses(f)).toHaveLength(1);
	expect(releases(f)).toHaveLength(1);
	expect(presses(f)[0].params).toMatchObject({
		x: 210,
		y: 105,
		button: "left",
		clickCount: 1,
	});
});

test("pressWorld keeps the press inside the canvas", async () => {
	const { script } = scripted({ armed: null });
	const f = fake(script);
	const game = new Game(await connect(f));
	await pressWorld(game, 5000, 5000);
	expect(presses(f)[0].params).toMatchObject({ x: 1250, y: 690 });
});

test("pressWorld disarms an exit armed by its press and never presses again", async () => {
	const { script, disarms } = scripted({ armed: 2, armedAfterDisarm: null });
	const f = fake(script);
	const game = new Game(await connect(f));
	await expect(pressWorld(game, 10, 10)).resolves.toEqual({
		ok: false,
		reason: "wrong_exit_armed",
	});
	expect(presses(f)).toHaveLength(1);
	expect(disarms()).toBe(1);
});

test("pressPortal sends a single press and leaves the armed exit alone", async () => {
	const { script, disarms } = scripted({ armed: 2 });
	const f = fake(script);
	const game = new Game(await connect(f));
	await expect(pressPortal(game, 100, 50)).resolves.toEqual({ ok: true });
	expect(presses(f)).toHaveLength(1);
	expect(presses(f)[0].params).toMatchObject({ x: 210, y: 105, button: "left", clickCount: 1 });
	expect(disarms()).toBe(0);
});

test("disarmExit calls the game disarm and waits until no exit is armed", async () => {
	const { script, disarms } = scripted({ armed: 2, armedAfterDisarm: null });
	const f = fake(script);
	const game = new Game(await connect(f));
	await disarmExit(game);
	expect(disarms()).toBe(1);
	await expect(game.exitArmed()).resolves.toBeNull();
});
