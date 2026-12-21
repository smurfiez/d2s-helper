// Equipment category → SVG symbol id for the item cells drawn by the Forge
// shelf and the Inventory grids. Pure string matching: the base name wins,
// the item type is a fallback, and anything unknown is the neutral gem.

const RULES: ReadonlyArray<readonly [string, RegExp]> = [
	["icon-sword", /sword/i],
	["icon-axe", /axe/i],
	["icon-bow", /bow/i],
	["icon-spear", /javelin|spear|pike/i],
	["icon-helm", /helm|crown|mask|\bcap\b/i],
	// Armor before jewelry: "Ring Mail" is a chest piece, not a ring.
	["icon-chest", /armor|mail|plate|coat/i],
	["icon-gloves", /gloves|gauntlets|bracers/i],
	["icon-boots", /boots/i],
	["icon-belt", /belt|sash/i],
	["icon-shield", /shield/i],
	["icon-ring", /\bring\b/i],
	["icon-amulet", /amulet/i],
	["icon-charm", /charm/i],
	["icon-potion", /potion/i],
];

/** The SVG symbol id for one item, e.g. "icon-sword" or "icon-gem". */
export function itemIcon(base: string | null, type: string | null): string {
	const haystack = `${base ?? ""} ${type ?? ""}`;
	for (const [symbol, pattern] of RULES) {
		if (pattern.test(haystack)) return symbol;
	}
	return "icon-gem";
}
