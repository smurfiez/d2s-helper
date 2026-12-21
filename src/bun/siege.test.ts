import { afterEach, expect, test } from "bun:test";

import { CDP } from "./cdp";
import { startFakeCDP, type FakeCDP, type FakeCDPScript } from "./fakecdp";
import { Game } from "./game";
import {
	chooseSiegeDoor,
	enableAutoPick,
	pickBoon,
	reassertAutoPick,
	startSiege,
} from "./siege";

const fakes: FakeCDP[] = [];
const connections: CDP[] = [];

function fake(script: FakeCDPScript): FakeCDP {
	const f = startFakeCDP(script);
	fakes.push(f);
	return f;
}

async function connect(f: FakeCDP): Promise<Game> {
	const cdp = await CDP.connect(f.port);
	connections.push(cdp);
	return new Game(cdp);
}

afterEach(() => {
	for (const cdp of connections.splice(0)) cdp.close();
	for (const f of fakes.splice(0)) f.close();
});

function presses(f: FakeCDP): any[] {
	return f.sent.filter(
		(m) => m.method === "Input.dispatchMouseEvent" && m.params.type === "mousePressed",
	);
}

function evaluates(f: FakeCDP): any[] {
	return f.sent.filter((m) => m.method === "Runtime.evaluate");
}

/** A fake game that answers every Runtime.evaluate with `value`. */
function replies(value: any): FakeCDPScript {
	return (msg, reply) => {
		if (msg.method === "Runtime.evaluate") reply({ result: { value } });
		else reply({});
	};
}

const CHOOSER = {
	attached: true,
	open: true,
	cards: [
		{ index: 0, title: "Might", text: "more damage", x: 100, y: 40 },
		{ index: 1, title: "Vitality", text: "more life", x: 100, y: 80 },
	],
	reroll: { x: 5, y: 6, disabled: false, count: 2 },
	skip: { x: 7, y: 8, disabled: false, count: 1 },
	banish: { x: 9, y: 10, disabled: false, count: 1 },
	banishing: false,
	opened_at: null,
	guard_age_ms: null,
};

test("chooseSiegeDoor prefers the first allowed door and alternates on ties", () => {
	const doors = [
		{ index: 1, flag: "thief" as const },
		{ index: 2, flag: "cow" as const },
	];
	expect(chooseSiegeDoor(doors, ["cow", "thief"])).toBe(2);
	expect(chooseSiegeDoor(doors, ["cow", "thief"], "cow")).toBe(1);
	expect(chooseSiegeDoor(doors, [])).toBeNull();
});

test("chooseSiegeDoor never takes a door outside the prefs", () => {
	expect(chooseSiegeDoor([{ index: 3, flag: "cow" }], ["thief"])).toBeNull();
	expect(chooseSiegeDoor([], ["cow"])).toBeNull();
});

test("startSiege evaluates the siege start with the infernal flag", async () => {
	const f = fake(replies({ attached: true, ok: true, error: null, how: "siege" }));
	await expect(startSiege(await connect(f), true)).resolves.toEqual({ ok: true });
	const expression = evaluates(f)[0]?.params.expression as string;
	expect(expression).toContain("{kind:'siege', infernal: true}");
});

test("startSiege reports the game's refusal", async () => {
	const f = fake(replies({ attached: true, ok: false, error: "in_run", how: null }));
	await expect(startSiege(await connect(f), false)).resolves.toEqual({
		ok: false,
		error: "in_run",
	});
});

test("enableAutoPick latches the running siege so the game keeps picking", async () => {
	const on = fake(replies({ attached: true, autoPick: true, latched: true }));
	await enableAutoPick(await connect(on), true);
	const enabled = evaluates(on)[0]?.params.expression as string;
	expect(enabled).toContain("g.autoPickRun = g.world.siege");
	expect(enabled).toContain("g.autoPick = true");

	const off = fake(replies({ attached: true, autoPick: false, latched: false }));
	await enableAutoPick(await connect(off), false);
	const disabled = evaluates(off)[0]?.params.expression as string;
	expect(disabled).toContain("g.autoPick = false");
	expect(disabled).not.toContain("g.autoPickRun = g.world.siege");
});

test("reassertAutoPick only writes when the game drifted", async () => {
	const f = fake(replies({ attached: true, autoPick: false, latched: false }));
	const game = await connect(f);
	await expect(reassertAutoPick(game, false, false)).resolves.toBe(false);
	expect(evaluates(f)).toHaveLength(0);
	await expect(reassertAutoPick(game, false, true)).resolves.toBe(true);
	expect(evaluates(f)).toHaveLength(1);
});

test("pickBoon presses the card or the chooser button", async () => {
	const f = fake(replies(CHOOSER));
	const game = await connect(f);
	await expect(pickBoon(game, "pick")).resolves.toEqual({ ok: true });
	await expect(pickBoon(game, "reroll")).resolves.toEqual({ ok: true });
	await expect(pickBoon(game, "banish")).resolves.toEqual({ ok: true });
	expect(presses(f).map((m) => ({ x: m.params.x, y: m.params.y }))).toEqual([
		{ x: 100, y: 40 },
		{ x: 5, y: 6 },
		{ x: 9, y: 10 },
		{ x: 100, y: 40 },
	]);
});

test("pickBoon does not re-press banish while a banish is in progress", async () => {
	const f = fake(replies({ ...CHOOSER, banishing: true }));
	await expect(pickBoon(await connect(f), "banish")).resolves.toEqual({ ok: true });
	expect(presses(f).map((m) => ({ x: m.params.x, y: m.params.y }))).toEqual([{ x: 100, y: 40 }]);
});

test("pickBoon refuses when the chooser is closed", async () => {
	const f = fake(replies({ attached: true, open: false, cards: [] }));
	await expect(pickBoon(await connect(f), "pick")).resolves.toEqual({ ok: false });
	expect(presses(f)).toHaveLength(0);
});
