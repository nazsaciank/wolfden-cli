/**
 * Constantes del contrato de la API. Lo importa también el CLI: sin `@/constants/environments`, `@/modules/database`, mongoose ni `next/*`.
 */
export const API_VERSION = 1;
export const CLIENT_HEADER = "x-wolfden-client";
export const API_HEADER = "x-wolfden-api";
export const REVEAL_BATCH_MAX = 25;
export const ITEMS_LIST_MAX = 500;
export const LINK_CODE_LENGTH = 8;
export const LINK_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const LINK_CODE_TTL_MS = 10 * 60_000;
export const LINK_POLL_INTERVAL_MS = 2_000;
export const MACHINE_NAME_MAX = 60;
export const CREDENTIAL_PREFIX = { access: "wfd_acc_", key: "wfd_key_", token: "wfd_tok_", credential: "wfd_cred_", run: "wfd_run_" } as const;
export const RUN_SECRET_HEADER = "x-wolfden-run";
export const RUN_POLL_INTERVAL_MS = 2_000;
export const RUN_APPROVAL_WAIT_MS = 10 * 60_000;
export const ROTATION_SIGNALS_MAX = 5;
