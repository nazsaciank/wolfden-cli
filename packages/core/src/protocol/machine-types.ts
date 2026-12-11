/**
 * Tipos de dominio de las identidades de máquina. Los literales se declaran acá y no se importan de `@/modules/database`:
 * lo importa también el CLI, sin `@/constants/environments`, `@/modules/database`, mongoose ni `next/*`.
 */
export type MachineKind = "laptop" | "github";
export type MachineScope = "read";
export type MachineTerm = 30 | 90 | 365;
export type MachineRejectReason = "expired" | "revoked" | "wrongRepository" | "wrongBranch" | "pullRequest";

export type MachineView = {
	uid: string;
	name: string;
	kind: MachineKind;
	status: "active" | "expired" | "revoked";
	publicKey: string;
	expiresAt: string | null;
	lastUsedAt: string | null;
	github: { repository: string; repositoryId: string; refs: string[] } | null;
	groups: { uid: string; title: string; itemUids: string[] }[];
	pendingWraps: number;
	/** Aprobada con una clave del vault que el owner ya no tiene (reset con pérdida): hay que revocarla y volver a vincularla. */
	needsRelink: boolean;
};

/** un item que la máquina leyó, con su grupo y la última lectura conocida (`null` si sólo queda el registro persistente). */
export type ReadItemView = { itemUid: string; title: string; groupTitle: string; lastReadAt: string | null };

/** historial de una máquina, lecturas y rechazos. */
export type MachineActivityEntry =
	| { kind: "read"; at: string; itemTitle: string | null; ip: string | null }
	| { kind: "rejected"; at: string; reason: MachineRejectReason; ip: string | null };

export type MachineOwnedGroup = { uid: string; title: string; items: { uid: string; title: string; confirmOnReveal: boolean }[]; isMember: boolean };

export type MachineCredential = { v: 1; server: string; machineUid: string; ownerUid: string; access: string; key: string };
