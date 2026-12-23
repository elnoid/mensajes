# Instalar mensajes en un VPS de Vultr

Instrucciones para quien haga la instalación en el servidor (una persona o un agente que maneje la consola web de Vultr). Hay pasos que solo puede hacer la dueña: están marcados con **[dueña]**. Al llegar a uno, detente y pídeselo.

## Servidor

- Vultr, Cloud Compute → Regular Performance, región Santiago.
- 1 GB de RAM para probar con un número; se sube a 2 GB desde el panel de Vultr (Settings → Change Plan) sin reinstalar.
- Ubuntu 26.04 LTS x64, sin Startup Script ni Firewall Group (el instalador configura `ufw`).
- Hostname y label: `mensajes`. La llave SSH pública de la dueña se agregó al crear el servidor.

## Reglas para quien instala

- No escribas, copies ni muestres la clave de Anthropic: cuando el instalador la pida, la escribe la dueña.
- No muestres ni copies la contraseña de root de Vultr fuera de la consola.
- No borres nada de `~/mensajes/data/` ni el archivo `~/mensajes/.env`.
- En GitHub, la deploy key va **sin** «Allow write access».
- Si un comando falla, detente y entrega a la dueña el mensaje de error completo. No improvises arreglos.

## Pasos

### 1. Entrar como root

En Vultr: Products → el servidor `mensajes` → «View Console». El usuario es `root` y la contraseña está en «Overview» → Password (ícono del ojo).

Verificación: el prompt termina en `root@mensajes:~#`.

### 2. Crear el usuario `ubuntu`

El instalador no corre como root y espera el usuario `ubuntu` con `sudo` sin contraseña y la misma llave SSH de root:

```bash
adduser --disabled-password --gecos "" ubuntu && usermod -aG sudo ubuntu
```

```bash
echo 'ubuntu ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/ubuntu && chmod 440 /etc/sudoers.d/ubuntu
```

```bash
mkdir -p /home/ubuntu/.ssh && cp /root/.ssh/authorized_keys /home/ubuntu/.ssh/ && chown -R ubuntu:ubuntu /home/ubuntu/.ssh && chmod 700 /home/ubuntu/.ssh && chmod 600 /home/ubuntu/.ssh/authorized_keys
```

Verificación (debe decir `root`):

```bash
su - ubuntu -c 'sudo whoami'
```

Anota la IP pública del servidor (en «Overview» o con `curl -4 -s https://api.ipify.org`).

### 3. Subir los datos y el instalador **[dueña]**

Desde el computador de la dueña, en PowerShell, en la carpeta del proyecto. Primero hay que detener el bot local (Ctrl+C en la ventana de `npm.cmd run dev`) para que la base quede cerrada:

```bash
tar -czf datos.tgz --exclude=data/auth_state data
```

```bash
scp datos.tgz deploy/instalar.sh ubuntu@IP_DEL_SERVIDOR:~/
```

(El repositorio es privado: el servidor todavía no puede bajar nada de GitHub, por eso el instalador se sube desde el computador. Desde el paso 5 del instalador ya puede.)

La primera vez, `scp` pregunta si confía en el servidor: responder `yes`.

Verificación, en la consola del servidor:

```bash
ls -lh /home/ubuntu/datos.tgz /home/ubuntu/instalar.sh
```

### 4. Correr el instalador

En la consola, como `ubuntu`:

```bash
su - ubuntu
```

```bash
bash ~/instalar.sh
```

Tarda varios minutos (con 1 GB, la compilación usa el swap y es lenta). Avanza en 9 pasos y se detiene en dos:

- **Paso 5, deploy key [dueña o con su permiso]:** muestra una línea que empieza con `ssh-ed25519 … servidor-mensajes`. En GitHub: `elnoid/mensajes` → Settings → Deploy keys → Add deploy key. Título: `servidor Vultr`. Pegar la línea en «Key». **No** marcar «Allow write access». Guardar y volver a la consola a presionar Enter.
- **Después del paso 7, clave de Anthropic [dueña]:** pide la clave sin mostrarla. La escribe o pega la dueña y presiona Enter (vacía = sin IA; después se puede agregar en `~/mensajes/.env`).

Verificación: termina con `Listo. Panel: https://<ip-con-guiones>.sslip.io`.

### 5. Comprobar que quedó corriendo

```bash
systemctl is-active mensajes caddy
```

Debe decir `active` dos veces. Memoria usada por el bot (con 1 GB, si pasa de ~700 MB conviene subir a 2 GB):

```bash
systemctl status mensajes --no-pager | grep Memory
```

### 6. Conectar el número **[dueña]**

1. Abrir `https://<ip-con-guiones>.sslip.io` y entrar con el usuario y la clave de siempre.
2. En «Flujos», revisar que el interruptor de Costura esté **rojo** antes de conectar.
3. Entrar al número y escanear el QR desde WhatsApp → Dispositivos vinculados.
4. En esa lista, cerrar la sesión vieja del computador. No volver a correr el bot local con ese número: dos bots en el mismo número se pisan.

## Actualizar más adelante

Desde Claude, con el MCP de administradores: «actualiza Aló» (`docs/mcp.md`). O en el servidor:

```bash
bash ~/mensajes/deploy/instalar.sh
```

Baja los cambios, compila y reinicia; no toca los datos ni el `.env`.

## Si algo falla

- El bot no levanta: `sudo journalctl -u mensajes -n 50 --no-pager` y entregar la salida.
- El HTTPS no responde: esperar un par de minutos; si sigue, `sudo journalctl -u caddy -n 50 --no-pager`.
- «No encontré ~/datos.tgz»: repetir el paso 3 y volver a correr el instalador (retoma donde quedó).
