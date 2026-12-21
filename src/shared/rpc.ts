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

export type ShellRPC = {
	bun: {
		requests: {
			getSnapshot: { params: undefined; response: Snapshot };
			runAction: { params: ActionRequest; response: ActionResult };
			setToggle: { params: ToggleRequest; response: ActionResult };
			setAdvancePolicy: { params: { policy: AdvancePolicy }; response: ActionResult };
			setStopped: { params: StopRequest; response: ActionResult };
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
