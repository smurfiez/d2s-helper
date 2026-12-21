export type ActionKind = "input" | "game-api" | "read";

export type GameAction = { kind: ActionKind; name: string };

export class RefusedAction extends Error {
	constructor(action: string) {
		super(`${action} not allowed`);
		this.name = "RefusedAction";
	}
}

/**
 * Every game action this app may take. Keys are "<kind>:<name>".
 *
 * Movement, raw key presses and anything that writes game state or saves are
 * deliberately absent and must stay that way.
 */
const ALLOWED = [
	"input:pressWorld",
	"input:pressPortal",
	"input:clickExit",
	"input:disarmExit",
	"game-api:startCraft",
	"game-api:pickCraft",
	"game-api:craftCollect",
	"game-api:pressCraftReroll",
	"game-api:pressCraftRaise",
	"game-api:pressCraftLeave",
	"game-api:forge",
	"game-api:startSiege",
	"game-api:enableAutoPick",
	"game-api:pickBoon",
	"game-api:pickLevelUp",
	"game-api:goHome",
	"game-api:saveAndExit",
	"game-api:inventoryAct",
	"read:state",
	"read:advance",
	"read:exitArmed",
	"read:inventory",
	"read:itemLines",
	"read:forgeItems",
	"read:forgeState",
	"read:craftSeed",
	"read:craftCards",
	"read:levelUpCards",
	"read:siegeDoors",
] as const;

export const ALLOWED_ACTIONS: ReadonlySet<string> = new Set(ALLOWED);

/** Throws `RefusedAction` unless the action is on the allowlist. */
export function guard(action: GameAction): void {
	const key = `${action.kind}:${action.name}`;
	if (!ALLOWED_ACTIONS.has(key)) throw new RefusedAction(key);
}
