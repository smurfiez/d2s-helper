// Test helper: a minimal CDP endpoint over Bun.serve's WebSocket support.
// It serves /json with one page target and lets each test script the
// request/response and event traffic the real game would produce.

export type FakeCDPScript = (
	msg: any,
	reply: (result: any) => void,
	emit: (method: string, params: any) => void,
) => void;

export type FakeCDP = { port: number; sent: any[]; close(): void };

export function startFakeCDP(script: FakeCDPScript): FakeCDP {
	const sent: any[] = [];
	let stopped = false;

	const server = Bun.serve({
		port: 0,
		fetch(req, srv) {
			const url = new URL(req.url);
			if (url.pathname === "/json" || url.pathname === "/json/list") {
				return Response.json([
					{
						type: "page",
						webSocketDebuggerUrl: `ws://127.0.0.1:${srv.port}/devtools/page/1`,
					},
				]);
			}
			if (srv.upgrade(req)) return undefined;
			return new Response("not found", { status: 404 });
		},
		websocket: {
			message(ws, raw) {
				const msg = JSON.parse(String(raw));
				sent.push(msg);
				script(
					msg,
					(result) => ws.send(JSON.stringify({ id: msg.id, result })),
					(method, params) => ws.send(JSON.stringify({ method, params })),
				);
			},
		},
	});

	return {
		// Bun types `Server.port` as possibly undefined (unix sockets); this
		// server always listens on TCP, so the fallback is never taken.
		port: server.port ?? 0,
		sent,
		close() {
			if (stopped) return;
			stopped = true;
			server.stop(true);
		},
	};
}
