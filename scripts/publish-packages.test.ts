import { describe, expect, test } from "bun:test";
import { planPublish, type PackageRef } from "./publish-packages";

const core: PackageRef = { name: "@wolfden-vault/core", version: "1.1.0", dir: "/core" };
const cli: PackageRef = { name: "@wolfden-vault/cli", version: "1.1.0", dir: "/cli" };
const plan = (published: string[]) => planPublish([core, cli], (p) => published.includes(p.name)).map((s) => `${s.name}:${s.action}`);

describe("planPublish", () => {
	test("ninguno existe: publica core y después cli", () => {
		expect(plan([])).toEqual(["@wolfden-vault/core:publish", "@wolfden-vault/cli:publish"]);
	});

	test("sólo core existe (reintento tras un fallo de cli): saltea core y publica cli", () => {
		expect(plan(["@wolfden-vault/core"])).toEqual(["@wolfden-vault/core:skip", "@wolfden-vault/cli:publish"]);
	});

	test("los dos existen: no publica nada", () => {
		expect(plan(["@wolfden-vault/core", "@wolfden-vault/cli"])).toEqual(["@wolfden-vault/core:skip", "@wolfden-vault/cli:skip"]);
	});
});
