# Flujo de costura — "Comparte con Anto & Leo" (aprobado)

Flujo aprobado por la dueña el 2026-12-01 para la iteración 3. Es la **fuente de verdad** para crear
`flows/costura.json` (flujo como datos, validado con zod). Los textos van **exactos**; no reescribirlos.

Los datos de transferencia **no** están en el repositorio: el texto usa `{{banco}}`, que se resuelve
desde la configuración local de la conexión (fuera de git, p. ej. `data/` o `.env`).

## Variables

| Variable | Valor |
|---|---|
| `{{banco}}` | Banco, titular y RUT de la cuenta (3 líneas). Solo en configuración local |

Los montos van escritos en el texto de `invitacion_aporte` ($15.000, $10.000, $7.000, $5.000, $3.000).

## Disparador

- El mensaje **contiene** "quiero coser", normalizado (minúsculas, sin tildes, espacios colapsados).
  Ej.: "Hola! Quiero coser 😊" dispara.
- Si la clienta vuelve a escribirlo, se cancela la ejecución anterior con sus jobs y el flujo se reinicia.

## Secuencia

Pausa = espera **antes** de enviar ese paso. Pausas humanizadas: base ±30 % aleatorio, con presencia
"escribiendo…" (o "grabando audio…" antes del audio) durante la pausa.

| # | Etapa | Tipo | Contenido | Pausa |
|---|---|---|---|---|
| 1 | Inicio | texto | `bienvenida` | 0 |
| 2 | Inicio | audio (nota de voz) | `audio-apertura.ogg` | 1 s |
| 3 | Inicio | imagen | `entrega.jpg` (sin texto) | 3 s |
| 4 | Inicio | texto | `lo_que_recibes` | 1 s |
| 5 | Inicio | texto | `aporte_voluntario` | 1 s |
| 6 | Inicio | texto | `te_lo_mando` | 1 s |
| 7 | Inicio | espera respuesta | Hasta **10 min**: si la clienta responde (o ya escribió algo durante los pasos 1–6), sigue de inmediato; si **no contesta**, a los 10 min **sigue igual** (no se espera un «sí»). Si responde que **no** («no», «no gracias», «ahora no», «no me interesa»…; si empieza con «no» y no es claro, decide la IA), el flujo se **corta** ahí: no se le envía nada más (etiqueta `dijo que no`). Cambio del 2026-12-16; antes esperaba hasta 7 días, recordaba a las 24 h y cerraba sin respuesta | — |
| 8 | Entrega | texto | `ahora_enviamos` | 2 s |
| 9 | Entrega | documento | `18-proyectos-costura-hogar.pdf` | 0 |
| 10 | Entrega | texto | `aviso_regalos` | 2 s |
| 11 | Entrega | documento | `12-accesorios-y-regalos-rapidos.pdf` | 0 |
| 12 | Entrega | documento | `bolsos-carteras-y-mochilas.pdf` | 0 |
| 13 | Aporte | texto | `invitacion_aporte` | 5 s |
| 14 | Aporte | texto | `datos_transferencia` | 2 s |
| 15 | Urgencia | texto | `urgencia` | 2 s |
| 16 | Seguimiento | texto | `seguimiento_30`, **30 min** después del paso 15 | 30 min |

Tras el paso 15 el flujo queda **esperando pago**. El seguimiento (16) se cancela si llega un
comprobante válido, una intención ("ya pagué", "pago más tarde", "no me interesa") o el chat se pausa.

### Si paga (comprobante validado) — en cualquier momento, sin límite de fecha

| # | Tipo | Contenido | Pausa |
|---|---|---|---|
| P1 | texto | `gracias` | 0 |
| P2 | texto | `ahora_enviamos_pago` | 2 s |
| P3 | documento | `hecho-en-casa-para-los-tuyos.pdf` | 0 |
| P4 | documento | `tu-rincon-de-costura.pdf` | 0 |
| P5 | documento | `navidad-hecha-en-casa.pdf` | 0 |

Cancela todos los seguimientos y recordatorios pendientes. Etiqueta: `pagado`.

## Intenciones (detectadas por la IA en la iteración 4; en la iteración 3, clasificador falso/inyectable)

| Intención | Acción | Texto |
|---|---|---|
| `ya_pague` sin imagen | Cancela seguimientos, etiqueta `dice que pagó` | `pedir_comprobante` |
| `pago_mas_tarde` | Cancela seguimientos y responde la IA con el prompt del flujo (desde el 2026-12-22). Solo si la clienta pide que se lo recuerden, o si la IA no responde en ese momento: pregunta cuándo; la siguiente respuesta se interpreta como fecha/hora (America/Santiago), se agenda un recordatorio y se confirma | `preguntar_cuando`, luego `confirmar_recordatorio` y `recordatorio` a esa hora |
| `no_me_interesa` | Cancela todo, etiqueta `perdida`, fin del flujo | `cierre_no_interesa` |
| comprobante (imagen) | Lectura por IA (iteración 4). Válido → "Si paga". Dudoso → etiqueta `revisar` + aviso al chat "Yo" | — |
| otro mensaje | Lo responde la IA con `prompts/costura.md` (agrupa mensajes seguidos). Durante la secuencia inicial (pasos 1–15) la respuesta se difiere hasta terminar el paso 15 | — |

Validación del comprobante: transferencia a la cuenta de `{{banco}}` (titular, RUT y tipo de cuenta)
con monto mayor que 0.

## Horario de silencio y atrasos

- Silencio **22:00–09:00** (America/Santiago): el seguimiento y los recordatorios que caigan ahí se corren
  a las 09:00. Excepción: un recordatorio con hora pedida explícitamente por la clienta.
- La secuencia inicial (pasos 1–15) y "Si paga" se envían siempre (la clienta acaba de escribir). El recordatorio de la espera (paso 7) sí respeta el silencio.
- Jobs vencidos durante una caída: se ejecutan si el atraso < `late_grace_min` (60); si no, se cancelan y registran.
- Jobs que vencen durante una pausa del chat se descartan.

## Archivos (en `data/media/<connection_id>/`, fuera de git; p. ej. `data/media/prueba/`)

| Archivo en disco | Nombre visible al enviar | Uso |
|---|---|---|
| `audio-apertura.ogg` (OGG Opus mono, 11 s) | — (nota de voz) | Paso 2 |
| `entrega.jpg` | — | Paso 3 |
| `18-proyectos-costura-hogar.pdf` | 18 Proyectos de Costura para tu Hogar.pdf | Paso 9 |
| `12-accesorios-y-regalos-rapidos.pdf` | 12 Accesorios y Regalos Rápidos.pdf | Paso 11 |
| `bolsos-carteras-y-mochilas.pdf` | Bolsos, Carteras y Mochilas.pdf | Paso 12 |
| `hecho-en-casa-para-los-tuyos.pdf` | Hecho en Casa para los Tuyos.pdf | P3 |
| `tu-rincon-de-costura.pdf` | Tu Rincón de Costura.pdf | P4 |
| `navidad-hecha-en-casa.pdf` | Navidad Hecha en Casa.pdf | P5 |

El motor debe fallar al **validar el flujo** (al arrancar) si falta un archivo, no al enviarlo.

## Textos aprobados (exactos)

### `bienvenida`

```text
¡Hola! 👋 Somos Anto y Leo 😍
Qué bueno que te animaste a coser 🧵, llegaste al lugar correcto.
Te dejo un audio cortito contándote de qué se trata 🎙️ (dale play, vale la pena) 😉
```

### `lo_que_recibes`

```text
📦 Esto es lo que vas a recibir 🧵✨

📘 18 Proyectos de Costura para tu Hogar, de principiante a intermedio

📐 Moldes para imprimir a tamaño real

✂️ Paso a paso ilustrado, con nivel y tiempo de cada proyecto

❤️ Todo diseñado para que puedas coser cosas lindas para tu hogar, paso a paso y sin complicarte, aunque nunca hayas hecho costura.
```

### `aporte_voluntario`

```text
Esto funciona con un aporte voluntario 🤍

Primero recibes el material, te das el tiempo de revisarlo, y después decides si lo apoyas con lo que sientas que te aportó ✨
```

### `te_lo_mando`

```text
¿Te lo mando? 👇
```

### `ahora_enviamos`

```text
Ahora te enviamos todo 💖
```

### `aviso_regalos`

```text
✨ Y como agradecimiento por confiar en nosotros, te tenemos una sorpresa: te regalamos 2 guías más para que empieces con confianza y tengas proyectos para entretenerte 🧵🎁
```

### `invitacion_aporte`

```text
✨ Ya recibiste todo el material, ahora te toca a ti decidir cómo apoyar este proyecto 🤍

💖 Cada aporte nos permite seguir creando guías y moldes de costura para más personas.

Puedes elegir el monto con el que te sientas más cómoda/o:

💝 $15.000
💝 $10.000
💝 $7.000
💝 $5.000
💝 $3.000

De corazón, gracias por apoyar este proyecto 🤍
```

### `datos_transferencia`

```text
💝 El aporte del proyecto es por transferencia:

{{banco}}

📩 Cuando realices el aporte envíame tu comprobante para confirmar 😁
```

### `urgencia`

```text
🎁 ¡Y eso no es todo! Hay una sorpresa para quienes actúan rápido.
Si realizas un aporte hoy y nos envias el comprobante, te llevas GRATIS estos 3 libros exclusivos:

🧸 *Hecho en Casa para los Tuyos*: Proyectos con molde a tamaño real para coser para toda la familia: peluches, cojines y mucho más.

✂️ *Tu Rincón de Costura*: Comienza a decorar tu espacio y hacerlo propio con 8 proyectos para hacerte sentir más comodo a la hora de coser. 

🎄 *Navidad Hecha en Casa*: Varios proyectos para coser antes del 24: moños y adornos para el árbol y demás

💖 Tu aporte nos ayuda a crear más libros para ayudar a otras personas, te lo agradeceríamos de corazón 💝
```

### `gracias`

```text
¡Gracias de corazón por tu aporte! 🤍
```

### `ahora_enviamos_pago`

```text
Ahora te enviamos todo💖
```

### `seguimiento_30`

```text
¿Cómo vas con los proyectos? 😊 Si todavía no alcanzaste a hacer el aporte, tranquila.
Solo avisame si vas a aportar para guardarte y luego confirmarte 💞
```

## Textos nuevos (borradores aprobados, editables después)

### `recordar_te_lo_mando` (ya no se usa desde el 2026-12-16)

```text
¡Hola! 🤍 Te escribo por las guías de costura 🧵 ¿Te las mando? Solo respóndeme y te envío todo 😊
```

### `pedir_comprobante`

```text
¡Gracias! 🤍 ¿Me envías el comprobante para confirmarlo?
```

### `preguntar_cuando`

```text
¡Claro, tranquila! 🤍 ¿Cuándo te acomoda que te lo recuerde?
```

### `confirmar_recordatorio`

```text
¡Perfecto! 🤍 Te escribo {{cuando}} para recordártelo 😊
```

`{{cuando}}` lo pone el bot según la fecha entendida: "hoy a las 18:30", "mañana en la tarde", "el viernes 18 en la tarde".

### `recordatorio`

```text
¡Hola! 🤍 Te escribo como me pediste para recordarte el aporte. Cuando lo hagas, envíame el comprobante 😊
```

### `cierre_no_interesa`

```text
¡Gracias por contarnos! 🤍 El material es tuyo igual, disfrútalo. Si algún día te animas, aquí estamos 🧵
```
