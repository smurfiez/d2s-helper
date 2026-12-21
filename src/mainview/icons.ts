import { itemIcon } from "../shared/itemicons";

// Thin builders over the inline sprite in index.html: one <svg><use> per
// glyph, no per-item images and no icon fonts.

const SVG_NS = "http://www.w3.org/2000/svg";

/** One sprite glyph, e.g. svgIcon("icon-now"). */
export function svgIcon(symbol: string, cls = "icon"): SVGSVGElement {
	const svg = document.createElementNS(SVG_NS, "svg");
	svg.setAttribute("class", cls);
	svg.setAttribute("aria-hidden", "true");
	const use = document.createElementNS(SVG_NS, "use");
	use.setAttribute("href", `#${symbol}`);
	svg.append(use);
	return svg;
}

/** The equipment-category glyph for one item. */
export function itemIconSvg(base: string | null, type: string | null): SVGSVGElement {
	return svgIcon(itemIcon(base, type), "item-icon");
}
