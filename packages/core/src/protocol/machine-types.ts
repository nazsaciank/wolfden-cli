/** Tipos de las identidades de máquina que viajan por la API y por la credencial del CLI. */
export type MachineKind = "laptop" | "github";
export type MachineScope = "read";
export type MachineTerm = 30 | 90 | 365;
export type MachineRejectReason = "expired" | "revoked" | "wrongRepository" | "wrongBranch" | "pullRequest";

export type MachineCredential = { v: 1; server: string; machineUid: string; ownerUid: string; access: string; key: string };
