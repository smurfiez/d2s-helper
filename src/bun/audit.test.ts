import { expect, test } from "bun:test";

import { AuditLog } from "./audit";

test("audit keeps the newest entries bounded", () => {
	const log = new AuditLog();
	for (let i = 0; i < 300; i++) {
		log.record({ at: i, action: "read:state", result: i });
	}
	const entries = log.entries();
	expect(entries).toHaveLength(200);
	expect(entries[entries.length - 1]?.result).toBe(299);
	expect(entries[0]?.result).toBe(100);
});

test("entries are returned oldest to newest as a copy", () => {
	const log = new AuditLog();
	log.record({ at: 1, action: "read:state", result: { hp: 3 } });
	log.record({ at: 2, action: "game-api:forge", result: null });

	const entries = log.entries();
	expect(entries.map((e) => e.action)).toEqual(["read:state", "game-api:forge"]);
	(entries as { length: number }).length = 0;
	expect(log.entries()).toHaveLength(2);
});

test("recorded times never go backwards", () => {
	const log = new AuditLog();
	log.record({ at: 5, action: "read:state", result: null });
	log.record({ at: 3, action: "read:state", result: null });
	expect(log.entries().map((e) => e.at)).toEqual([5, 5]);
});
