import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

export type Resolver = (host: string) => Promise<string[]>;

export type SignalUrlRejection = "scheme" | "credentials" | "host" | "port" | "address" | "resolve" | "invalid";

export type SignalUrlCheck = { ok: true; url: URL } | { ok: false; reason: SignalUrlRejection };

const defaultResolver: Resolver = async (host) => (await lookup(host, { all: true })).map((entry) => entry.address);

const BLOCKED_SUFFIXES = [".localhost", ".local", ".internal"];

function parseIpv4(ip: string): number[] | null {
	const parts = ip.split(".");
	if (parts.length !== 4) return null;
	const octets = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : Number.NaN));
	return octets.every((octet) => octet >= 0 && octet <= 255) ? octets : null;
}

function isBlockedIpv4(octets: number[]): boolean {
	const [a, b] = octets as [number, number, number, number];
	if (a === 0 || a === 10 || a === 127) return true;
	if (a === 100 && b >= 64 && b <= 127) return true;
	if (a === 169 && b === 254) return true;
	if (a === 172 && b >= 16 && b <= 31) return true;
	if (a === 192 && b === 168) return true;
	return a >= 224;
}

/** Expande una dirección IPv6 a ocho grupos de 16 bits; admite `::` y un sufijo IPv4 en notación decimal. */
function parseIpv6(ip: string): number[] | null {
	let text = ip.toLowerCase();
	const zone = text.indexOf("%");
	if (zone >= 0) text = text.slice(0, zone);
	const lastColon = text.lastIndexOf(":");
	const tail = text.slice(lastColon + 1);
	if (tail.includes(".")) {
		const v4 = parseIpv4(tail);
		if (!v4) return null;
		const hi = ((v4[0] as number) << 8) | (v4[1] as number);
		const lo = ((v4[2] as number) << 8) | (v4[3] as number);
		text = `${text.slice(0, lastColon + 1)}${hi.toString(16)}:${lo.toString(16)}`;
	}
	const halves = text.split("::");
	if (halves.length > 2) return null;
	const toGroups = (part: string): number[] | null => {
		if (part === "") return [];
		const groups = part.split(":").map((group) => (/^[0-9a-f]{1,4}$/.test(group) ? Number.parseInt(group, 16) : Number.NaN));
		return groups.every((group) => !Number.isNaN(group)) ? groups : null;
	};
	const head = toGroups(halves[0] as string);
	if (!head) return null;
	if (halves.length === 1) return head.length === 8 ? head : null;
	const rest = toGroups(halves[1] as string);
	if (!rest) return null;
	const missing = 8 - head.length - rest.length;
	if (missing < 1) return null;
	return [...head, ...new Array<number>(missing).fill(0), ...rest];
}

/** Una dirección que no se puede interpretar se bloquea: ante la duda no se dispara. */
export function isBlockedAddress(ip: string): boolean {
	const v4 = parseIpv4(ip);
	if (v4) return isBlockedIpv4(v4);
	const groups = parseIpv6(ip);
	if (!groups) return true;
	if (groups.every((group) => group === 0)) return true;
	const first = groups[0] as number;
	if (groups.slice(0, 7).every((group) => group === 0) && groups[7] === 1) return true;
	if ((first & 0xfe00) === 0xfc00) return true;
	if ((first & 0xffc0) === 0xfe80) return true;
	if ((first & 0xff00) === 0xff00) return true;
	const mapped = groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff;
	const compatible = groups.slice(0, 6).every((group) => group === 0);
	if (mapped || compatible) {
		const hi = groups[6] as number;
		const lo = groups[7] as number;
		return isBlockedIpv4([hi >> 8, hi & 0xff, lo >> 8, lo & 0xff]);
	}
	return false;
}

/**
 * La URL sale de un item del vault que puede editar un editor o alterar un server comprometido. La resolución DNS reduce el riesgo pero no
 * cierra un rebinding entre el chequeo y el pedido: es un riesgo aceptado, porque el pedido no lleva secretos más allá de la firma del webhook.
 */
export async function assertSafeSignalUrl(raw: string, options: { resolver?: Resolver } = {}): Promise<SignalUrlCheck> {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		return { ok: false, reason: "invalid" };
	}
	if (url.protocol !== "https:") return { ok: false, reason: "scheme" };
	if (url.username !== "" || url.password !== "") return { ok: false, reason: "credentials" };
	if (url.port !== "" && url.port !== "443") return { ok: false, reason: "port" };

	const host = url.hostname.toLowerCase().replace(/\.$/, "");
	if (host === "" || host === "localhost" || BLOCKED_SUFFIXES.some((suffix) => host.endsWith(suffix))) return { ok: false, reason: "host" };

	const literal = host.startsWith("[") ? host.slice(1, -1) : host;
	if (isIP(literal) !== 0) return isBlockedAddress(literal) ? { ok: false, reason: "address" } : { ok: true, url };

	let addresses: string[];
	try {
		addresses = await (options.resolver ?? defaultResolver)(host);
	} catch {
		return { ok: false, reason: "resolve" };
	}
	if (addresses.length === 0) return { ok: false, reason: "resolve" };
	if (addresses.some(isBlockedAddress)) return { ok: false, reason: "address" };
	return { ok: true, url };
}
