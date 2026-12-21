import { afterEach, expect, test } from "bun:test";

import { CDP, CDPError } from "./cdp";
import { startFakeCDP, type FakeCDP } from "./fakecdp";

const fakes: FakeCDP[] = [];
const connections: CDP[] = [];

function fake(script: Parameters<typeof startFakeCDP>[0]): FakeCDP {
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

test("pairs out-of-order responses with their requests", async () => {
	const f = fake((msg, reply) => setTimeout(() => reply({ id: msg.id }), msg.id === 2 ? 0 : 10));
	const cdp = await connect(f);
	const [a, b] = await Promise.all([cdp.send("A"), cdp.send("B")]);
	expect(a).toEqual({ id: 1 });
	expect(b).toEqual({ id: 2 });
});

test("buffers events until waitForEvent consumes them", async () => {
	const f = fake((_msg, reply, emit) => {
		emit("Debugger.scriptParsed", { url: "Game-1.js" });
		reply({});
	});
	const cdp = await connect(f);
	await cdp.send("Debugger.enable");
	await expect(cdp.waitForEvent("Debugger.scriptParsed", 1000)).resolves.toMatchObject({ url: "Game-1.js" });
	expect(cdp.events.some((event) => event.method === "Debugger.scriptParsed")).toBe(false);
});

test("waitForEvent resolves an event that arrives later", async () => {
	const f = fake((msg, reply, emit) => {
		if (msg.method === "Enable") emit("Runtime.executionContextCreated", { id: 7 });
		reply({});
	});
	const cdp = await connect(f);
	const waiting = cdp.waitForEvent("Runtime.executionContextCreated", 1000);
	await cdp.send("Enable");
	await expect(waiting).resolves.toMatchObject({ id: 7 });
});

test("evaluate returns the by-value result", async () => {
	const f = fake((_msg, reply) => reply({ result: { value: 42 } }));
	const cdp = await connect(f);
	await expect(cdp.evaluate("40 + 2")).resolves.toBe(42);
	expect(f.sent[0]).toMatchObject({
		method: "Runtime.evaluate",
		params: { expression: "40 + 2", returnByValue: true, awaitPromise: true },
	});
});

test("pending calls reject when the socket closes", async () => {
	const f = fake(() => {});
	const cdp = await connect(f);
	const pending = cdp.send("Never.replies");
	f.close();
	await expect(pending).rejects.toThrow(CDPError);
});

test("waitForEvent times out with CDPError", async () => {
	const f = fake((_msg, reply) => reply({}));
	const cdp = await connect(f);
	await expect(cdp.waitForEvent("Never.emitted", 50)).rejects.toThrow(CDPError);
});
