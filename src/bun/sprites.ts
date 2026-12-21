// The game's own item art, read from the user's install at runtime.
//
// The game writes its data to "D2 Survivors/d2" under the platform's app-data
// root; that directory holds items.json and the PNGs it points at. Nothing is
// copied into this app: a sprite is read on demand, turned into a data URI and
// cached in memory for the session. Every failure (no install, no items.json,
// a bad entry, a path that leaves the data dir, a missing PNG) is just null.

import { readFileSync } from "node:fs";
import { posix as posixPath, resolve, sep, win32 as winPath } from "node:path";

/** Where the game keeps items.json and its sprite PNGs. */
export function gameDataDir(
	platform: NodeJS.Platform,
	home: string,
	appData: string,
): string {
	if (platform === "win32") return winPath.join(appData, "D2 Survivors", "d2");
	if (platform === "darwin") {
		return posixPath.join(home, "Library", "Application Support", "D2 Survivors", "d2");
	}
	// macOS and Windows are the supported platforms; other systems get the
	// XDG-style guess so the helper still looks somewhere sensible.
	return posixPath.join(home, ".local", "share", "D2 Survivors", "d2");
}

/** Sections of items.json, in override order (uniques/sets win over bases). */
const SECTIONS = [
	"bases",
	"uniques",
	"sets",
	"gems",
	"runes",
	"quest",
	"pickups",
	"objects",
	"gemSocket",
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The sprite path of one items.json entry: its first inv entry's file. */
function fileOf(entry: unknown): string | null {
	if (!isRecord(entry)) return null;
	const inv = entry["inv"];
	if (!Array.isArray(inv) || inv.length === 0) return null;
	const first = inv[0];
	if (!isRecord(first)) return null;
	const file = first["file"];
	return typeof file === "string" && file.length > 0 ? file : null;
}

export class SpriteTable {
	private readonly dir: string;
	private names: Map<string, string> | null = null;
	/** Resolved path -> data URI (or null when unreadable), for the session. */
	private readonly cache = new Map<string, string | null>();

	constructor(dir: string) {
		this.dir = dir;
	}

	/** Name -> sprite file from every section; later sections override bases. */
	private load(): Map<string, string> {
		if (this.names) return this.names;
		const names = new Map<string, string>();
		try {
			const raw: unknown = JSON.parse(
				readFileSync(resolve(this.dir, "items.json"), "utf-8"),
			);
			if (isRecord(raw)) {
				for (const section of SECTIONS) {
					const entries = raw[section];
					if (!isRecord(entries)) continue;
					for (const [name, entry] of Object.entries(entries)) {
						const file = fileOf(entry);
						if (file) names.set(name, file);
					}
				}
			}
		} catch {
			// No install, no items.json or bad JSON: every lookup is null.
		}
		this.names = names;
		return names;
	}

	/** Resolve a sprite path inside the data dir; null when it escapes it. */
	private resolveFile(file: string): string | null {
		const root = resolve(this.dir);
		const target = resolve(root, file);
		const prefix = root.endsWith(sep) ? root : `${root}${sep}`;
		return target.startsWith(prefix) ? target : null;
	}

	private uri(file: string): string | null {
		const path = this.resolveFile(file);
		if (path === null) return null;
		const cached = this.cache.get(path);
		if (cached !== undefined) return cached;
		let uri: string | null = null;
		try {
			uri = `data:image/png;base64,${readFileSync(path).toString("base64")}`;
		} catch {
			uri = null;
		}
		this.cache.set(path, uri);
		return uri;
	}

	/**
	 * The data URI for an item's art: the display name first (uniques and sets
	 * take precedence), then its base name. Null when nothing matches.
	 */
	spriteFor(name: string | null, base: string | null): string | null {
		const names = this.load();
		for (const candidate of [name, base]) {
			if (!candidate) continue;
			const file = names.get(candidate);
			if (file) return this.uri(file);
		}
		return null;
	}
}
