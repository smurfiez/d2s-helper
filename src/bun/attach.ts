// Attach to the game's `__d2game` handle.
//
// The live bundle is minified, so the handle cannot be read off a global. It is
// taken from a paused stack frame inside the game's own input handler instead;
// no bundle or app change is involved. `layout` runs every frame from the
// Game's tick in every state, so a fresh launch can be attached at the main
// menu too.

import { CDP, CDPError } from "./cdp";

export const ANCHORS = ["sampleIntent(){", "pressHit(e,t){", "moveVector(){", "layout(){"] as const;

const GAME_BUNDLE = /Game-.*\.js/;

export function isGameBundle(url: string): boolean {
	return GAME_BUNDLE.test(url);
}

/** 0-based line/column of `offset`, the units CDP locations use. */
export function offsetToPosition(source: string, offset: number): { line: number; column: number } {
	const target = Math.max(0, Math.min(offset, source.length));
	let line = 0;
	let lineStart = 0;
	for (let i = 0; i < target; i++) {
		if (source.charCodeAt(i) === 10) {
			line += 1;
			lineStart = i + 1;
		}
	}
	return { line, column: target - lineStart };
}

type ScriptParsed = { scriptId?: string; url?: string };

function gameScripts(cdp: CDP): ScriptParsed[] {
	return cdp.events
		.filter((event) => event.method === "Debugger.scriptParsed")
		.map((event) => event.params as ScriptParsed)
		.filter((params) => isGameBundle(params.url ?? ""));
}

async function bestEffort(cdp: CDP, method: string, params?: object): Promise<void> {
	try {
		await cdp.send(method, params);
	} catch {
		// Teardown must never mask the attach result.
	}
}

async function removeBreakpoints(cdp: CDP, breakpoints: string[]): Promise<void> {
	for (const breakpointId of breakpoints) {
		await bestEffort(cdp, "Debugger.removeBreakpoint", { breakpointId });
	}
}

export async function acquireD2Game(
	cdp: CDP,
	waitMs = 15000,
): Promise<{ how: "reused" | "acquired"; fn?: string }> {
	if (await cdp.evaluate("!!globalThis.__d2game")) return { how: "reused" };

	await cdp.send("Runtime.enable");
	await cdp.send("Debugger.enable");

	let bundle = gameScripts(cdp).at(-1);
	const deadline = Date.now() + waitMs;
	while (!bundle && Date.now() < deadline) {
		let params: ScriptParsed;
		try {
			params = await cdp.waitForEvent("Debugger.scriptParsed", deadline - Date.now());
		} catch {
			break;
		}
		if (isGameBundle(params?.url ?? "")) bundle = params;
	}
	if (!bundle) throw new CDPError("Game-*.js not found in the renderer");

	// Newest candidates first: a stale entry from a dead renderer may still
	// sit in the buffer ahead of the live bundle.
	const candidates = gameScripts(cdp);
	if (!candidates.includes(bundle)) candidates.push(bundle);
	let source: string | null = null;
	for (const candidate of [...candidates].reverse()) {
		try {
			const result = await cdp.send("Debugger.getScriptSource", { scriptId: candidate.scriptId });
			if (typeof result?.scriptSource === "string") {
				source = result.scriptSource;
				bundle = candidate;
				break;
			}
		} catch {
			// Stale scriptId (page reloaded): try the next candidate.
		}
	}
	if (source === null) throw new CDPError("Game-*.js not found in the renderer");

	const breakpoints: string[] = [];
	for (const anchor of ANCHORS) {
		const at = source.indexOf(anchor);
		if (at < 0) continue;
		const { line, column } = offsetToPosition(source, at + anchor.length + 1);
		try {
			const result = await cdp.send("Debugger.setBreakpoint", {
				location: { scriptId: bundle.scriptId, lineNumber: line, columnNumber: column },
			});
			if (typeof result?.breakpointId === "string") breakpoints.push(result.breakpointId);
		} catch {
			// One unusable anchor must not sink the attach.
		}
	}
	if (breakpoints.length === 0) throw new CDPError("no usable breakpoint in the game bundle");

	let paused: { callFrames?: { callFrameId?: string; functionName?: string }[] };
	try {
		paused = await cdp.waitForEvent("Debugger.paused", waitMs);
	} catch {
		await removeBreakpoints(cdp, breakpoints);
		throw new CDPError(
			`no game frame reached in ${Math.round(waitMs / 1000)}s - start a run or stand in camp, then retry`,
		);
	}

	const frame = paused?.callFrames?.[0];
	let fn: string | undefined;
	let failure: Error | null = null;
	try {
		if (!frame?.callFrameId) throw new CDPError("Debugger.paused without a call frame");
		fn = typeof frame.functionName === "string" ? frame.functionName : undefined;
		const result = await cdp.send("Debugger.evaluateOnCallFrame", {
			callFrameId: frame.callFrameId,
			expression: "globalThis.__d2game = this; 1",
		});
		if (result?.exceptionDetails) {
			const description =
				result.exceptionDetails.exception?.description ?? result.exceptionDetails.text;
			throw new CDPError(`evaluate failed: ${description}`);
		}
	} catch (err) {
		failure = err instanceof Error ? err : new CDPError(String(err));
	} finally {
		await removeBreakpoints(cdp, breakpoints);
		await bestEffort(cdp, "Debugger.resume");
		await bestEffort(cdp, "Debugger.disable");
	}
	if (failure) throw failure;
	return fn === undefined ? { how: "acquired" } : { how: "acquired", fn };
}
