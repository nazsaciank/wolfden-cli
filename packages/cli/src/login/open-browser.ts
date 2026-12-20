import type { CliEnv } from "../env.ts";
import type { SpawnFn } from "../github.ts";

const SIMPLE_BROWSER = /^[\w./-]+$/;
const OPEN_TIMEOUT_MS = 5000;

/** Argv para abrir una URL, sin shell. `BROWSER` sólo vale si es un nombre simple. */
export function browserCommand(platform: NodeJS.Platform, url: string, opts: { wsl?: boolean; browser?: string | null } = {}): string[] {
	if (platform === "darwin") return ["open", url];
	if (platform === "win32") return ["rundll32", "url.dll,FileProtocolHandler", url];
	if (opts.browser && SIMPLE_BROWSER.test(opts.browser)) return [opts.browser, url];
	if (opts.wsl) return ["wslview", url];
	return ["xdg-open", url];
}

/** Abre el navegador; un fallo se informa por el resultado y nunca tira. */
export async function openBrowser(url: string, deps: { spawn: SpawnFn; platform: NodeJS.Platform; env: CliEnv }): Promise<{ ok: boolean }> {
	const cmd = browserCommand(deps.platform, url, { wsl: deps.env.wsl, browser: deps.env.browser });
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		const timeout = new Promise<null>((resolve) => {
			timer = setTimeout(() => resolve(null), OPEN_TIMEOUT_MS);
		});
		const result = await Promise.race([deps.spawn(cmd), timeout]);
		return { ok: result !== null && result.code === 0 };
	} catch {
		return { ok: false };
	} finally {
		if (timer) clearTimeout(timer);
	}
}
