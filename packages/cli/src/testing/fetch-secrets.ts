import type { Writer } from "../fetch-secrets.ts";

export function memoryWriter() {
	const chunks: string[] = [];
	const writer: Writer = {
		write(chunk) {
			chunks.push(typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk));
			return true;
		},
	};
	return { writer, text: () => chunks.join("") };
}
