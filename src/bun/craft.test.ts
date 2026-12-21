import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { CraftData } from "../shared/craftplan";
import { CDP } from "./cdp";
import { craftAct, craftSeed, craftStep, craftView, setCraftData } from "./craft";
import { startFakeCDP, type FakeCDP, type FakeCDPScript } from "./fakecdp";
import { Game } from "./game";

const data = JSON.parse(
	readFileSync(join(import.meta.dir, "../../fixtures/craftdata.json"), "utf-8"),
) as CraftData;
const vectors = JSON.parse(
	readFileSync(join(import.meta.dir, "../../fixtures/craft-vectors.json"), "utf-8"),
) as {
	outputs: {
		cases: {
			cls: string;
			seed: number;
			mf: number;
			picks: number[];
			waves: { offer: { line: string; tier: number; handicap: unknown }[]; deals: number }[];
		}[];
	};
};
setCraftData(data);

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

/** Connect a Game over a fresh fake with the given handlers. */
async function makeGame(script: FakeCDPScript): Promise<{ f: FakeCDP; game: Game }> {
	const f = fake(script);
	const game = new Game(await connect(f));
	return { f, game };
}

function seedScript(payload: any, chooser: any = { open: false }): FakeCDPScript {
	return (msg, reply) => {
		if (msg.method !== "Runtime.evaluate") return reply({});
		const expression = String(msg.params?.expression ?? "");
		if (expression.includes("d2bot:craft-seed")) {
			reply({ result: { value: payload } });
			return;
		}
		if (expression.includes("d2bot:craft-cards")) {
			reply({ result: { value: { attached: true, ...chooser } } });
			return;
		}
		if (expression.includes("d2bot:craft-action")) {
			reply({ result: { value: { attached: true, ok: true, error: null } } });
			return;
		}
		reply({ result: { value: { attached: true } } });
	};
}

const WAVE1 = [
	{ line: "Spiculum", tier: 0, handicap: null },
	{ line: "Simbilan", tier: 0, handicap: null },
	{ line: "Russet Armor", tier: 0, handicap: null },
	{ line: "Cuirass", tier: 0, handicap: null },
];

function seedPayload(overrides: Record<string, any> = {}): any {
	return {
		attached: true,
		cls: "amazon",
		seed: 12345,
		magic_find: 0,
		before: false,
		active: true,
		open: true,
		won: false,
		final: false,
		wave: 1,
		state_picks: [],
		state_deals: 1,
		edition: 1,
		offer_raw: WAVE1,
		spent: { hatred: 0, destruction: 0 },
		level: 99,
		...overrides,
	};
}

test("craftSeed reads the roll from the craft record", async () => {
	const { game } = await makeGame(seedScript(seedPayload()));
	await expect(craftSeed(game)).resolves.toEqual({ seed: 12345, magicFind: 0 });
});

test("craftSeed is null without a craft record", async () => {
	const { game } = await makeGame(seedScript(seedPayload({ seed: null })));
	await expect(craftSeed(game)).resolves.toBeNull();
});

test("craftStep resumes at wave 2 from the live picks", async () => {
	const golden = vectors.outputs.cases[0]!;
	const wave1 = golden.waves[0]!;
	const picked = wave1.offer[golden.picks[0]!]!;
	const { game } = await makeGame(
		seedScript(
			seedPayload({
				cls: golden.cls,
				seed: golden.seed,
				magic_find: golden.mf,
				state_picks: [{ line: picked.line, tier: picked.tier, handicap: null }],
				state_deals: 1,
				offer_raw: golden.waves[1]!.offer,
			}),
		),
	);
	const step = await craftStep(game, {
		keep: ["Enhanced Defense"],
		shouldStop: () => false,
	});
	expect(step.kind).not.toBe("diverged");
	if (step.kind === "pick") expect(step.wave).toBe(2);
});

test("craftStep returns the planned wave-1 pick", async () => {
	const { game } = await makeGame(seedScript(seedPayload()));
	const step = await craftStep(game, {
		keep: ["Enhanced Defense"],
		base: "Russet Armor",
		shouldStop: () => false,
	});
	expect(step.kind).toBe("pick");
	if (step.kind === "pick") {
		expect(step.wave).toBe(1);
		expect(step.card).toBe(2); // Russet Armor in the golden wave-1 offer
	}
});

test("a diverged offer stops untouched before any pick", async () => {
	const swapped = [WAVE1[1], WAVE1[0], WAVE1[3], WAVE1[2]];
	const { f, game } = await makeGame(seedScript(seedPayload({ offer_raw: swapped })));
	const step = await craftStep(game, {
		keep: ["Enhanced Defense"],
		base: "Russet Armor",
		shouldStop: () => false,
	});
	expect(step).toEqual({ kind: "diverged", wave: 1 });
	const dispatched = f.sent.filter(
		(msg) =>
			msg.method === "Runtime.evaluate" &&
			String(msg.params?.expression ?? "").includes("d2bot:craft-action"),
	);
	expect(dispatched).toHaveLength(0);
});

test("a stopped craftStep reads nothing", async () => {
	const { f, game } = await makeGame(seedScript(seedPayload()));
	const step = await craftStep(game, {
		keep: ["Enhanced Defense"],
		shouldStop: () => true,
	});
	expect(step).toEqual({ kind: "wait" });
	expect(f.sent.filter((msg) => msg.method === "Runtime.evaluate")).toHaveLength(0);
});

test("craftAct runs the game's craftStep action for an allowlisted pick", async () => {
	const { f, game } = await makeGame(seedScript(seedPayload()));
	await expect(craftAct(game, { kind: "pick", card: 2 })).resolves.toEqual({
		ok: true,
		error: null,
	});
	const action = f.sent.find(
		(msg) =>
			msg.method === "Runtime.evaluate" &&
			String(msg.params?.expression ?? "").includes("d2bot:craft-action"),
	);
	expect(action).toBeDefined();
	const expression = String(action?.params.expression);
	expect(expression).toContain("kind: 'craftStep'");
	expect(expression).toContain('"kind":"pick"');
	expect(expression).toContain('"card":2');
});

test("craftView shapes the live chooser and the plan", async () => {
	const { game } = await makeGame(
		seedScript(seedPayload(), {
			open: true,
			wave: 1,
			hatred: 12,
			destruction: 3,
			cards: [
				{ index: 0, tier: "Base", tone: "normal", name: "Spiculum", lines: ["Spiculum"], handicap: null, raise: false, cost: 0 },
			],
		}),
	);
	const view = await craftView(game, [
		{
			id: "t1",
			cls: "amazon",
			name: "Javazon",
			base: "Russet Armor",
			keep: ["Enhanced Defense"],
		},
	]);
	expect(view.attached).toBe(true);
	expect(view.seed).toBe(12345);
	expect(view.wave).toBe(1);
	expect(view.plan).not.toBeNull();
	expect(view.hatred).toBe(12);
	expect(view.cards).toHaveLength(4);
	expect(view.cards[0]!.lines).toEqual(["Spiculum"]);
	expect(view.entry?.name).toBe("Javazon");
});
