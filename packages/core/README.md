# @wolfden-vault/core

Cripto zero-knowledge y contrato de la API de máquinas de Wolfden Vault. Corre igual en el navegador, en un Worker, en Bun y en Node: no usa `node:*` ni variables de entorno.

## Subpaths

- `@wolfden-vault/core/crypto/*`: derivación de llaves, sobres AES-GCM, pares P-256, apertura de copias selladas y esquemas Zod. Un archivo por módulo (`.../crypto/kdf`, `.../crypto/envelope`, etc.). No hay barrel.
- `@wolfden-vault/core/protocol/*`: contrato de `/api/v1` (cuerpos y respuestas), credencial de máquina, constantes y comparación de versiones.
- `@wolfden-vault/core/seal`: el único lugar donde se sella una copia para otro usuario (`sealItemKey`).

## Errores

La cripto lanza `CoreError` (`@wolfden-vault/core/crypto/errors`) con `code` (`VAULT_DECRYPT_ERROR`, `INVALID_REQUEST_BODY` o `KDF_TOO_WEAK`) y `status`. Nunca lleva datos de entrada. `isCoreError` también reconoce un objeto con `name` y `code`.

## Mensajes de los schemas

Los mensajes de los esquemas Zod son ids estables (`vaultCrypto.errors.*`, `machines.*`), no texto para el usuario: quien consume el paquete los traduce.

## Peer dependencies

`zod` ^4.4.3 (obligatoria) y `hash-wasm` ^4.12.0 (opcional: sólo la usan `crypto/argon2` y `crypto/kdf`).

## Versionado

La versión es la misma que la del CLI. Sube a mayor sólo si algo guardado deja de abrirse o un CLI vinculado deja de andar sin volver a vincular (formato del sobre, del AAD o de la credencial).

Más información y convenciones del repo: [README](../../README.md) y [AGENTS.md](../../AGENTS.md). Licencia Apache-2.0.
