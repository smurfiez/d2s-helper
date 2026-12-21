import { describe, expect, test } from "bun:test";
import { itemIcon } from "./itemicons";

describe("itemIcon", () => {
	test("weapon bases map to their glyph", () => {
		expect(itemIcon("Short Sword", null)).toBe("icon-sword");
		expect(itemIcon("War Axe", null)).toBe("icon-axe");
		expect(itemIcon("Hunters Bow", null)).toBe("icon-bow");
		expect(itemIcon("Maiden Javelin", null)).toBe("icon-spear");
		expect(itemIcon("Pike", null)).toBe("icon-spear");
	});

	test("armor bases map to their glyph", () => {
		expect(itemIcon("Cap", null)).toBe("icon-helm");
		expect(itemIcon("Ring Mail", null)).toBe("icon-chest");
		expect(itemIcon("Gauntlets", null)).toBe("icon-gloves");
		expect(itemIcon("Boots", null)).toBe("icon-boots");
		expect(itemIcon("Sash", null)).toBe("icon-belt");
		expect(itemIcon("Kite Shield", null)).toBe("icon-shield");
	});

	test("jewelry and consumables map to their glyph", () => {
		expect(itemIcon("Ring", null)).toBe("icon-ring");
		expect(itemIcon("Amulet", null)).toBe("icon-amulet");
		expect(itemIcon("Small Charm", null)).toBe("icon-charm");
		expect(itemIcon("Healing Potion", null)).toBe("icon-potion");
	});

	test("the type is used when the base says nothing", () => {
		expect(itemIcon(null, "ring")).toBe("icon-ring");
		expect(itemIcon("Mystery", "boots")).toBe("icon-boots");
	});

	test("unknown bases fall back to the gem", () => {
		expect(itemIcon("Mystery Thing", null)).toBe("icon-gem");
		expect(itemIcon(null, null)).toBe("icon-gem");
	});
});
