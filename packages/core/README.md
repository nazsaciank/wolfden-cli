# @wolfden-vault/core

Cripto zero-knowledge y contrato de la API de máquinas de Wolfden Vault. Corre igual en el navegador, en un Worker, en Bun y en Node: no usa `node:*` ni variables de entorno.

## Subpaths

- `@wolfden-vault/core/crypto/*`: derivación de llaves, sobres AES-GCM, pares P-256, apertura de copias selladas y esquemas Zod. Un archivo por módulo (`.../crypto/kdf`, `.../crypto/envelope`, etc.). No hay barrel.
- `@wolfden-vault/core/protocol/*`: contrato de `/api/v1` (cuerpos y respuestas), credencial de máquina, constantes y comparación de versiones.
- `@wolfden-vault/core/seal`: el único lugar donde se sella una copia para otro usuario (`sealItemKey` y `sealRunItemKey`).

- `@wolfden-vault/core/crypto/recipe`, `@wolfden-vault/core/protocol/runs` y `@wolfden-vault/core/protocol/webhook`: recetas de generación, contrato de las corridas de escritura y firma de los avisos de rotación.

## Errores

La cripto lanza `CoreError` (`@wolfden-vault/core/crypto/errors`) con `code` (`VAULT_DECRYPT_ERROR`, `INVALID_REQUEST_BODY` o `KDF_TOO_WEAK`) y `status`. Nunca lleva datos de entrada. `isCoreError` también reconoce un objeto con `name` y `code`.

## Mensajes de los schemas

Los mensajes de los esquemas Zod son ids estables (`vaultCrypto.errors.*`, `machines.*`), no texto para el usuario: quien consume el paquete los traduce.

## Aprobación de corridas

`@wolfden-vault/core/protocol/run-approval` define lo que el dueño aprueba en una corrida de escritura: uid y llave de la corrida, item, tipo, ensayo, versión base (`RunMaterial.baseVersion`), revisión a restaurar, la configuración de rotación y la receta, normalizadas con `RotationConfigSchema` y `RecipeSchema`. `encodeRunApproval` produce una codificación canónica (JSON con claves ordenadas, sólo enteros seguros, campos desconocidos rechazados) con la etiqueta versionada `wolfden-vault/v1/run-approval`, y `runApprovalDigest` devuelve su sha256 en base64url (43 caracteres). Cambiar la codificación exige subir la versión de la etiqueta.

`sealRunItemKey` (en `seal`) y `openRunItemKey` (en `crypto/item-secret`) sellan y abren la copia de la llave del item para una corrida con ese digest dentro del AAD: una copia sellada con otro digest no abre.

## Recetas de generación

`@wolfden-vault/core/crypto/recipe` genera valores aleatorios a partir de una receta (`password`, `hex`, `base64url`, `uuid`, `pin` o `phrase`) con `generateFromRecipe`, sin sesgo (muestreo por rechazo sobre `crypto.getRandomValues`). `RecipeSchema` valida una receta con rangos acotados. `recipeBits` calcula la entropía y `isWeakRecipe` avisa por debajo de `MIN_RECIPE_BITS` (64 bits) sin impedir generar. `LEGACY_RECIPE` conserva el generador anterior (20 caracteres, cuatro clases) y `DATABASE_PASSWORD_RECIPE` es alfanumérica de 32 caracteres. La lista de palabras de `phrase` se carga bajo demanda, sólo cuando se genera una frase.

## Verificar el webhook

Una rotación puede avisar con un POST firmado. Para aceptarlo, el receptor tiene que usar el **cuerpo crudo** (los bytes tal como llegaron, antes de parsear el JSON) y verificar la firma con `verifyWebhookSignature`:

- Cabeceras: `X-Wolfden-Timestamp` (segundos Unix), `X-Wolfden-Signature` (`v1=<hex>`, HMAC-SHA256 sobre `"<timestamp>.<cuerpo crudo>"`) y `X-Wolfden-Event-Id`.
- Tolerancia: 300 s en ambos sentidos, así un aviso capturado no se repite más tarde.
- La comparación es de tiempo constante. La función nunca tira: una cabecera ausente o malformada da `false`.
- El cuerpo es `{ event: "item.rotated", id, item: { uid }, revision, occurredAt }`: no lleva el valor ni el título.

```ts
import { WEBHOOK_HEADERS, verifyWebhookSignature } from "@wolfden-vault/core/protocol/webhook";

export async function handle(request: Request): Promise<Response> {
	const rawBody = await request.text();
	const valid = await verifyWebhookSignature({
		secret: process.env.WOLFDEN_WEBHOOK_SECRET ?? "",
		timestamp: request.headers.get(WEBHOOK_HEADERS.timestamp),
		signature: request.headers.get(WEBHOOK_HEADERS.signature),
		rawBody,
	});
	if (!valid) return new Response("firma inválida", { status: 401 });
	const event = JSON.parse(rawBody) as { event: string; id: string };
	// Procesá el evento una sola vez: deduplicá por event.id (o por X-Wolfden-Event-Id), porque un reintento repite el mismo aviso.
	return new Response("ok");
}
```

## Atribución

La lista de palabras de las frases es la "EFF large wordlist" de la Electronic Frontier Foundation (https://www.eff.org/dice), publicada bajo Creative Commons Attribution 4.0 International (CC BY 4.0, https://creativecommons.org/licenses/by/4.0/).

## Peer dependencies

`zod` ^4.4.3 (obligatoria) y `hash-wasm` ^4.12.0 (opcional: sólo la usan `crypto/argon2` y `crypto/kdf`).

## Versionado

La versión es la misma que la del CLI. Sube a mayor sólo si algo guardado deja de abrirse o un CLI vinculado deja de andar sin volver a vincular (formato del sobre, del AAD o de la credencial).

Más información y convenciones del repo: [README](../../README.md) y [AGENTS.md](../../AGENTS.md). Licencia Apache-2.0.
