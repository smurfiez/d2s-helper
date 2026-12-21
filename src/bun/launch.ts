// Cross-platform game launch.
//
// The game always starts with the CDP debug port and a user-data profile that
// lives outside its own install folders, so the helper can attach without
// touching saves. Process handling is injected (spawn / kill / portOpen) so
// this module is testable without a real game install: the launcher decides
// what to run, when to wait and what to report, never how the OS does it.

import { homedir } from "node:os";
import { posix as posixPath, win32 as winPath } from "node:path";

import { acquireD2Game } from "./attach";
import { CDP } from "./cdp";
import { Game } from "./game";
import type { Settings, SettingsStore } from "./settings";
import { driveToCamp } from "./town";

export type SpawnFn = (argv: string[], env: Record<string, string>) => { pid: number };
export type KillFn = (pattern: string) => Promise<void>;
export type PortFn = (port: number) => Promise<boolean>;

export type LaunchResult = {
	ok: boolean;
	error?: string;
	stage: "spawn" | "port" | "attach" | "camp" | "done";
};

/**
 * Attach to `__d2game` on the game's CDP port, then drive the game's own
 * frontend menu to camp. Injected in tests; the default returns the camp/done
 * stage, while a test stub may return nothing (reported as stage "attach").
 */
export type AttachFn = (port: number) => Promise<LaunchResult | void>;

export type LauncherOptions = {
	settings: SettingsStore;
	spawn: SpawnFn;
	kill: KillFn;
	portOpen: PortFn;
	platform?: string;
	attach?: AttachFn;
	sleep?: (ms: number) => Promise<void>;
	portTimeoutMs?: number;
	portPollMs?: number;
	killTimeoutMs?: number;
};

const PORT_TIMEOUT_MS = 30_000;
const PORT_POLL_MS = 200;
const KILL_TIMEOUT_MS = 10_000;

function pathFor(platform: string): typeof posixPath {
	return platform === "win32" ? winPath : posixPath;
}

/**
 * The executable to spawn. A macOS `.app` setting is expanded to the binary
 * inside the bundle; Windows settings already point at the exe. Never guesses
 * an install path: an unset setting stays null.
 */
export function resolveGamePath(s: Settings, platform: string): string | null {
	if (!s.gamePath) return null;
	if (platform === "darwin" && s.gamePath.endsWith(".app")) {
		const name = posixPath.basename(s.gamePath, ".app");
		return posixPath.join(s.gamePath, "Contents", "MacOS", name);
	}
	return s.gamePath;
}

function defaultProfileDir(platform: string): string {
	if (platform === "win32") {
		const appData = process.env["APPDATA"] ?? winPath.join(homedir(), "AppData", "Roaming");
		return winPath.join(appData, "d2-lite", "game-profile");
	}
	if (platform === "darwin") {
		return posixPath.join(homedir(), "Library", "Application Support", "D2 Survivors CDP");
	}
	const config = process.env["XDG_CONFIG_HOME"] ?? posixPath.join(homedir(), ".config");
	return posixPath.join(config, "d2-lite", "game-profile");
}

function contains(parent: string, child: string, platform: string): boolean {
	const p = pathFor(platform);
	const fold = (value: string): string => (platform === "win32" ? value.toLowerCase() : value);
	const base = fold(p.resolve(parent));
	const target = fold(p.resolve(child));
	if (target === base) return true;
	return target.startsWith(base.endsWith(p.sep) ? base : `${base}${p.sep}`);
}

/**
 * The `D2S_USER_DATA` profile passed to the game. A configured profile inside
 * the game's own folder is refused in favour of the platform default: the game
 * must never write its CDP profile into its install folder.
 */
export function resolveProfileDir(s: Settings, platform: string): string {
	const fallback = defaultProfileDir(platform);
	if (!s.profileDir) return fallback;
	if (s.gamePath && contains(s.gamePath, s.profileDir, platform)) return fallback;
	return s.profileDir;
}

/** `argv` for the game: the executable plus the CDP debug port. */
export function launchArgv(gamePath: string, port: number): string[] {
	return [gamePath, `--remote-debugging-port=${port}`];
}

/**
 * What the injected killer should match. macOS matches the full executable
 * path (`pkill -f <path>`); Windows matches the image name
 * (`taskkill /IM "<name>" /F`).
 */
function killPattern(gamePath: string | null, platform: string): string {
	if (platform === "win32") {
		return gamePath ? winPath.basename(gamePath) : "D2 Survivors.exe";
	}
	return gamePath ?? "D2 Survivors";
}

function envWithProfile(profileDir: string): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (value !== undefined) env[key] = value;
	}
	env["D2S_USER_DATA"] = profileDir;
	return env;
}

function message(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

// The real attach: connect over CDP, acquire the game handle, then drive the
// game's own menu to camp. The handle stays on the page, so the connection is
// closed once the work is done.
async function attachGame(port: number): Promise<LaunchResult> {
	const cdp = await CDP.connect(port);
	try {
		await acquireD2Game(cdp);
		const camp = await driveToCamp(new Game(cdp));
		if (!camp.ok) return { ok: false, stage: "camp", error: camp.reason ?? "camp_refused" };
		return { ok: true, stage: "done" };
	} finally {
		cdp.close();
	}
}

export class Launcher {
	private readonly settings: SettingsStore;
	private readonly spawn: SpawnFn;
	private readonly kill: KillFn;
	private readonly portOpen: PortFn;
	private readonly platform: string;
	private readonly attach: AttachFn;
	private readonly sleep: (ms: number) => Promise<void>;
	private readonly portTimeoutMs: number;
	private readonly portPollMs: number;
	private readonly killTimeoutMs: number;

	constructor(opts: LauncherOptions) {
		this.settings = opts.settings;
		this.spawn = opts.spawn;
		this.kill = opts.kill;
		this.portOpen = opts.portOpen;
		this.platform = opts.platform ?? process.platform;
		this.attach = opts.attach ?? attachGame;
		this.sleep = opts.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
		this.portTimeoutMs = opts.portTimeoutMs ?? PORT_TIMEOUT_MS;
		this.portPollMs = opts.portPollMs ?? PORT_POLL_MS;
		this.killTimeoutMs = opts.killTimeoutMs ?? KILL_TIMEOUT_MS;
	}

	private async portIsOpen(port: number): Promise<boolean> {
		try {
			return await this.portOpen(port);
		} catch {
			return false;
		}
	}

	private async waitForPort(port: number): Promise<LaunchResult> {
		const deadline = Date.now() + this.portTimeoutMs;
		while (true) {
			if (await this.portIsOpen(port)) return { ok: true, stage: "port" };
			if (Date.now() >= deadline) break;
			await this.sleep(this.portPollMs);
		}
		return {
			ok: false,
			stage: "port",
			error: `CDP port ${port} did not open within ${this.portTimeoutMs} ms`,
		};
	}

	private async waitForGone(port: number): Promise<boolean> {
		const deadline = Date.now() + this.killTimeoutMs;
		while (Date.now() < deadline && (await this.portIsOpen(port))) {
			await this.sleep(this.portPollMs);
		}
		return !(await this.portIsOpen(port));
	}

	private spawnGame(): LaunchResult {
		const settings = this.settings.get();
		const gamePath = resolveGamePath(settings, this.platform);
		if (!gamePath) {
			return {
				ok: false,
				stage: "spawn",
				error: `game path is not set for ${this.platform} - set it in settings`,
			};
		}
		try {
			this.spawn(launchArgv(gamePath, settings.cdpPort), envWithProfile(resolveProfileDir(settings, this.platform)));
		} catch (err) {
			return { ok: false, stage: "spawn", error: message(err) };
		}
		return { ok: true, stage: "spawn" };
	}

	private async attachGame(port: number): Promise<LaunchResult> {
		try {
			const outcome = await this.attach(port);
			if (outcome) return outcome;
			return { ok: true, stage: "attach" };
		} catch (err) {
			return { ok: false, stage: "attach", error: message(err) };
		}
	}

	/** Spawn the game and wait until its CDP port answers. No attach. */
	async hardLaunch(): Promise<LaunchResult> {
		const spawned = this.spawnGame();
		if (!spawned.ok) return spawned;
		return this.waitForPort(this.settings.get().cdpPort);
	}

	/** Spawn, wait for the port, then attach to `__d2game`. */
	async launchGame(): Promise<LaunchResult> {
		const launched = await this.hardLaunch();
		if (!launched.ok) return launched;
		return this.attachGame(this.settings.get().cdpPort);
	}

	private async stop(): Promise<LaunchResult> {
		const settings = this.settings.get();
		const pattern = killPattern(resolveGamePath(settings, this.platform), this.platform);
		try {
			await this.kill(pattern);
		} catch (err) {
			return { ok: false, stage: "spawn", error: `could not stop the game: ${message(err)}` };
		}
		if (!(await this.waitForGone(settings.cdpPort))) {
			return {
				ok: false,
				stage: "port",
				error: `CDP port ${settings.cdpPort} is still open after ${this.killTimeoutMs} ms`,
			};
		}
		return { ok: true, stage: "done" };
	}

	/** Kill the running game and wait for its port to close. */
	async quitGame(): Promise<void> {
		const stopped = await this.stop();
		if (!stopped.ok) throw new Error(stopped.error);
	}

	/** Kill the running game, start it again fresh and attach. */
	async restartGame(): Promise<LaunchResult> {
		const stopped = await this.stop();
		if (!stopped.ok) return stopped;
		const launched = await this.hardLaunch();
		if (!launched.ok) return launched;
		return this.attachGame(this.settings.get().cdpPort);
	}
}
