/** Mensajes del CLI en español (no usa next-intl). Cada error accionable lleva causa y solución en dos líneas. */
export const EXIT = { ok: 0, error: 1, usage: 2, credential: 3, reference: 4, outdated: 5, pending: 6, signalsPending: 7 } as const;

export const MESSAGES = {
	credentialExpired: "La credencial de esta máquina venció.\nRenovala desde Seguridad > Máquinas y volvé a correr `wolfden login`.",
	credentialRevoked: "La credencial de esta máquina fue revocada.\nCreá una nueva desde Seguridad > Máquinas con `wolfden login`.",
	credentialInvalid: "La credencial no es válida.\nCorré `wolfden login` otra vez o revisá WOLFDEN_CREDENTIAL.",
	referenceNotFound: (reference: string) =>
		`La referencia ${reference} no existe entre los secrets que esta máquina ve.\nRevisá el grupo y el título, o dale acceso a la máquina.`,
	referenceAmbiguous: (reference: string, uids: string[]) => `La referencia ${reference} coincide con más de un secret.\nUsá uno de estos uids: ${uids.join(", ")}`,
	referenceNotDeliverable: (reference: string, reason: string | null) => {
		const cause =
			reason === "confirmOnReveal"
				? "pide confirmación al revelarse"
				: reason === "keyPending"
					? "todavía no tiene copia de llave para esta máquina"
					: reason === "legacy"
						? "no fue migrado al cifrado de extremo a extremo"
						: "no se puede entregar";
		return `El secret de ${reference} ${cause}.\nResolvelo desde el vault y reintentá.`;
	},
	keychainUnavailable: "No hay llavero disponible.\nExportá WOLFDEN_CREDENTIAL con la credencial que te mostró `wolfden login`.",
	cliOutdated: (min: string) => `Este wolfden es demasiado viejo.\nActualizá wolfden: versión mínima ${min}`,
	ttyWithoutReveal: "La salida es una terminal: no se imprimen secrets sin --reveal.\nRedirigí la salida, por ejemplo `wolfden env > .env.local`, o usá --reveal.",
	ttyUnsafeValue: "El valor tiene caracteres de control y no se imprime en una terminal.\nRedirigí la salida a un archivo o pipe.",
	notRepresentable: "no se puede escribir en un .env sin alterarlo; usá `wolfden run`",
	nulInValue: "el valor tiene un carácter NUL y no se puede pasar por el entorno sin truncarlo",
	credentialInChildEnv: (key: string) => `${key} es la credencial del CLI y no se puede inyectar al comando.\nQuitala del archivo de referencias.`,
	stderrToFile: "stderr va a un archivo: el runner no va a tapar los secrets en el log",
	ownError: (reason: string) => `wolfden: ${reason}`,
	referencesFailed: (count: number) => (count === 1 ? "no se pudo resolver 1 referencia" : `no se pudieron resolver ${count} referencias`),
	noMaskWarning: "Aviso: --no-mask desactiva el enmascarado; los secrets pueden quedar en la salida del comando.",
	runAlreadyOpen: "Otra máquina tiene una corrida abierta sobre ese secret.\nEsperá a que termine o revisala con `wolfden runs`.",
	runExpired: "El pedido venció.\nVolvé a correr el comando para pedir una aprobación nueva.",
	runDeclined: "El dueño rechazó el pedido.\nNo se escribió nada. Pedile que lo revise y reintentá.",
	runStateConflict: "El pedido no está en un estado que permita esto.\nRevisalo con `wolfden runs` y retomalo con el mismo comando.",
	itemRotationInProgress: "Ese secret ya tiene una rotación en curso.\nRevisala con `wolfden runs` antes de empezar otra.",
	rotationConfigInvalid: "La configuración de rotación de ese secret no es válida.\nRevisala en el vault y reintentá.",
	versionNotFound: "Esa versión del secret no existe.\nRevisá las versiones disponibles en el vault.",
	approverMismatch:
		"La aprobación no coincide con la clave del dueño fijada en esta máquina o con lo que se iba a ejecutar.\nNo se escribió nada. Revisá el pedido en la web o volvé a vincular la máquina si el dueño cambió su clave.",
	waitingApproval: (url: string) => `Esperando la aprobación del dueño.\nAbrí ${url} para aprobar el pedido.`,
	waitingApprovalRemote: (fingerprint: string) => `Esperando la aprobación del dueño.\nComparé esta huella con la de la pantalla de aprobación: ${fingerprint}`,
	setValueMismatch: "Los dos valores no coinciden. No se guardó nada.",
	setValueEmpty: "El valor está vacío.\nPasalo por stdin, por ejemplo `cat archivo | wolfden set <item>`.",
	setValueTooLong: (max: number) => `El valor supera el máximo de ${max} caracteres.\nNo se guardó nada.`,
	setValueAsArgument: "El valor va por stdin, nunca como argumento: `cat archivo | wolfden set <item>`.",
	setValueAborted: "Se canceló la carga del valor. No se guardó nada.",
	itemNotVisible: "Esta máquina no ve ese item. Copiá el comando desde la web: trae el uid.",
	itemReferenceInvalid: "El item no es un uid ni una referencia válida.\nUsá el uid que copia la web o `wolfden://Grupo/Título`.",
	itemReferenceAmbiguous: (candidates: string[]) => `La referencia coincide con más de un item.\nUsá uno de estos uids: ${candidates.join(", ")}`,
	itemListTruncated: "La lista de items que ve esta máquina está incompleta y no alcanza para resolver la referencia sin riesgo.\nUsá el uid que copia la web.",
	itemKeyDisposed: "La llave del item ya se descartó.\nNo se puede cifrar otro valor con ella.",
	pendingVersionInvalid: "La versión nueva no es la siguiente a la vigente.\nNo se guardó nada.",
	materialInconsistent: "El material de la corrida no coincide con lo que el servidor informó.\nNo se escribió nada. Revisá la corrida en la web.",
	runConflictWeb: "El servidor ya no acepta cambios en esta corrida: el dueño pudo haberla revocado.\nRevisá su estado en la web. No se reintenta.",
	runApprovalLinkInvalid: "No se pudo armar el link de aprobación con los datos de la corrida.\nNo se escribió nada.",
	runResumed: (date: string) => `Hay una rotación a medias del ${date}, la retomo.`,
	runNoPending: "La corrida no tiene un valor guardado para aplicar.\nRevisala en la web y volvé a pedirla.",
	runProviderMissing: "La configuración de rotación no trae proveedor.\nRevisala en el vault y reintentá.",
	summaryRotated: (version: number | null, bits: number | null) => `Rotada${version === null ? "" : `: versión ${version}`}${bits === null ? "" : ` (${bits} bits)`}`,
	summarySet: (version: number | null) => `Guardada${version === null ? "" : `: versión ${version}`}`,
	summaryRestored: (version: number | null) => `Restaurada${version === null ? "" : `: versión ${version}`}`,
	summarySignalsPending: (version: number | null) => `Rotada, con señales pendientes${version === null ? "" : `: versión ${version}`}`,
	summaryChecked: "Ensayo: el proveedor ve el proyecto y el usuario. No se cambió nada.",
	summaryCheckFailed: "Ensayo fallido: el proveedor no aceptó la credencial o no ve el recurso. No se cambió nada.",
	summaryPendingApply: "Pendiente de aplicar: el proveedor no confirmó el cambio.\nVolvé a correr el mismo comando para retomar.",
	summaryRejected: "El proveedor rechazó el cambio. No se promovió nada.",
	summaryWeak: (min: number) => `Aviso: la receta tiene menos de ${min} bits de entropía.`,
	summaryResumedFrom: (date: string) => `Retomada desde el pedido del ${date}.`,
	stepApproval: "aprobación",
	stepPending: "valor guardado",
	stepApply: "aplicar en el proveedor",
	stepCheck: "chequeo",
	stepPromote: "promover",
	stepSignal: (index: number) => `señal ${index + 1}`,
	stepStatus: { pending: "pendiente", ok: "ok", failed: "falló", skipped: "salteado", discarded: "descartado" },
	recipeInvalid: "La receta que mandó el servidor no es válida.\nNo se generó ni se guardó nada.",
	recipeWeak:
		"La receta es débil y esta corrida cambia la password de un proveedor.\nNo se generó ni se guardó nada. Usá una receta más fuerte en el vault, o repetí `wolfden rotate <item> --allow-weak` si aceptás rotar con esa receta.",
	itemUidAsOption: "Un uid que empieza con «-» se pasa después de --, por ejemplo `wolfden rotate -- <uid>`.",
	runTarget: (provider: string, signals: number) => `Destino: ${provider}, ${signals === 1 ? "1 señal" : `${signals} señales`}.`,
} as const;
