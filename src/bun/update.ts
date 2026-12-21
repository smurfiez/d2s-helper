// Updates from GitHub Releases. The release host is configured in
// electrobun.config.ts (release.baseUrl); Electrobun's Updater reads the
// per-platform metadata published there.
//
// The Updater only exists inside the packaged Electrobun app, so it is loaded
// lazily. That keeps this module importable by plain `bun test` (no framework
// install) and lets the pure quit-veto logic be tested on its own.
//
// The quit veto protects an action that is already in flight: quitting in the
// middle of a press could leave the game on a half-confirmed screen.
// Updater.applyUpdate() asks the same before-quit handlers for permission
// before it swaps the installed app.

import type { Watcher } from "./watcher";

export type UpdateCheck = { available: boolean; version?: string };

type UpdateInfo = {
	version: string;
	hash: string;
	updateAvailable: boolean;
	updateReady: boolean;
	error: string;
};

/** The slice of Electrobun's Updater this module uses. */
type UpdaterApi = {
	getLocalInfo(): Promise<{ version: string; channel: string }>;
	checkForUpdate(): Promise<UpdateInfo>;
	downloadUpdate(): Promise<unknown>;
	updateInfo(): UpdateInfo;
	applyUpdate(): Promise<{ state?: string } | undefined>;
};

async function updater(): Promise<UpdaterApi> {
	const mod = (await import("electrobun/main")) as unknown as { Updater: UpdaterApi };
	return mod.Updater;
}

/**
 * Whether a quit request must be refused: an action is in flight.
 *
 * Watcher is owned by the shell lane, so this reads a public `inFlight` getter
 * when one exists and otherwise the pass flag the watcher keeps while a tick
 * runs. A latched, idle watcher never vetoes.
 */
export function shouldVetoQuit(watcher: Watcher): boolean {
	const probe = watcher as unknown as { inFlight?: boolean; busy?: boolean };
	return probe.inFlight === true || probe.busy === true;
}

/**
 * Ask the release host whether a newer build is published. Network and
 * configuration failures read as "no update": the shell has no error slot
 * for this, and a failed check must never block the app.
 */
export async function checkForUpdate(): Promise<UpdateCheck> {
	try {
		const info = await (await updater()).checkForUpdate();
		if (!info.updateAvailable) return { available: false };
		return info.version ? { available: true, version: info.version } : { available: true };
	} catch (error) {
		console.warn("[update] check failed:", error);
		return { available: false };
	}
}

/**
 * Download and apply a published update, but only while the watcher is idle.
 * "vetoed" means an action was in flight (or the quit approval was refused);
 * "none" means there was nothing ready to apply.
 */
export async function applyUpdateWhenIdle(
	watcher: Watcher,
): Promise<"applied" | "vetoed" | "none"> {
	if (shouldVetoQuit(watcher)) return "vetoed";

	const api = await updater();
	const check = await api.checkForUpdate();
	if (!check.updateAvailable) return "none";

	await api.downloadUpdate();
	if (!api.updateInfo().updateReady) return "none";

	// An action may have started while the download ran.
	if (shouldVetoQuit(watcher)) return "vetoed";

	const operation = await api.applyUpdate();
	if (operation?.state === "completed") return "applied";
	if (operation?.state === "cancelled") return "vetoed";
	return "none";
}

/** The packaged app version, or null where the Updater is unavailable. */
export async function localVersion(): Promise<string | null> {
	try {
		return (await (await updater()).getLocalInfo()).version;
	} catch (error) {
		console.warn("[update] local version unavailable:", error);
		return null;
	}
}

export type QuitEvent = { response?: { allow: boolean } };
export type AppEvents = {
	on(event: "before-quit", handler: (event: QuitEvent) => void): void;
};

let quitWatcher: Watcher | null = null;

/** Point the quit veto at the live watcher, or detach it with null. */
export function setQuitWatcher(watcher: Watcher | null): void {
	quitWatcher = watcher;
}

/**
 * Install the before-quit handler: a quit request while the tracked watcher
 * is mid-action is refused and the app keeps running. Call once at startup;
 * register the watcher with setQuitWatcher when it is created.
 */
export function installQuitVeto(events: AppEvents): void {
	events.on("before-quit", (event) => {
		const watcher = quitWatcher;
		if (watcher !== null && shouldVetoQuit(watcher)) event.response = { allow: false };
	});
}
