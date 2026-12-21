import type { InventorySnapshot, SortOutcome } from "../bun/inventory";
import type { AdvancePolicy, Settings, Toggle } from "../bun/settings";
import type { GameAction } from "./actions";
import type { Snapshot } from "./viewmodel";

// The shell's RPC contract. `Schema.<side>.requests` are requests that side
// handles; `Schema.<side>.messages` are messages that side receives.
// Requests flow view -> bun; the snapshot message flows bun -> view.

/** A game action plus the menu index / option it applies to. */
export type ActionRequest = GameAction & { args?: unknown };

export type ActionResult =
	| { ok: true; result?: unknown }
	| { ok: false; error: string };

/** Settings toggles, plus the window's always-on-top flag. */
export type ToggleRequest = {
	toggle: Toggle | "alwaysOnTop";
	value: boolean;
};

export type StopRequest = { stopped: boolean };

/** One item's tooltip, straight from the game's renderer. */
export type ItemLines = { name: string; lines: string[] };

export type ShellRPC = {
	bun: {
		requests: {
			getSnapshot: { params: undefined; response: Snapshot };
			/** Attach to the running game (the Forge card's Attach button). */
			attachGame: { params: undefined; response: ActionResult };
			runAction: { params: ActionRequest; response: ActionResult };
			setToggle: { params: ToggleRequest; response: ActionResult };
			setAdvancePolicy: { params: { policy: AdvancePolicy }; response: ActionResult };
			setStopped: { params: StopRequest; response: ActionResult };
			/** The hero's containers, null when not attached. */
			inventoryRead: { params: undefined; response: InventorySnapshot | null };
			/** Sort one container; keeps the returned undo for inventoryUndo. */
			inventorySort: { params: { container: string }; response: SortOutcome | null };
			inventoryUndo: { params: undefined; response: SortOutcome | null };
			itemLines: { params: { id: string }; response: ItemLines | null };
		};
		messages: Record<string, never>;
	};
	webview: {
		requests: Record<string, never>;
		messages: {
			snapshot: Snapshot;
		};
	};
};

export type { AdvancePolicy, Settings, Toggle };
