import { afterEach, expect, test } from "bun:test";

import { ANCHORS, acquireD2Game, isGameBundle, offsetToPosition } from "./attach";
import { CDP } from "./cdp";
import { startFakeCDP, type FakeCDP, type FakeCDPScript } from "./fakecdp";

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

const GAME_URL = "http://127.0.0.1:9333/assets/Game-abc123.js";
const SOURCE = ANCHORS.join("\n...\n");

// Replies to the attach handshake: no handle yet, one game bundle whose
// source holds every anchor. Optionally pauses on the last breakpoint.
function attachScript(opts: { pause?: boolean } = {}): FakeCDPScript {
	let breakpoints = 0;
	return (msg, reply, emit) => {
		switch (msg.method) {
			case "Runtime.evaluate":
				reply({ result: { value: false } });
				return;
			case "Debugger.enable":
				emit("Debugger.scriptParsed", { scriptId: "7", url: GAME_URL });
				reply({});
				return;
			case "Debugger.getScriptSource":
				reply({ scriptSource: SOURCE });
				return;
			case "Debugger.setBreakpoint": {
				breakpoints += 1;
				reply({ breakpointId: `b${breakpoints}` });
				if (opts.pause && breakpoints === ANCHORS.length) {
					emit("Debugger.paused", {
						callFrames: [{ callFrameId: "f1", functionName: "sampleIntent", location: {} }],
					});
				}
				return;
			}
			default:
				reply({});
		}
	};
}

test("offsetToPosition counts LF lines and columns", () => {
	expect(offsetToPosition("ab\ncd\nef", 4)).toEqual({ line: 1, column: 1 });
});

test("offsetToPosition handles the start, newline and end offsets", () => {
	const source = "ab\ncd\nef";
	expect(offsetToPosition(source, 0)).toEqual({ line: 0, column: 0 });
	expect(offsetToPosition(source, 2)).toEqual({ line: 0, column: 2 });
	expect(offsetToPosition(source, 3)).toEqual({ line: 1, column: 0 });
	expect(offsetToPosition(source, source.length)).toEqual({ line: 2, column: 2 });
});

test("isGameBundle matches Game-*.js only", () => {
	expect(isGameBundle(GAME_URL)).toBe(true);
	expect(isGameBundle("Game-1.js")).toBe(true);
	expect(isGameBundle("http://127.0.0.1:9333/assets/index.js")).toBe(false);
	expect(isGameBundle("http://127.0.0.1:9333/assets/game-abc.js")).toBe(false);
});

test("attach reuses an existing handle", async () => {
	const f = fake((msg, reply) =>
		reply(msg.method === "Runtime.evaluate" ? { result: { value: true } } : {}),
	);
	const cdp = await connect(f);
	await expect(acquireD2Game(cdp)).resolves.toEqual({ how: "reused" });
});

test("attach acquires via a breakpoint and cleans up", async () => {
	const f = fake(attachScript({ pause: true }));
	const cdp = await connect(f);
	await expect(acquireD2Game(cdp)).resolves.toEqual({ how: "acquired", fn: "sampleIntent" });

	const evaluate = f.sent.find((msg) => msg.method === "Debugger.evaluateOnCallFrame");
	expect(evaluate?.params).toEqual({
		callFrameId: "f1",
		expression: "globalThis.__d2game = this; 1",
	});

	const methods = f.sent.map((msg) => msg.method);
	expect(methods).toContain("Debugger.resume");
	expect(methods).toContain("Debugger.disable");
	expect(
		f.sent.some(
			(msg) => msg.method === "Debugger.removeBreakpoint" && msg.params.breakpointId === "b1",
		),
	).toBe(true);

	// Each breakpoint sits one character inside its anchor's block.
	const { line, column } = offsetToPosition(SOURCE, ANCHORS[0].length + 1);
	const first = f.sent.find((msg) => msg.method === "Debugger.setBreakpoint");
	expect(first?.params.location).toEqual({ scriptId: "7", lineNumber: line, columnNumber: column });
});

test("attach waits for a game bundle parsed after enabling", async () => {
	const f = fake((msg, reply, emit) => {
		if (msg.method === "Runtime.evaluate") return reply({ result: { value: false } });
		if (msg.method === "Debugger.enable") {
			reply({});
			setTimeout(() => emit("Debugger.scriptParsed", { scriptId: "9", url: GAME_URL }), 10);
			return;
		}
		if (msg.method === "Debugger.getScriptSource") return reply({ scriptSource: SOURCE });
		if (msg.method === "Debugger.setBreakpoint") {
			reply({ breakpointId: "b1" });
			emit("Debugger.paused", {
				callFrames: [{ callFrameId: "f2", functionName: "layout", location: {} }],
			});
			return;
		}
		reply({});
	});
	const cdp = await connect(f);
	await expect(acquireD2Game(cdp)).resolves.toEqual({ how: "acquired", fn: "layout" });
});

test("no game frame within the wait gives a retry message", async () => {
	const f = fake(attachScript());
	const cdp = await connect(f);
	await expect(acquireD2Game(cdp, 50)).rejects.toThrow(/start a run|stand in camp/i);
	expect(f.sent.some((msg) => msg.method === "Debugger.removeBreakpoint")).toBe(true);
});
