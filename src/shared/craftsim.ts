// Craft-seed simulation, ported from bot/craftsim.py in the d2 repo: a
// faithful port of the game's offer RNG (`H1`/`P1` bodies in the itemArt
// chunk). All arithmetic is uint32, matching JS `Math.imul`/bitwise
// semantics; the fixtures exported from the d2 repo are the conformance
// vectors.

import { JsRandom, imul, murmur } from "./jsprng";

const JEWELLERY: ReadonlySet<string> = new Set(["Ring", "Amulet"]);

/**
 * Bundle `P1` (`H1` historical): a fresh deterministic stream per offer.
 * Returns a function drawing the next float from that stream.
 */
export function h1Stream(seed: number, picks: number, deals: number): () => number {
	const state = murmur(
		(seed >>> 0) ^
			murmur(imul(picks + 1, 2654435761) ^ murmur(imul(deals + 1, 2146121005))),
	);
	const rng = new JsRandom(state);
	return () => rng.next();
}

/**
 * Bundle `BJe`: weighted sampling without replacement. Weights are read
 * live from `weight`; the input pool is left untouched.
 */
export function weightedSample<T>(pool: T[], weight: (t: T) => number, n: number, rng: () => number): T[] {
	const items = pool.slice();
	const out: T[] = [];
	while (out.length < n && items.length > 0) {
		let total = 0;
		for (const item of items) total += weight(item);
		let e = rng() * total;
		let idx = 0;
		while (idx < items.length - 1 && e >= weight(items[idx])) {
			e -= weight(items[idx]);
			idx++;
		}
		out.push(items.splice(idx, 1)[0]);
	}
	return out;
}

/** The 4 bases wave 1 will offer for this seed/class, in offer order. */
export function predictWave1(seed: number, cls: string, pools: Record<string, string[]>): string[] {
	const pool = Object.prototype.hasOwnProperty.call(pools, cls) ? pools[cls] : undefined;
	if (!pool || pool.length === 0) return [];
	return weightedSample(pool.slice(), (name) => (JEWELLERY.has(name) ? 1.5 : 1), 4, h1Stream(seed, 0, 0));
}
