import { afterEach, expect, test } from "bun:test";

import { CDP } from "./cdp";
import { ADVANCE_EXPR, CHARACTER_EXPR, EXIT_ARMED_EXPR, STATE_EXPR } from "./expr";
import { startFakeCDP, type FakeCDP, type FakeCDPScript } from "./fakecdp";
import { Game, NotAttached } from "./game";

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

/** A fake game that answers every Runtime.evaluate with `value`. */
function replies(value: any): FakeCDPScript {
	return (msg, reply) => {
		if (msg.method === "Runtime.evaluate") reply({ result: { value } });
		else reply({});
	};
}

test("state reads go through the ported expression", async () => {
	const fakeCdp = fake(replies({ attached: true, hero: { cls: "amazon" }, online: true }));
	const game = new Game(await connect(fakeCdp));
	await expect(game.character()).resolves.toMatchObject({ cls: "amazon" });
	const sent = fakeCdp.sent.find((m) => m.method === "Runtime.evaluate");
	expect(sent?.params.expression).toBe(CHARACTER_EXPR);
	expect(sent?.params.returnByValue).toBe(true);
	expect(sent?.params.awaitPromise).toBe(true);
});

test("a vanished handle raises NotAttached", async () => {
	const fakeCdp = fake(replies({ attached: false }));
	await expect(new Game(await connect(fakeCdp)).advance()).rejects.toThrow(NotAttached);
});

test("state() evaluates STATE_EXPR and returns the snapshot", async () => {
	const fakeCdp = fake(replies({ attached: true, act: 3, terror: true, online: false }));
	const game = new Game(await connect(fakeCdp));
	await expect(game.state()).resolves.toMatchObject({ act: 3, terror: true });
	expect(fakeCdp.sent[0]?.params.expression).toBe(STATE_EXPR);
});

test("online() reads the online flag from the state", async () => {
	const fakeCdp = fake(replies({ attached: true, online: true }));
	await expect(new Game(await connect(fakeCdp)).online()).resolves.toBe(true);
});

test("advance() shapes the clearing read", async () => {
	const fakeCdp = fake(
		replies({
			attached: true,
			clearing: true,
			state: "playing",
			act: 2,
			portal: { x: 10, y: 20 },
			exits: {
				ways: ["home", "next"],
				portals: [{ index: 0, x: 1, y: 2 }],
				labels: [{ index: 0, x: 1, y: 2, width: 3, height: 4, text: "NEXT" }],
			},
			siege: true,
			craft: false,
			terror: true,
		}),
	);
	const game = new Game(await connect(fakeCdp));
	await expect(game.advance()).resolves.toEqual({
		clearing: true,
		act: 2,
		state: "playing",
		exits: { ways: ["home", "next"], portals: [{ index: 0, x: 1, y: 2 }] },
		siege: true,
		craft: false,
		terror: true,
		portal: { x: 10, y: 20 },
	});
	expect(fakeCdp.sent[0]?.params.expression).toBe(ADVANCE_EXPR);
});

test("advance() without a clear reports empty exits", async () => {
	const fakeCdp = fake(replies({ attached: true, clearing: false, state: "town", act: 1 }));
	const game = new Game(await connect(fakeCdp));
	await expect(game.advance()).resolves.toMatchObject({
		clearing: false,
		exits: { ways: [], portals: [] },
		portal: null,
	});
});

test("exitArmed() returns the armed index, null when nothing is armed", async () => {
	const armed = fake(replies(2));
	await expect(new Game(await connect(armed)).exitArmed()).resolves.toBe(2);
	expect(armed.sent[0]?.params.expression).toBe(EXIT_ARMED_EXPR);

	const idle = fake(replies(null));
	await expect(new Game(await connect(idle)).exitArmed()).resolves.toBeNull();
});

test("attach() reuses the live handle", async () => {
	const fakeCdp = fake((msg, reply) => {
		if (msg.method === "Runtime.evaluate") reply({ result: { value: true } });
		else reply({});
	});
	await expect(new Game(await connect(fakeCdp)).attach()).resolves.toEqual({ how: "reused" });
});
