import type {
	CraftActionStep,
	CraftActionResult,
	CraftQueueEntryView,
	CraftView,
} from "../bun/craft";
import type { InventorySnapshot, SortOutcome } from "../bun/inventory";
import type { AdvancePolicy, Settings, Toggle } from "../bun/settings";
import type { GameAction } from "./actions";
import type { Snapshot, WindowMode } from "./viewmodel";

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
			runAction: { params: ActionRequest; response: ActionResult };
			setToggle: { params: ToggleRequest; response: ActionResult };
			setAdvancePolicy: { params: { policy: AdvancePolicy }; response: ActionResult };
			setStopped: { params: StopRequest; response: ActionResult };
			/** Persist the siege door preference order. */
			setSiegePrefs: {
				params: { doors: ("cow" | "thief")[] };
				response: ActionResult;
			};
			/** Compact (unmaximize + small) or expanded (maximize) window. */
			setWindowMode: { params: { mode: WindowMode }; response: ActionResult };
			/** Ask the release host for an update; the result lands in Snapshot.update. */
			checkUpdates: { params: undefined; response: Snapshot["update"] };
			/** Spawn the game and wait for its CDP port; the attach loop connects. */
			launchGame: { params: undefined; response: ActionResult };
			/** Kill, wait for the port to close, spawn and wait again. */
			relaunchGame: { params: undefined; response: ActionResult };
			/** Kill the game and wait for its port to close. */
			quitGame: { params: undefined; response: ActionResult };
			/** The hero's containers, null when not attached. */
			inventoryRead: { params: undefined; response: InventorySnapshot | null };
			/** Sort one container; keeps the returned undo for inventoryUndo. */
			inventorySort: { params: { container: string }; response: SortOutcome | null };
			inventoryUndo: { params: undefined; response: SortOutcome | null };
			itemLines: { params: { id: string }; response: ItemLines | null };
			/** The game's own item art, as a data URI (null when unavailable). */
			itemSprite: {
				params: { name?: string | null; base?: string | null };
				response: { uri: string | null };
			};
			/** The Craft card's live view (queue entry, seed, offer, plan). */
			craftRead: { params: undefined; response: CraftView | null };
			/** One craft action: pick, reroll, raise or leave. */
			craftAct: { params: { step: CraftActionStep }; response: CraftActionResult };
			/** Save the target queue (add, remove, reorder). */
			craftQueueSet: { params: { queue: CraftQueueEntryView[] }; response: ActionResult };
			/** Start a craft run from camp. */
			craftStart: { params: undefined; response: CraftActionResult };
			/** Collect a won craft's item. */
			craftCollect: {
				params: undefined;
				response: { ok: boolean; error: string | null; item: string | null };
			};
			/** Candidate keep lines for a class/base. */
			craftSuggestions: { params: { cls: string; base: string | null }; response: string[] };
			/** The class's craftable bases. */
			craftBases: { params: { cls: string }; response: string[] };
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
