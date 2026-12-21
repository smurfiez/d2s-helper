// CDP (Chrome DevTools Protocol) transport over the game's WebSocket.
// Everything the helper does to the game goes through this connection:
// Runtime.evaluate calls into __d2game, Debugger events for scripts, and
// Input.dispatchMouseEvent presses on menus. It never dispatches movement.

export type CDPEvent = { method: string; params: any };

export class CDPError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "CDPError";
	}
}

type Target = { type?: string; webSocketDebuggerUrl?: string };

type Pending = { resolve: (value: any) => void; reject: (error: Error) => void };

type EventWaiter = {
	method: string;
	resolve: (params: any) => void;
	reject: (error: Error) => void;
	timer: ReturnType<typeof setTimeout>;
};

export class CDP {
	private nextId = 1;
	private readonly pending = new Map<number, Pending>();
	private readonly eventLog: CDPEvent[] = [];
	private readonly waiters: EventWaiter[] = [];
	private readonly closeHandlers = new Set<() => void>();
	private closed = false;

	private constructor(private readonly ws: WebSocket) {
		ws.addEventListener("message", (event) => this.onMessage(String(event.data)));
		ws.addEventListener("close", () => this.shutdown());
		ws.addEventListener("error", () => this.shutdown());
	}

	static async connect(port: number, timeoutMs = 15000): Promise<CDP> {
		const deadline = Date.now() + timeoutMs;
		let targets: Target[];
		try {
			const res = await fetch(`http://127.0.0.1:${port}/json`, {
				signal: AbortSignal.timeout(timeoutMs),
			});
			if (!res.ok) throw new CDPError(`Target list request failed with ${res.status}`);
			targets = (await res.json()) as Target[];
		} catch (err) {
			if (err instanceof CDPError) throw err;
			throw new CDPError(`Could not reach CDP on port ${port}: ${(err as Error).message}`);
		}

		const target = targets.find((t) => t.type === "page");
		if (!target?.webSocketDebuggerUrl) throw new CDPError(`No page target on port ${port}`);

		const ws = new WebSocket(target.webSocketDebuggerUrl);
		const remaining = Math.max(1, deadline - Date.now());
		await new Promise<void>((resolve, reject) => {
			const timer = setTimeout(() => {
				reject(new CDPError(`Timed out connecting to ${target.webSocketDebuggerUrl}`));
				try {
					ws.close();
				} catch {}
			}, remaining);
			ws.addEventListener(
				"open",
				() => {
					clearTimeout(timer);
					resolve();
				},
				{ once: true },
			);
			ws.addEventListener(
				"error",
				() => {
					clearTimeout(timer);
					reject(new CDPError(`WebSocket failed to connect to ${target.webSocketDebuggerUrl}`));
				},
				{ once: true },
			);
		});

		return new CDP(ws);
	}

	send(method: string, params?: object): Promise<any> {
		if (this.closed) return Promise.reject(new CDPError("CDP connection closed"));
		const id = this.nextId++;
		return new Promise((resolve, reject) => {
			this.pending.set(id, { resolve, reject });
			try {
				this.ws.send(JSON.stringify({ id, method, params: params ?? {} }));
			} catch (err) {
				this.pending.delete(id);
				reject(new CDPError(`Failed to send ${method}: ${(err as Error).message}`));
			}
		});
	}

	async evaluate(expression: string): Promise<any> {
		const response = await this.send("Runtime.evaluate", {
			expression,
			returnByValue: true,
			awaitPromise: true,
		});
		return response?.result?.value;
	}

	waitForEvent(method: string, timeoutMs: number): Promise<any> {
		const index = this.eventLog.findIndex((event) => event.method === method);
		if (index !== -1) {
			const [event] = this.eventLog.splice(index, 1);
			return Promise.resolve(event.params);
		}
		if (this.closed) return Promise.reject(new CDPError("CDP connection closed"));
		return new Promise((resolve, reject) => {
			const waiter: EventWaiter = {
				method,
				resolve,
				reject,
				timer: setTimeout(() => {
					const i = this.waiters.indexOf(waiter);
					if (i !== -1) this.waiters.splice(i, 1);
					reject(new CDPError(`Timed out after ${timeoutMs}ms waiting for ${method}`));
				}, timeoutMs),
			};
			this.waiters.push(waiter);
		});
	}

	get events(): CDPEvent[] {
		return this.eventLog;
	}

	close(): void {
		this.shutdown();
		try {
			this.ws.close();
		} catch {}
	}

	/**
	 * Be told when the connection dies (socket close, error or an explicit
	 * close). Returns an unsubscribe; fires immediately when already closed.
	 */
	onClose(handler: () => void): () => void {
		if (this.closed) {
			handler();
			return () => {};
		}
		this.closeHandlers.add(handler);
		return () => {
			this.closeHandlers.delete(handler);
		};
	}

	get isClosed(): boolean {
		return this.closed;
	}

	private shutdown(): void {
		if (this.closed) return;
		this.closed = true;
		const error = new CDPError("CDP connection closed");
		for (const { reject } of this.pending.values()) reject(error);
		this.pending.clear();
		for (const waiter of this.waiters.splice(0)) {
			clearTimeout(waiter.timer);
			waiter.reject(error);
		}
		for (const handler of this.closeHandlers) {
			try {
				handler();
			} catch {}
		}
		this.closeHandlers.clear();
	}

	private onMessage(raw: string): void {
		let msg: any;
		try {
			msg = JSON.parse(raw);
		} catch {
			return;
		}

		if (typeof msg?.id === "number") {
			const pending = this.pending.get(msg.id);
			if (!pending) return;
			this.pending.delete(msg.id);
			if (msg.error) {
				pending.reject(new CDPError(msg.error.message ?? String(msg.error)));
			} else {
				pending.resolve(msg.result);
			}
			return;
		}

		if (typeof msg?.method === "string") {
			const event: CDPEvent = { method: msg.method, params: msg.params ?? {} };
			this.eventLog.push(event);
			const index = this.waiters.findIndex((waiter) => waiter.method === event.method);
			if (index !== -1) {
				const [waiter] = this.waiters.splice(index, 1);
				clearTimeout(waiter.timer);
				waiter.resolve(event.params);
			}
		}
	}
}
