import { afterEach, beforeEach, expect, test } from "bun:test";

import { CDP } from "./cdp";
import { startFakeCDP, type FakeCDP, type FakeCDPScript } from "./fakecdp";
import { Game } from "./game";
import {
	LevelUpNotifier,
	levelUpCards,
	pickLevelUp,
	resetLevelUpGuard,
	type LevelUpCard,
} from "./levelup";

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

beforeEach(() => resetLevelUpGuard());

afterEach(() => {
	for (const cdp of connections.splice(0)) cdp.close();
	for (const f of fakes.splice(0)) f.close();
});

function presses(f: FakeCDP): any[] {
	return f.sent.filter(
		(m) => m.method === "Input.dispatchMouseEvent" && m.params.type === "mousePressed",
	);
}

const CHOOSER = {
	attached: true,
	open: true,
	cards: [
		{ index: 0, title: "Might", text: "more damage", x: 100, y: 40 },
		{ index: 1, title: "Vitality", text: "more life", x: 100, y: 80 },
	],
	reroll: null,
	skip: null,
	banish: null,
	banishing: false,
	opened_at: null,
	guard_age_ms: null,
};

/** A fake game that answers every Runtime.evaluate with `value`. */
function replies(value: any): FakeCDPScript {
	return (msg, reply) => {
		if (msg.method === "Runtime.evaluate") reply({ result: { value } });
		else reply({});
	};
}

test("pickLevelUp never presses before the 1200ms guard and retries once", async () => {
	let t = 0;
	const f = fake(replies(CHOOSER));
	const game = await connect(f);
	const sleep = async (ms: number) => {
		t += ms;
	};

	await expect(pickLevelUp(game, 1, { now: () => t, sleep })).resolves.toEqual({
		ok: false,
		reason: "guard",
	});
	expect(presses(f)).toHaveLength(0);

	t = 1500;
	await expect(pickLevelUp(game, 1, { now: () => t, sleep })).resolves.toEqual({
		ok: false,
		reason: "press_not_accepted",
	});
	expect(presses(f)).toHaveLength(2);
});

test("pickLevelUp presses the chosen card once the guard is over", async () => {
	let t = 0;
	let chooser: any = CHOOSER;
	let pressCount = 0;
	const f = fake((msg, reply) => {
		if (msg.method === "Input.dispatchMouseEvent") {
			if (msg.params.type === "mousePressed") {
				pressCount += 1;
				// The press landed: a fresh offer renders with a new guard stamp.
				chooser = {
					...CHOOSER,
					opened_at: 1,
					cards: [{ index: 0, title: "Next", text: "", x: 1, y: 2 }],
				};
			}
			return reply({});
		}
		if (msg.method === "Runtime.evaluate") return reply({ result: { value: chooser } });
		reply({});
	});
	const game = await connect(f);
	const sleep = async (ms: number) => {
		t += ms;
	};
	await pickLevelUp(game, 0, { now: () => t, sleep }); // first sighting: guard
	expect(pressCount).toBe(0);
	t = 1500;
	await expect(pickLevelUp(game, 0, { now: () => t, sleep })).resolves.toEqual({ ok: true });
	expect(pressCount).toBe(1);
	expect(presses(f)[0]?.params).toMatchObject({ x: 100, y: 40 });
});

test("levelUpCards maps the open chooser to index, name and text", async () => {
	const f = fake(replies(CHOOSER));
	await expect(levelUpCards(await connect(f))).resolves.toEqual([
		{ index: 0, name: "Might", text: "more damage" },
		{ index: 1, name: "Vitality", text: "more life" },
	]);
});

test("levelUpCards is empty when the chooser is closed", async () => {
	const f = fake(replies({ attached: true, open: false, cards: [] }));
	await expect(levelUpCards(await connect(f))).resolves.toEqual([]);
});

test("notify fires at most once per pending chooser", () => {
	const calls: number[] = [];
	const notifier = new LevelUpNotifier();
	const fire = (cards: LevelUpCard[]) =>
		notifier.observe(cards, (pending) => calls.push(pending.length));
	const cards = [
		{ index: 0, name: "Might", text: "" },
		{ index: 1, name: "Vitality", text: "" },
	];

	expect(fire(cards)).toBe(true);
	expect(fire(cards)).toBe(false);
	expect(calls).toEqual([2]);

	// The chooser resolved: the next offer is a new pending chooser again.
	expect(fire([])).toBe(false);
	expect(fire(cards)).toBe(true);
	expect(calls).toEqual([2, 2]);
});
