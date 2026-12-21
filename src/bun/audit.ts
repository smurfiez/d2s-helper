export type AuditEntry = { at: number; action: string; result: unknown };

const DEFAULT_LIMIT = 200;

/** Fixed-size ring buffer of the most recent game actions. */
export class AuditLog {
	readonly #limit: number;
	readonly #buf: (AuditEntry | undefined)[];
	#next = 0;
	#size = 0;
	#lastAt = Number.NEGATIVE_INFINITY;

	constructor(limit = DEFAULT_LIMIT) {
		if (!Number.isInteger(limit) || limit <= 0) throw new RangeError("limit must be a positive integer");
		this.#limit = limit;
		this.#buf = new Array(limit);
	}

	record(entry: AuditEntry): void {
		// Timestamps never go backwards, even if the game clock does.
		const at = Math.max(entry.at, this.#lastAt);
		this.#lastAt = at;
		this.#buf[this.#next] = { ...entry, at };
		this.#next = (this.#next + 1) % this.#limit;
		this.#size = Math.min(this.#size + 1, this.#limit);
	}

	/** Oldest to newest, as a copy. */
	entries(): readonly AuditEntry[] {
		const out: AuditEntry[] = [];
		const start = this.#size === this.#limit ? this.#next : 0;
		for (let i = 0; i < this.#size; i++) {
			out.push(this.#buf[(start + i) % this.#limit]!);
		}
		return out;
	}
}
