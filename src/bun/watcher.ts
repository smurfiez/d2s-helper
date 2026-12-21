// The watcher: one pass reads the game and takes at most one menu action.
// This task owns the advance branch (a cleared tier's exit row); the siege,
// craft and level-up branches are added by later tasks.
//
// Every game read and press goes through the existing guarded primitives
// (Game.advance, clickExit), never through raw CDP. The stop latch wins over
// everything: a latched watcher dispatches nothing, not even a read.

import type { AuditLog } from "./audit";
import type { Game } from "./game";
import { clickExit } from "./input";
import type { AdvancePolicy, SettingsStore, Toggle } from "./settings";

/**
 * After a press the game needs a moment to travel; pressing again too soon
 * double-clicks the exit row instead of advancing. 4.5s covers the transition.
 */
export const EXIT_GUARD_MS = 4500;

/** Default period between watcher passes. */
const DEFAULT_INTERVAL_MS = 1000;

/**
 * Which exit to press for a policy: "next" takes the next tier, "repeat"
 * replays the cleared one. Index 0 is the town portal (home), so a match
 * there counts as no match: the watcher never travels home by accident.
 */
export function portalIndexFor(ways: string[], policy: AdvancePolicy): number | null {
	const wanted = policy === "repeat" ? "replay" : "next";
	const index = ways.indexOf(wanted);
	return index > 0 ? index : null;
}

export class Watcher {
	private readonly game: Game;
	private readonly settings: SettingsStore;
	private readonly audit: AuditLog;
	private readonly now: () => number;

	/** When the last press was sent; the exit guard counts from here. */
	private lastPressAt: number;
	/** The stop latch. Set by stop(), cleared by start(). */
	private latched = false;
	private reason: string | null = null;
	private timer: ReturnType<typeof setInterval> | undefined;
	/** A pass is in flight; the interval must not start a second one. */
	private busy = false;

	constructor(deps: {
		game: Game;
		settings: SettingsStore;
		audit: AuditLog;
		now?: () => number;
	}) {
		this.game = deps.game;
		this.settings = deps.settings;
		this.audit = deps.audit;
		this.now = deps.now ?? Date.now;
		// A fresh watcher waits out one guard window before its first press,
		// so attaching mid-transition never presses into a moving screen.
		this.lastPressAt = this.now();
	}

	/** Release the latch and begin ticking. */
	start(intervalMs = DEFAULT_INTERVAL_MS): void {
		this.latched = false;
		this.reason = null;
		if (this.timer !== undefined) return;
		this.timer = setInterval(() => {
			void this.tick().catch((error: unknown) => {
				this.audit.record({ at: this.now(), action: "watch:tick", result: String(error) });
			});
		}, intervalMs);
	}

	/** Latch the watcher: no game action is dispatched until start(). */
	stop(reason?: string): void {
		this.latched = true;
		this.reason = reason ?? null;
		if (this.timer !== undefined) {
			clearInterval(this.timer);
			this.timer = undefined;
		}
	}

	get stopped(): boolean {
		return this.latched;
	}

	/** Why the watcher latched, if the caller gave a reason. */
	get stopReason(): string | null {
		return this.reason;
	}

	setToggle(t: Toggle, on: boolean): void {
		const current = this.settings.get();
		this.settings.update({ toggles: { ...current.toggles, [t]: on } });
	}

	/** One pass. The only entry point tests call. */
	async tick(): Promise<void> {
		if (this.latched || this.busy) return;
		this.busy = true;
		try {
			const settings = this.settings.get();
			if (!settings.toggles.advance) return;
			if (this.now() - this.lastPressAt < EXIT_GUARD_MS) return;

			const advance = await this.game.advance();
			if (this.latched || !advance.clearing) return;

			const index = portalIndexFor(advance.exits.ways, settings.advancePolicy);
			if (index === null) return;
			const portal = advance.exits.portals.find((entry) => entry.index === index);
			if (!portal) return;

			this.lastPressAt = this.now();
			const result = await clickExit(this.game, portal.x, portal.y, index);
			this.audit.record({ at: this.now(), action: "input:clickExit", result });
		} finally {
			this.busy = false;
		}
	}
}
