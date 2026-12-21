// Shared JS-semantics uint32 RNG primitives, ported from bot/js_prng.py in
// the d2 repo (itself a port of the game bundle's mulberry32 step and
// murmur-style avalanche finalize).
//
// JS bitwise operators work on signed 32-bit ints, so results are pushed
// back through `>>> 0` whenever a uint32 leaves this module.

export const MASK = 0xFFFFFFFF;

/** JS `Math.imul(a, b) >>> 0`: 32-bit wrapping product. */
export function imul(a: number, b: number): number {
	return Math.imul(a, b) >>> 0;
}

/** xor-shift-multiply avalanche, uint32 in/out. */
export function murmur(state: number): number {
	let x = state >>> 0;
	x ^= x >>> 16;
	x = imul(x, 2246822507);
	x ^= x >>> 13;
	x = imul(x, 3266489909);
	return (x ^ (x >>> 16)) >>> 0;
}

/** Advance a mulberry32 state; returns a value in [0, 1) and the next state. */
export function prngStep(state: number): { value: number; next: number } {
	const next = (state + 1831565813) >>> 0;
	let e = next;
	e = imul(e ^ (e >>> 15), e | 1);
	e ^= (e + imul(e ^ (e >>> 7), e | 61)) >>> 0;
	e >>>= 0;
	return { value: ((e ^ (e >>> 14)) >>> 0) / 4294967296, next };
}

/** Stateful clone of the bundle's PRNG (seeded by state). */
export class JsRandom {
	private state: number;

	constructor(seed: number) {
		this.state = seed >>> 0;
	}

	clone(): JsRandom {
		return new JsRandom(this.state);
	}

	next(): number {
		const step = prngStep(this.state);
		this.state = step.next;
		return step.value;
	}
}
