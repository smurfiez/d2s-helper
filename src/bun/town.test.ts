import { afterEach, expect, test } from "bun:test";

import { CDP } from "./cdp";
import { startFakeCDP, type FakeCDP, type FakeCDPScript } from "./fakecdp";
import { Game } from "./game";
import {
	beginGameAction,
	chooseCampTarget,
	driveToCamp,
	goHome,
	returnToTown,
	saveAndExit,
} from "./town";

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
	act: 2,
	exits: {
		ways: ["home", "next", "replay"],
		portals: [
			{ index: 0, x: 100, y: 50 },
			{ index: 1, x: 200, y: 60 },
			{ index: 2, x: 300, y: 70 },
		],
	},
	portal: null,
	siege: false,
	craft: false,
	terror: false,
};

/** A fake game for exit-row presses: advance data plus the armed exit. */
function townScript(opts: { armed?: number | null; advance: any }) {
	let armed = opts.armed ?? null;
	let disarms = 0;
	const script: FakeCDPScript = (msg, reply) => {
		if (msg.method !== "Runtime.evaluate") return reply({});
		const expression: string = msg.params?.expression ?? "";
		if (expression.includes("disarmExit")) {
			disarms += 1;
			armed = null;
			reply({ result: { value: 1 } });
			return;
		}
		if (expression.includes("exitArmed")) {
			reply({ result: { value: armed } });
			return;
		}
		if (expression.includes("pendingChests")) {
			reply({ result: { value: opts.advance } });
			return;
		}
		reply({ result: { value: LAYOUT } });
	};
	return { script, disarms: () => disarms };
}

test("goHome clicks the home exit with explicit home", async () => {
	const { script } = townScript({ armed: 0, advance: CLEARING });
	const f = fake(script);
	await goHome(await connect(f));
	const pressed = presses(f);
	expect(pressed).toHaveLength(2); // arm press + confirm press
	expect(pressed[0]?.params).toMatchObject({ x: 210, y: 105, button: "left" });
	expect(pressed[1]?.params).toMatchObject({ x: 210, y: 105 });
});

test("goHome never confirms a different armed exit", async () => {
	const { script, disarms } = townScript({ armed: 1, advance: CLEARING });
	const f = fake(script);
	await expect(goHome(await connect(f))).rejects.toThrow(/wrong_exit_armed/);
	expect(presses(f)).toHaveLength(1);
	expect(disarms()).toBe(1);
});

test("goHome refuses when the screen has no home exit", async () => {
	const advance = { ...CLEARING, exits: { ways: ["next", "replay"], portals: CLEARING.exits.portals } };
	const { script } = townScript({ armed: null, advance });
	const f = fake(script);
	await expect(goHome(await connect(f))).rejects.toThrow(/no home exit/);
	expect(presses(f)).toHaveLength(0);
});

test("goHome is a no-op in camp", async () => {
	const f = fake((msg, reply) => {
		if (msg.method === "Runtime.evaluate") reply({ result: { value: { ...LAYOUT, camp: true } } });
		else reply({});
	});
	await goHome(await connect(f));
	expect(presses(f)).toHaveLength(0);
});

test("returnToTown presses exit 0 even when it is not labelled home", async () => {
	const advance = { ...CLEARING, exits: { ways: ["menu", "next"], portals: CLEARING.exits.portals } };
	const { script } = townScript({ armed: 0, advance });
	const f = fake(script);
	await returnToTown(await connect(f));
	expect(presses(f)).toHaveLength(2);
	expect(presses(f)[0]?.params).toMatchObject({ x: 210, y: 105 });
});

test("saveAndExit is refused while the watcher has an action in flight", async () => {
	const f = fake((_msg, reply) => reply({}));
	const game = await connect(f);
	const release = beginGameAction();
	try {
		await expect(saveAndExit(game)).rejects.toThrow(/in flight/);
	} finally {
		release();
	}
});

test("saveAndExit pauses, confirms twice and resolves once the run is left", async () => {
	let saveExits = 0;
	let resumes = 0;
	const f = fake((msg, reply) => {
		if (msg.method !== "Runtime.evaluate") return reply({});
		const expression: string = msg.params.expression;
		if (expression.includes("d2bot:save-exit-step")) {
			if (expression.includes('const step = "pause"')) {
				return reply({ result: { value: { attached: true, state: "paused", error: null } } });
			}
			if (expression.includes('const step = "resume"')) {
				resumes += 1;
				return reply({ result: { value: { attached: true, state: "paused" } } });
			}
			saveExits += 1;
			return reply({
				result: {
					value: { attached: true, state: saveExits >= 2 ? "select" : "paused", error: null },
				},
			});
		}
		return reply({
			result: { value: { attached: true, state: saveExits >= 2 ? "select" : "paused", camp: false } },
		});
	});
	const game = await connect(f);
	await saveAndExit(game, { guard: () => {}, waitMs: 100, sleep: async () => {} });
	expect(saveExits).toBe(2);
	expect(resumes).toBe(0);
});

test("saveAndExit resumes the paused run when leaving times out", async () => {
	let resumes = 0;
	const f = fake((msg, reply) => {
		if (msg.method !== "Runtime.evaluate") return reply({});
		const expression: string = msg.params.expression;
		if (
			expression.includes("d2bot:save-exit-step") &&
			expression.includes('const step = "resume"')
		) {
			resumes += 1;
			return reply({ result: { value: { attached: true, state: "paused" } } });
		}
		if (expression.includes("d2bot:save-exit-step")) {
			return reply({ result: { value: { attached: true, state: "paused", error: null } } });
		}
		return reply({ result: { value: { attached: true, state: "paused", camp: false } } });
	});
	const game = await connect(f);
	await expect(
		saveAndExit(game, { guard: () => {}, waitMs: 0, sleep: async () => {} }),
	).rejects.toThrow(/timed out/);
	expect(resumes).toBe(1);
});

test("chooseCampTarget never presses a run-starting or wrong-mode label", () => {
	expect(chooseCampTarget(["PLAY ONLINE", "PLAY OFFLINE"], "menu")).toBe("PLAY ONLINE");
	expect(chooseCampTarget(["PLAY OFFLINE"], "menu")).toBeNull();
	expect(chooseCampTarget(["HARDCORE", "SOFTCORE"], "online", { mode: "softcore" })).toBe(
		"SOFTCORE",
	);
	expect(chooseCampTarget(["SIEGE", "NEW RUN", "ENTER CAMP"], "camp")).toBe("ENTER CAMP");
	expect(chooseCampTarget(["Amazon", "Enter Camp"], "hero", { hero: "amazon" })).toBe("Amazon");
	expect(() => chooseCampTarget([], "nope" as any)).toThrow();
});

test("driveToCamp presses the online camp menu through to camp", async () => {
	let step = 0;
	let t = 0;
	const f = fake((msg, reply) => {
		if (msg.method === "Input.dispatchMouseEvent") {
			if (msg.params.type === "mousePressed") step += 1;
			return reply({});
		}
		if (msg.method !== "Runtime.evaluate") return reply({});
		const expression: string = msg.params.expression;
		if (expression.includes("d2bot:camp-hero")) return reply({ result: { value: "amazon" } });
		if (expression.includes("d2bot:camp-mode")) return reply({ result: { value: "softcore" } });
		if (expression.includes("d2bot:frontend")) {
			return reply({
				result: {
					value:
						step === 0
							? {
									open: true,
									targets: [
										{ label: "PLAY ONLINE", x: 300, y: 300, width: 200, height: 30, disabled: false },
									],
									map: { scale: 1, offX: 0, offY: 0 },
								}
							: { open: false, targets: [], map: { scale: 1, offX: 0, offY: 0 } },
				},
			});
		}
		return reply({
			result: { value: { attached: true, state: step === 0 ? "select" : "camp", camp: step > 0 } },
		});
	});
	const game = await connect(f);
	const result = await driveToCamp(game, {
		sleep: async (ms) => {
			t += ms;
		},
		now: () => t,
		waitMs: 5000,
		settleMs: 1,
	});
	expect(result.ok).toBe(true);
	expect(result.pressed).toEqual(["PLAY ONLINE"]);
	expect(presses(f)).toHaveLength(1);
	expect(presses(f)[0]?.params).toMatchObject({ x: 400, y: 315, button: "left" });
});

test("driveToCamp is a no-op when the game is already in camp", async () => {
	const f = fake((msg, reply) => {
		if (msg.method !== "Runtime.evaluate") return reply({});
		const expression: string = msg.params.expression;
		if (expression.includes("d2bot:camp-hero")) return reply({ result: { value: "amazon" } });
		if (expression.includes("d2bot:camp-mode")) return reply({ result: { value: "softcore" } });
		if (expression.includes("d2bot:frontend")) {
			return reply({ result: { value: { open: false, targets: [], map: { scale: 1, offX: 0, offY: 0 } } } });
		}
		return reply({ result: { value: { attached: true, state: "camp", camp: true } } });
	});
	const result = await driveToCamp(await connect(f), { sleep: async () => {} });
	expect(result.ok).toBe(true);
	expect(result.pressed).toEqual([]);
	expect(presses(f)).toHaveLength(0);
});
