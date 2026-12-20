import type { CliEnv } from "../env.ts";

/** Decide si el login intenta abrir el navegador de esta máquina. */
export function shouldUseBrowser(input: { env: CliEnv; platform: NodeJS.Platform; noBrowser: boolean }): boolean {
	const { env, platform, noBrowser } = input;
	if (noBrowser) return false;
	if (env.githubActions) return false;
	if (env.sshConnection || env.sshTty) return false;
	if (platform === "linux" && !env.display && !env.waylandDisplay && !env.wsl) return false;
	return true;
}
