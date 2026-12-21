import { expect, test } from "bun:test";

import { ALLOWED_ACTIONS, RefusedAction, guard } from "./actions";

test("allowed game actions pass", () => {
	guard({ kind: "game-api", name: "forge" });
});

test("direct save edits are refused", () => {
	expect(() => guard({ kind: "game-api", name: "saveMove" })).toThrow(RefusedAction);
});

test("unknown action names are refused", () => {
	expect(() => guard({ kind: "input", name: "heldWalkTo" })).toThrow(RefusedAction);
});

test("forbidden actions are absent from the allowlist", () => {
	for (const key of ["game-api:saveMove", "input:heldWalkTo", "input:pressKey", "game-api:setWorld", "game-api:setSave"]) {
		expect(ALLOWED_ACTIONS.has(key)).toBe(false);
	}
});

test("refusal names the action", () => {
	expect(() => guard({ kind: "game-api", name: "saveMove" })).toThrow("game-api:saveMove not allowed");
});
