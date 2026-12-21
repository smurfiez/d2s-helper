import { afterEach, expect, test } from "bun:test";

import { CDP } from "./cdp";
import { startFakeCDP, type FakeCDP, type FakeCDPScript } from "./fakecdp";
import { forge, forgeItems, forgeState, forgeTarget, type ForgeAct } from "./forge";
import { Game } from "./game";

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

/** One raw anvil-view answer (shaped by the forge wrapper, not the game). */
function rawState(overrides: Record<string, any> = {}): any {
	const total = overrides["total"] ?? 0;
	const lines = overrides["lines"] ?? [
		{ text: "+7 Bolt Damage", key: "s0", held: total, lit: true },
		{ text: "+6 All Skills", key: "s1", held: 0, lit: true },
	];
	const t: Record<string, number> = {};
	for (const line of lines) if (line.held > 0) t[line.key] = line.held;
	return {
		attached: true,
		found: true,
		fallback: false,
		item: {
			id: "i1",
			name: "Thunderstroke",
			base: "Matriarchal Javelin",
			rarity: "unique",
			type: "javelin",
		},
		total,
		cap: 10,
		most: Math.max(0, ...lines.map((line: any) => line.held)),
		chance: 1,
		hf: false,
		up: 0,
		last: null,
		t,
		lines,
		essences: [
			{ base: "Burning Essence of Terror", count: 12 },
			{ base: "Festering Essence of Destruction", count: 4 },
		],
		temper: { open: true, full: false, magic: false, cost: 1 },
		undo: { open: false, line: null, cost: 3 },
		clean: { open: false, cost: 1 },
		hellforge: { open: false, used: false, failed: false, cost: 0 },
		upgrade: { open: false, cost: 0, to: null },
		...overrides,
	};
}

test("forge dispatches one allowlisted act and settles pending", async () => {
	const before = rawState();
	const after = rawState({ total: 1 });
	const fakeCdp = fake((msg, reply) => {
		if (msg.method !== "Runtime.evaluate") return reply({});
		const expression = String(msg.params?.expression ?? "");
		if (expression.includes("g.act({kind:'forge'")) {
			reply({
				result: {
					value: {
						attached: true,
						found: true,
						before,
						res: { attached: true, ok: false, error: "pending", outcome: null, line: null },
					},
				},
			});
		} else if (expression.includes("d2bot:forge-state")) {
			reply({ result: { value: after } });
		} else {
			reply({ result: { value: { attached: true } } });
		}
	});
	const game = new Game(await connect(fakeCdp));

	await expect(forge(game, "i1", "temper")).resolves.toMatchObject({ ok: true, outcome: "took" });

	const acts = fakeCdp.sent.filter(
		(msg) =>
			msg.method === "Runtime.evaluate" &&
			String(msg.params?.expression ?? "").includes("g.act({kind:'forge'"),
	);
	expect(acts).toHaveLength(1);
	expect(String(acts[0]?.params.expression)).toContain('"temper"');
	expect(String(acts[0]?.params.expression)).toContain('"i1"');
});

test("forge refuses an unknown act before touching the game", async () => {
	const fakeCdp = fake((_msg, reply) => reply({}));
	const game = new Game(await connect(fakeCdp));

	await expect(forge(game, "i1", "delete" as ForgeAct)).rejects.toThrow(/unknown forge act/);
	expect(fakeCdp.sent.filter((msg) => msg.method === "Runtime.evaluate")).toHaveLength(0);
});

test("forgeTarget stops on a brick instead of retrying", async () => {
	const outcomes: { outcome: string; line: string | null }[] = [
		{ outcome: "took", line: "s0" },
		{ outcome: "brick", line: null },
	];
	let tempers = 1;
	const fakeCdp = fake((msg, reply) => {
		if (msg.method !== "Runtime.evaluate") return reply({});
		const expression = String(msg.params?.expression ?? "");
		if (expression.includes("g.act({kind:'forge'")) {
			const next = outcomes.shift() ?? { outcome: "unknown", line: null };
			const before = rawState({ total: tempers });
			if (next.outcome === "took") tempers += 1;
			reply({
				result: {
					value: {
						attached: true,
						found: true,
						before,
						res: { attached: true, ok: true, error: null, ...next },
					},
				},
			});
		} else {
			reply({ result: { value: rawState({ total: tempers }) } });
		}
	});
	const game = new Game(await connect(fakeCdp));

	const result = await forgeTarget(game, "i1", ["s0"], {
		maxSteps: 10,
		shouldStop: () => false,
	});
	expect(result).toEqual({ steps: 2, lastOutcome: "brick" });
	expect(outcomes).toHaveLength(0);
});

test("forgeTarget stops when the latch is set", async () => {
	const fakeCdp = fake((_msg, reply) => reply({}));
	const game = new Game(await connect(fakeCdp));

	const result = await forgeTarget(game, "i1", [], {
		maxSteps: 5,
		shouldStop: () => true,
	});
	expect(result).toEqual({ steps: 0, lastOutcome: null });
	expect(fakeCdp.sent).toHaveLength(0);
});

test("forgeState shapes the anvil view and substitutes the item id", async () => {
	const fakeCdp = fake(replies(rawState({ total: 2 })));
	const game = new Game(await connect(fakeCdp));

	const state = await forgeState(game, "i1");
	expect(state.found).toBe(true);
	expect(state.tempers).toBe(2);
	expect(state.cap).toBe(10);
	expect(state.lines[0]).toEqual({
		key: "s0",
		value: "+7 Bolt Damage",
		tempers: 2,
		kept: true,
	});
	expect(state.actions.temper.open).toBe(true);
	expect(state.essences).toEqual([
		{ base: "Burning Essence of Terror", count: 12 },
		{ base: "Festering Essence of Destruction", count: 4 },
	]);
	expect(String(fakeCdp.sent[0]?.params.expression)).toContain('"i1"');
});

test("forgeItems lists the shelf and dedupes ids", async () => {
	const fakeCdp = fake(
		replies({
			attached: true,
			items: [
				{
					id: "i1",
					name: "Thunderstroke",
					base: "Matriarchal Javelin",
					place: "equipped",
					rarity: "unique",
					total: 2,
				},
				{ id: "i2", name: "Spirit Ward", place: "inventory" },
				{ id: "i2", name: "Spirit Ward", place: "inventory" },
			],
			essences: [],
		}),
	);
	const game = new Game(await connect(fakeCdp));

	const items = await forgeItems(game);
	expect(items).toHaveLength(2);
	expect(items[0]).toMatchObject({ id: "i1", place: "equipped", total: 2, hf: false });
	expect(items[1]).toMatchObject({ id: "i2", place: "inventory", base: null });
});
