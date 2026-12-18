# Despliegue de varias cajas (PePOS multi-caja)

Guía para poner en marcha la caja 1 (y la 2…) con la caja 0 ya sembrada en la nube. Todo se hace primero en **staging**.

## Cuentas y series

| PC | Terminal | Serie | Caja | Cuenta de nube |
|---|---|---|---|---|
| Caja 0 (principal, la actual) | 0 | A | 1 | `caja0@pepos.local` |
| Caja 1 | 1 | B | 2 | `caja1@pepos.local` |
| Caja 2 | 2 | C | 3 | `caja2@pepos.local` |

Cada cuenta lleva `app_metadata.terminal_id` igual al de su PC (lo fija el administrador con la `service_role`, solo en su PC). Una cuenta en la PC equivocada **no sincroniza** (bloqueo por identidad cruzada).

## Checklist

1. **Caja 0 al día:** abre PePOS, espera «Al día» en la barra y cierra con respaldo normal.
2. **Prepara la copia** (con PePOS cerrado; el origen se abre solo lectura):
   `npm run sync:preparar-caja -- --origen "%APPDATA%\PePOS\pos.db" --destino-dir D:\caja1 --terminal 1 --serie B`
   Si la base está en esquema 5, la copia sigue en 5 y se migra sola a 6 al abrirla.
3. **Lleva a la caja 1** solo la carpeta generada (`pos.db` + `terminal.json`) a `%APPDATA%\PePOS\` de esa PC. Crea antes la carpeta `PePOS` a mano (`Win + R` → `%APPDATA%`) y **no abras PePOS hasta haber copiado ambos archivos**: si se abre antes, crea una base vacía como terminal 0 / serie A. Para corregirlo: cierra PePOS, borra `pos.db`, `pos.db-wal`, `pos.db-shm` y `terminal.json`, y pega los buenos.
4. Abre PePOS en la caja 1, entra a **Configuración → Sincronización**, captura URL, llave **publicable**, `caja1@pepos.local` y su contraseña, y pulsa **Sincronizar ahora**.
   Resumen esperado: `Subidos: 0 · Recibidos: N · Conflictos: 0`.
5. **Abre turno** en cada caja (cada una tiene el suyo; los cortes no se mezclan).
6. **Verifica series:** vende un ticket en cada caja y en Ventas del Día busca `A-1…` y `B-1…`; deben verse en ambas PCs tras un ciclo. Los folios nunca se repiten entre series.

## Qué NO copiar

- `sync.json`, `sync-sesion.bin` (tokens), `terminal.json` de otra PC, carpeta `respaldos/`, archivos `-wal`/`-shm`.
- Las claves `impresora_*` y `cajon_*` son de cada PC: tras copiar la base revisa **Impresora y cajón**.
- Nunca copies una base **entre** PCs ya sincronizadas (dos PCs con el mismo `terminal_id` mezclan ids). Siempre usa `sync:preparar-caja`.
- URLs, llaves, contraseñas y `.env.*` no van al repositorio.

## Si una PC se descompone

- **Solo dejó de encender / disco muerto:** en la PC nueva instala PePOS, prepara la copia desde la caja 0 o desde otra caja sana con **el mismo terminal y serie** que la rota, y lo propio de la rota que sí había subido se recupera solo al sincronizar (el aviso indica el siguiente folio).
  Lo que no había subido (ventas sin conexión) se perdió con el disco: por eso conviene cerrar con respaldo y conservar internet.
- **Restauraste un respaldo viejo en la misma PC:** no hagas nada especial; el primer ciclo adelanta los contadores y recupera lo propio. Lee el aviso en Sincronización.
- **No reutilices** el `terminal_id` de una PC que sigue viva.
