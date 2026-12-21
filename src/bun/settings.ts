import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// User settings live in <dir>/settings.json. Every field is validated on
// load: a missing or malformed field falls back to its default instead of
// discarding the rest of the file. Writes go through a temp file + rename so
// a crash never leaves a half-written settings.json behind.

export type Toggle = "advance" | "siegeAuto" | "craftQueue" | "levelUpNotify";
export type AdvancePolicy = "next" | "repeat" | "town";
export type Door = "cow" | "thief";

export type CraftQueueEntry = {
	id: string;
	cls: string;
	name: string;
	base: string | null;
	keep: string[];
};

export type Settings = {
	cdpPort: number;
	gamePath: string | null;
	profileDir: string | null;
	advancePolicy: AdvancePolicy;
	toggles: Record<Toggle, boolean>;
	siegePrefs: { doors: Door[] };
	forgeKeep: Record<string, string[]>;
	craftQueue: CraftQueueEntry[];
	alwaysOnTop: boolean;
};

const TOGGLES: Toggle[] = ["advance", "siegeAuto", "craftQueue", "levelUpNotify"];
const DOORS: Door[] = ["cow", "thief"];

function clone<T>(value: T): T {
	return structuredClone(value);
}

function defaultAppData(platform: NodeJS.Platform, home: string): string {
	if (platform === "win32") return process.env["APPDATA"] ?? join(home, "AppData", "Roaming");
	if (platform === "darwin") return join(home, "Library", "Application Support");
	return process.env["XDG_CONFIG_HOME"] ?? join(home, ".config");
}

export function defaultSettings(platform: NodeJS.Platform, home: string, appData: string): Settings {
	const darwin = platform === "darwin";
	return {
		cdpPort: 9333,
		gamePath: darwin ? "/Applications/D2 Survivors.app" : null,
		profileDir: darwin
			? `${home}/Library/Application Support/D2 Survivors CDP`
			: platform === "win32"
				? `${appData}\\d2-lite\\game-profile`
				: `${appData}/d2-lite/game-profile`,
		advancePolicy: "next",
		toggles: { advance: true, siegeAuto: true, craftQueue: true, levelUpNotify: true },
		siegePrefs: { doors: ["cow", "thief"] },
		forgeKeep: {},
		craftQueue: [],
		alwaysOnTop: false,
	};
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
	return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function mergeToggles(base: Record<Toggle, boolean>, raw: unknown): Record<Toggle, boolean> {
	const out = { ...base };
	if (!isRecord(raw)) return out;
	for (const key of TOGGLES) {
		const value = raw[key];
		if (typeof value === "boolean") out[key] = value;
	}
	return out;
}

function mergeDoors(base: Door[], raw: unknown): Door[] {
	if (!isRecord(raw)) return [...base];
	const doors = raw["doors"];
	if (!Array.isArray(doors)) return [...base];
	const valid = DOORS.filter((door) => doors.includes(door));
	return valid.length > 0 ? valid : [...base];
}

function mergeForgeKeep(raw: unknown): Record<string, string[]> | null {
	if (!isRecord(raw)) return null;
	const out: Record<string, string[]> = {};
	for (const [key, value] of Object.entries(raw)) {
		if (isStringArray(value)) out[key] = [...value];
	}
	return out;
}

function mergeCraftQueue(raw: unknown): CraftQueueEntry[] | null {
	if (!Array.isArray(raw)) return null;
	const out: CraftQueueEntry[] = [];
	for (const item of raw) {
		if (!isRecord(item)) continue;
		const id = item["id"];
		const cls = item["cls"];
		const name = item["name"];
		const base = item["base"];
		const keep = item["keep"];
		if (typeof id !== "string" || typeof cls !== "string" || typeof name !== "string") continue;
		if (!(base === null || typeof base === "string")) continue;
		if (!isStringArray(keep)) continue;
		out.push({ id, cls, name, base, keep: [...keep] });
	}
	return out;
}

function parseSettings(raw: unknown, base: Settings): Settings {
	if (!isRecord(raw)) return clone(base);

	const cdpPort = raw["cdpPort"];
	const gamePath = raw["gamePath"];
	const profileDir = raw["profileDir"];
	const advancePolicy = raw["advancePolicy"];
	const alwaysOnTop = raw["alwaysOnTop"];

	return {
		cdpPort:
			typeof cdpPort === "number" && Number.isInteger(cdpPort) && cdpPort > 0 && cdpPort < 65536
				? cdpPort
				: base.cdpPort,
		gamePath: gamePath === null || typeof gamePath === "string" ? gamePath : base.gamePath,
		profileDir: profileDir === null || typeof profileDir === "string" ? profileDir : base.profileDir,
		advancePolicy:
			advancePolicy === "next" || advancePolicy === "repeat" || advancePolicy === "town"
				? advancePolicy
				: base.advancePolicy,
		toggles: mergeToggles(base.toggles, raw["toggles"]),
		siegePrefs: { doors: mergeDoors(base.siegePrefs.doors, raw["siegePrefs"]) },
		forgeKeep: mergeForgeKeep(raw["forgeKeep"]) ?? clone(base.forgeKeep),
		craftQueue: mergeCraftQueue(raw["craftQueue"]) ?? clone(base.craftQueue),
		alwaysOnTop: typeof alwaysOnTop === "boolean" ? alwaysOnTop : base.alwaysOnTop,
	};
}

export class SettingsStore {
	private readonly dir: string;
	private readonly defaults: Settings;
	private current: Settings;

	constructor(dir: string, defaults?: Settings) {
		this.dir = dir;
		this.defaults = defaults
			? clone(defaults)
			: defaultSettings(process.platform, homedir(), defaultAppData(process.platform, homedir()));
		this.current = this.load();
	}

	private file(): string {
		return join(this.dir, "settings.json");
	}

	private load(): Settings {
		try {
			const text = readFileSync(this.file(), "utf-8");
			return parseSettings(JSON.parse(text), this.defaults);
		} catch {
			return clone(this.defaults);
		}
	}

	get(): Settings {
		return clone(this.current);
	}

	update(patch: Partial<Settings>): Settings {
		this.current = parseSettings(patch, this.current);
		this.persist();
		return this.get();
	}

	private persist(): void {
		mkdirSync(this.dir, { recursive: true });
		const target = this.file();
		const tmp = `${target}.${randomUUID()}.tmp`;
		writeFileSync(tmp, `${JSON.stringify(this.current, null, "\t")}\n`, "utf-8");
		renameSync(tmp, target);
	}
}
