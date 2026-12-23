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

## Recetas de generación

`@wolfden-vault/core/crypto/recipe` genera valores aleatorios a partir de una receta (`password`, `hex`, `base64url`, `uuid`, `pin` o `phrase`) con `generateFromRecipe`, sin sesgo (muestreo por rechazo sobre `crypto.getRandomValues`). `RecipeSchema` valida una receta con rangos acotados. `recipeBits` calcula la entropía y `isWeakRecipe` avisa por debajo de `MIN_RECIPE_BITS` (64 bits) sin impedir generar. `LEGACY_RECIPE` conserva el generador anterior (20 caracteres, cuatro clases) y `DATABASE_PASSWORD_RECIPE` es alfanumérica de 32 caracteres. La lista de palabras de `phrase` se carga bajo demanda, sólo cuando se genera una frase.

## Atribución

La lista de palabras de las frases es la "EFF large wordlist" de la Electronic Frontier Foundation (https://www.eff.org/dice), publicada bajo Creative Commons Attribution 4.0 International (CC BY 4.0, https://creativecommons.org/licenses/by/4.0/).

## Peer dependencies

`zod` ^4.4.3 (obligatoria) y `hash-wasm` ^4.12.0 (opcional: sólo la usan `crypto/argon2` y `crypto/kdf`).

## Versionado

La versión es la misma que la del CLI. Sube a mayor sólo si algo guardado deja de abrirse o un CLI vinculado deja de andar sin volver a vincular (formato del sobre, del AAD o de la credencial).

Más información y convenciones del repo: [README](../../README.md) y [AGENTS.md](../../AGENTS.md). Licencia Apache-2.0.
