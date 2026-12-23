import { describe, expect, test } from "bun:test";
import { assertSafeSignalUrl, isBlockedAddress } from "./guard.ts";

const publicResolver = async () => ["76.76.21.21"];

const reason = async (url: string, resolver = publicResolver) => {
	const result = await assertSafeSignalUrl(url, { resolver });
	return result.ok ? "ok" : result.reason;
};

describe("assertSafeSignalUrl", () => {
	test("host público https", async () => {
		expect(await reason("https://api.vercel.com/v1/integrations/deploy/x/y")).toBe("ok");
	});
	test("esquema, credenciales y puerto", async () => {
		expect(await reason("http://api.vercel.com/x")).toBe("scheme");
		expect(await reason("https://user:pass@api.vercel.com/")).toBe("credentials");
		expect(await reason("https://api.vercel.com:8443/")).toBe("port");
		expect(await reason("no es una url")).toBe("invalid");
	});
	test("hosts internos", async () => {
		for (const url of ["https://localhost/", "https://x.localhost/", "https://db.internal/", "https://nas.local/"]) expect(await reason(url)).toBe("host");
	});
	test("IP literal bloqueada", async () => {
		for (const url of [
			"https://127.0.0.1/",
			"https://10.1.2.3/",
			"https://169.254.169.254/",
			"https://[::1]/",
			"https://[fd00::1]/",
			"https://[::ffff:192.168.0.1]/",
			"https://100.64.0.1/",
			"https://0.0.0.0/",
		])
			expect(await reason(url)).toBe("address");
	});
	test("hostname que resuelve a una privada entre varias", async () => {
		expect(await reason("https://example.com/", async () => ["76.76.21.21", "10.0.0.5"])).toBe("address");
	});
	test("falla de resolución", async () => {
		expect(
			await reason("https://example.com/", async () => {
				throw new Error("ENOTFOUND");
			}),
		).toBe("resolve");
	});
});

describe("isBlockedAddress", () => {
	test("rangos", () => {
		for (const ip of ["172.16.0.1", "172.31.255.1", "192.168.1.1", "224.0.0.1", "255.255.255.255", "fe80::1", "ff02::1", "::", "::ffff:7f00:1", "198.18.0.1", "198.19.255.1", "192.0.0.8", "2002:c0a8:0101::1", "2002:0808:0808::1", "2001:0:4136:e378:8000:63bf:3fff:fdd2", "64:ff9b::7f00:1", "64:ff9b::a00:1", "::8.8.8.8", "100::1", "5000::1"]) expect(isBlockedAddress(ip)).toBe(true);
		for (const ip of ["8.8.8.8", "172.32.0.1", "100.63.0.1", "2606:4700:4700::1111", "::ffff:8.8.8.8", "64:ff9b::808:808", "2001:4860:4860::8888", "198.20.0.1", "192.0.1.1"]) expect(isBlockedAddress(ip)).toBe(false);
	});
});
