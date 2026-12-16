"""
ETL completo Eleventa (Abarrotes PDV 2.x, Firebird 2.5) -> PePOS (SQLite).

Migra catalogos, productos normalizados (etl/normalizar_catalogo.py), clientes y fiado,
cortes de caja, movimientos de efectivo, ventas historicas con pagos y devoluciones y el
kardex completo, y al final imprime una auditoria de conciliacion.

Es determinista e idempotente: cada corrida construye la base desde cero en un archivo
temporal y solo al terminar sin errores la mueve a --salida (si ya existia, se conserva
como respaldo *.anterior-<fecha>.bak).

Requisitos: Python 3.10+, `pip install fdb`, y el servidor Firebird 2.5 activo
(C:\\temp\\fb\\bin\\fbserver.exe -a) con el respaldo de Eleventa accesible.

Uso:
    python etl/migrar_eleventa.py
    python etl/migrar_eleventa.py --fdb C:\\temp\\fb\\bin\\respaldo.fdb --salida data\\pos_eleventa.db
    python etl/migrar_eleventa.py --password-inicial "MiClaveSegura"

Decisiones de mapeo (ver etl/README.md):
  * OPERACIONES.DINERO_EN_CAJA es el fondo con el que Eleventa abre el dia (lo suma al "dinero en
    caja" del corte), por eso va a turnos_caja.fondo_inicial_centavos. Eleventa no guarda el efectivo
    contado al cerrar: efectivo_contado_centavos queda NULL (el esquema lo permite en turnos migrados).
  * PRODUCTOS.DINVENTARIO = -1 es el marcador de Eleventa para "no usa inventario".
  * HISTORIAL_INVENTARIO: 'e' entrada (+), 's' salida/venta (-), 'd' devolucion (+), 'a' ajuste a una
    existencia absoluta (HABIA -> CANTIDAD). Si el HABIA de Eleventa no coincide con el saldo acumulado
    se inserta un ajuste explicito para que el kardex de PePOS sea una cadena exacta.
  * Lineas con codigo COMUN-x-y son el articulo comun de Eleventa -> producto interno __ARTICULO_COMUN__.
  * Codigos vendidos que ya no existen en PRODUCTOS se migran como productos inactivos (historicos).
"""
from __future__ import annotations

import argparse
import collections
import datetime as dt
import hashlib
import json
import math
import os
import re
import secrets
import shutil
import sqlite3
import sys
import time

AQUI = os.path.dirname(os.path.abspath(__file__))
RAIZ = os.path.dirname(AQUI)
sys.path.insert(0, AQUI)

import normalizar_catalogo as nc  # noqa: E402

CODIGO_ARTICULO_COMUN = "__ARTICULO_COMUN__"
TOLERANCIA_KARDEX = 0.0015  # Eleventa guarda HABIA/CANTIDAD en FLOAT de precision simple
METODOS_PAGO = {"e": "efectivo", "t": "tarjeta", "c": "credito", "v": "vales"}
TIPOS_MOVIMIENTO = {"e": "entrada", "s": "salida", "p": "pago_proveedor"}
ADMIN_ID = 1  # usuario 'admin' sembrado por seed.sql

# ---------------------------------------------------------------------------
# Utilidades
# ---------------------------------------------------------------------------


def centavos(valor) -> int:
    """Pesos -> centavos redondeando la mitad hacia afuera (igual que ROUND de SQLite, no "bancario")."""
    x = float(valor or 0) * 100
    return int(math.floor(abs(x) + 0.5)) * (1 if x >= 0 else -1)


def cantidad3(valor) -> float:
    """Existencias del kardex de Eleventa (FLOAT de precision simple): 3 decimales; si eso da 0, 6 decimales."""
    v = float(valor or 0)
    r = round(v, 3)
    return r if r != 0 else round(v, 6)


def cantidad6(valor) -> float:
    """Cantidad vendida: 6 decimales, como redondear6() de la app. Con 3 se perderian las ventas a granel
    capturadas por importe ($15 de tomate a $18/kg = 0.833333 kg)."""
    return round(float(valor or 0), 6)


def fecha(valor) -> str | None:
    if valor is None:
        return None
    if isinstance(valor, dt.datetime):
        return valor.strftime("%Y-%m-%d %H:%M:%S")
    if isinstance(valor, dt.date):
        return valor.strftime("%Y-%m-%d 00:00:00")
    return str(valor)[:19]


def texto(valor) -> str | None:
    if valor is None:
        return None
    if isinstance(valor, (bytes, bytearray)):
        valor = bytes(valor).decode("cp1252", errors="replace")
    elif hasattr(valor, "read"):  # BlobReader de fdb
        datos = valor.read()
        valor = datos.decode("cp1252", errors="replace") if isinstance(datos, bytes) else datos
    t = str(valor).replace("\x00", "").strip()
    return t or None


def verdadero(valor) -> bool:
    return (texto(valor) or "").lower() in ("t", "1", "s", "y", "true")


def hash_password(password: str) -> str:
    """Mismo formato que electron/db/repositories/usuarios.ts: scrypt$N$r$p$salt_hex$hash_hex."""
    sal = secrets.token_bytes(16)
    h = hashlib.scrypt(password.encode("utf-8"), salt=sal, n=16384, r=8, p=1, dklen=64, maxmem=64 * 1024 * 1024)
    return f"scrypt$16384$8$1${sal.hex()}${h.hex()}"


def password_aleatoria() -> str:
    alfabeto = "abcdefghjkmnpqrstuvwxyz23456789"
    return "-".join("".join(secrets.choice(alfabeto) for _ in range(4)) for _ in range(3))


def importe(cantidad: float, precio_centavos: int) -> int:
    """Igual que v_detalle_importes: CAST(ROUND(cantidad * precio) AS INTEGER) (ROUND de SQLite = mitad hacia afuera)."""
    return int(math.floor(cantidad * precio_centavos + 0.5))


def importe_eleventa(cantidad: float, precio_centavos: float) -> int:
    """Eleventa cobra cada linea al techo de 10 centavos ($21.01 -> $21.10). La tolerancia de 0.05 centavos
    absorbe el ruido de sus FLOAT (0.56 kg x $50 = 28.0000001). Cuadra 99.9 % de los tickets del respaldo."""
    return int(math.ceil((cantidad * precio_centavos - 0.05) / 10)) * 10


def precio_para_importe(cantidad: float, precio: int, objetivo: int) -> tuple[int, int]:
    """(precio, descuento) con el que importe(cantidad, precio) - descuento == objetivo. Conserva el precio
    si basta un descuento; si hay que cobrar mas, sube el precio lo minimo y el sobrante va a descuento."""
    actual = importe(cantidad, precio)
    if actual >= objetivo:
        return precio, actual - objetivo
    p = max(precio, int(math.ceil((objetivo - 0.5) / cantidad)))
    while importe(cantidad, p) < objetivo:
        p += 1
    while p > precio and importe(cantidad, p - 1) >= objetivo:
        p -= 1
    return p, importe(cantidad, p) - objetivo


def ids_en_texto(valor) -> list[int]:
    """'1|3|' o '1,3' -> [1, 3] (formato serializado de Eleventa)."""
    return [int(x) for x in re.findall(r"\d+", texto(valor) or "")]


class Reporte:
    def __init__(self) -> None:
        self.lineas: list[str] = []
        self.advertencias: list[str] = []

    def __call__(self, linea: str = "") -> None:
        print(linea, flush=True)
        self.lineas.append(linea)

    def advertir(self, linea: str) -> None:
        self.advertencias.append(linea)


# ---------------------------------------------------------------------------
# Lectura de Firebird
# ---------------------------------------------------------------------------


def leer_firebird(args) -> dict:
    import fdb  # importacion tardia: el modulo de normalizacion no la necesita

    con = fdb.connect(dsn=f"{args.host}:{args.fdb}", user=args.usuario, password=args.clave,
                      charset="WIN1252", fb_library_name=args.fbclient)
    cur = con.cursor()

    def todo(sql: str) -> list[dict]:
        cur.execute(sql)
        columnas = [d[0].strip().lower() for d in cur.description]
        return [dict(zip(columnas, fila)) for fila in cur.fetchall()]

    datos = {
        "departamentos": todo("SELECT ID, NOMBRE, ACTIVO FROM DEPARTAMENTOS"),
        "proveedores": todo("SELECT NUM, NOMBRE, DIRECCION, TELEFONOS FROM PROV"),
        "medidas": todo("SELECT CODIGO, NOMBRE FROM MEDIDAS"),
        "impuestos": todo("SELECT ID, NOMBRE, PORCENTAJE, DEFECTO, ACTIVO FROM IMPUESTOS"),
        "cajas": todo("SELECT ID, NOMBRE, NOMBRE_PC FROM CAJAS ORDER BY ID"),
        "usuarios": todo("SELECT ID, NOMBRE_COMPLETO, TELEFONO, USUARIO, ACTIVO, CORREO, CREATED_ON FROM USUARIOS ORDER BY ID"),
        "productos": todo("""SELECT CODIGO, DESCRIPCION, TVENTA, PCOSTO, PVENTA, MAYOREO, DEPT, PROVID, UMEDIDA,
                                    DINVENTARIO, DINVMINIMO, DINVMAXIMO, IPRIORIDAD, COMPONENTES, IMPUESTOS
                             FROM PRODUCTOS"""),
        "promociones": todo("SELECT ID, NOMBRE, PRODUCTO_CODIGO, DESDE, HASTA, PRECIO_PROMOCION FROM PROMOCIONES_POR_CANTIDAD ORDER BY ID"),
        "clientes": todo("""SELECT NUMERO, NOMBRE, DIRECCION, TELEFONO, DSALDOACTUAL, LIMITE_CREDITO, FOLIO
                            FROM CLIENTES ORDER BY NUMERO"""),
        "abonos": todo("SELECT ID, CLIENTE_ID, DTFECHA, DMONTO FROM ABONOS ORDER BY ID"),
        "operaciones": todo("""SELECT ID, DINERO_EN_CAJA, INICIO_USUARIO_ID, INICIO_EN, CERRO_EN, CAJA_ID, ABIERTA,
                                      VENTAS, ENTRADAS, SALIDAS
                               FROM OPERACIONES ORDER BY ID"""),
        "movimientos": todo("""SELECT ID, OPERACION_ID, MONTO, CUANDO_FUE, COMENTARIOS, TIPO, CLIENTE_ID, CAJA_ID,
                                      CAJERO_ID, ABONO_ID
                               FROM MOVIMIENTOS ORDER BY ID"""),
        "tickets": todo("""SELECT ID, FOLIO, CAJA_ID, CAJERO_ID, NOMBRE, CREADO_EN, TOTAL, ESTA_ABIERTO, CLIENTE_ID,
                                  VENDIDO_EN, PAGO_CON, PAGADO_EN, ESTA_CANCELADO, OPERACION_ID, NOTAS, FORMA_PAGO,
                                  REFERENCIA, TOTAL_DEVUELTO
                           FROM VENTATICKETS ORDER BY ID"""),
        "lineas": todo("""SELECT ID, TICKET_ID, PRODUCTO_CODIGO, PRODUCTO_NOMBRE, CANTIDAD, GANANCIA, DEPARTAMENTO_ID,
                                 USA_MAYOREO, PORCENTAJE_DESCUENTO, COMPONENTES, IMPUESTOS_USADOS, PRECIO_USADO,
                                 CANTIDAD_DEVUELTA
                          FROM VENTATICKETS_ARTICULOS ORDER BY ID"""),
        "kardex": todo("""SELECT ID, USUARIO_ID, CUANDO_FUE, TIPO, HABIA, CANTIDAD, CODIGO_PRODUCTO
                          FROM HISTORIAL_INVENTARIO ORDER BY CUANDO_FUE, ID"""),
    }
    con.close()
    return datos


# ---------------------------------------------------------------------------
# Catalogo de entrada para el normalizador (incluye productos historicos)
# ---------------------------------------------------------------------------


def preparar_catalogo(fb: dict, rep: Reporte) -> tuple[dict, dict, dict]:
    """
    Devuelve (datos_normalizador, codigo_por_clave, info_historicos).
    codigo_por_clave: clave de busqueda estilo Firebird (rstrip) -> codigo que se guarda en SQLite.
    """
    productos = []
    codigo_por_clave: dict[str, str] = {}
    usados: set[str] = set()

    def registrar(crudo: str) -> str:
        k = crudo.rstrip()
        if k in codigo_por_clave:
            return codigo_por_clave[k]
        destino = k.strip()
        if destino in usados or not destino:
            destino = k  # un codigo con espacio inicial que choca con otro conserva su forma original
        usados.add(destino)
        codigo_por_clave[k] = destino
        return destino

    for p in fb["productos"]:
        codigo = registrar(texto(p["codigo"]) or "")
        productos.append({
            "codigo": codigo,
            "descripcion": texto(p["descripcion"]),
            "tventa": texto(p["tventa"]),
            "pcosto": float(p["pcosto"] or 0),
            "pventa": float(p["pventa"] or 0),
            "mayoreo": float(p["mayoreo"] or 0),
            "dept_id": p["dept"],
            "prov_id": p["provid"],
            "umedida_id": p["umedida"],
            "inventario": float(p["dinventario"]) if p["dinventario"] is not None else 0.0,
            "inv_minimo": float(p["dinvminimo"] or 0),
            "inv_maximo": float(p["dinvmaximo"] or 0),
            "prioridad": p["iprioridad"],
            "componentes": texto(p["componentes"]),
            "impuestos": texto(p["impuestos"]),
        })

    # Codigos vendidos o con kardex que ya no estan en PRODUCTOS -> productos historicos inactivos
    historicos: dict[str, dict] = {}
    for l in fb["lineas"]:
        crudo = texto(l["producto_codigo"]) or ""
        k = crudo.rstrip()
        if not k or k.upper().startswith("COMUN-") or k in codigo_por_clave and k not in historicos:
            continue
        h = historicos.setdefault(k, {"lineas": 0, "fraccion": False, "kardex": 0})
        h["lineas"] += 1
        h["descripcion"] = texto(l["producto_nombre"]) or h.get("descripcion")
        h["dept_id"] = l["departamento_id"]
        h["precio"] = float(l["precio_usado"] or 0)
        h["costo"] = max(0.0, float(l["precio_usado"] or 0) - float(l["ganancia"] or 0))
        if abs(float(l["cantidad"] or 0) - round(float(l["cantidad"] or 0))) > 1e-6:
            h["fraccion"] = True
        codigo_por_clave.setdefault(k, None)  # marcador temporal
    for kx in fb["kardex"]:
        k = (texto(kx["codigo_producto"]) or "").rstrip()
        if not k or (k in codigo_por_clave and k not in historicos):
            continue
        h = historicos.setdefault(k, {"lineas": 0, "fraccion": False, "kardex": 0})
        h["kardex"] += 1
        if abs(float(kx["cantidad"] or 0) - round(float(kx["cantidad"] or 0))) > 1e-3:
            h["fraccion"] = True
        codigo_por_clave.setdefault(k, None)
    for k in sorted(historicos):
        h = historicos[k]
        codigo_por_clave.pop(k, None)
        codigo = registrar(k)
        productos.append({
            "codigo": codigo,
            "descripcion": h.get("descripcion") or f"Producto eliminado {codigo}",
            "tventa": "D" if h["fraccion"] else "U",
            "pcosto": h.get("costo", 0.0),
            "pventa": h.get("precio", 0.0),
            "mayoreo": 0.0,
            "dept_id": h.get("dept_id"),
            "prov_id": None,
            "umedida_id": None,
            "inventario": 0.0 if h["kardex"] else -1.0,
            "inv_minimo": 0.0,
            "inv_maximo": 0.0,
            "historico": True,
            "activo": False,
        })
    rep(f"  Productos en Eleventa: {len(fb['productos'])}; historicos (eliminados con ventas o kardex): {len(historicos)}")

    datos = {
        "departamentos": [{"id": d["id"], "nombre": texto(d["nombre"])} for d in fb["departamentos"]],
        "proveedores": [{"id": p["num"], "nombre": texto(p["nombre"]), "direccion": texto(p["direccion"]),
                         "telefono": texto(p["telefonos"])} for p in fb["proveedores"]],
        "productos": productos,
    }
    return datos, codigo_por_clave, historicos


# ---------------------------------------------------------------------------
# Esquema
# ---------------------------------------------------------------------------

_RE_TRIGGER = re.compile(r"CREATE\s+TRIGGER\s+(\w+).*?\bEND\s*;", re.S | re.I)


def leer_esquema() -> tuple[str, list[tuple[str, str]]]:
    with open(os.path.join(RAIZ, "electron", "db", "schema.sql"), encoding="utf-8") as f:
        sql = f.read()
    sql = re.sub(r"(?im)^\s*PRAGMA\s+[^;]*;\s*$", "", sql)
    triggers = [(m.group(1), m.group(0)) for m in _RE_TRIGGER.finditer(sql)]
    sin_triggers = _RE_TRIGGER.sub("", sql)
    return sin_triggers, triggers


def leer_seed() -> str:
    with open(os.path.join(RAIZ, "electron", "db", "seed.sql"), encoding="utf-8") as f:
        return re.sub(r"(?im)^\s*PRAGMA\s+[^;]*;\s*$", "", f.read())


def version_esquema() -> int:
    with open(os.path.join(RAIZ, "electron", "db", "connection.ts"), encoding="utf-8") as f:
        m = re.search(r"export const VERSION_ESQUEMA\s*=\s*(\d+)", f.read())
    return int(m.group(1)) if m else 0


# ---------------------------------------------------------------------------
# Migracion
# ---------------------------------------------------------------------------


class Migrador:
    def __init__(self, args, fb: dict, rep: Reporte) -> None:
        self.args = args
        self.fb = fb
        self.rep = rep
        self.limite = int(args.limite_captura * 100)
        self.excluidos: list[str] = []
        self.mapa_usuarios: dict = {}
        self.mapa_cajas: dict = {}
        self.mapa_turnos: dict = {}
        self.mapa_clientes: dict = {}
        self.mapa_impuestos: dict = {}
        self.producto_por_codigo: dict[str, int] = {}
        self.info_producto: dict[int, dict] = {}
        self.ticket_folio: dict[int, int] = {}
        self.ventas_por_segundo: dict[tuple[str, str], int] = {}

    # -- utilidades ---------------------------------------------------------
    def usuario(self, eleventa_id) -> int:
        return self.mapa_usuarios.get(eleventa_id, ADMIN_ID)

    def producto(self, codigo_crudo) -> int | None:
        k = (texto(codigo_crudo) or "").rstrip()
        codigo = self.codigo_por_clave.get(k)
        return self.producto_por_codigo.get(codigo) if codigo else None

    # -- fases --------------------------------------------------------------
    def ejecutar(self, db: sqlite3.Connection) -> None:
        self.db = db
        rep = self.rep
        fb = self.fb
        self.fecha_corte = max(
            x for x in (
                [fecha(t["vendido_en"]) for t in fb["tickets"] if t["vendido_en"]]
                + [fecha(m["cuando_fue"]) for m in fb["movimientos"]]
                + [fecha(k["cuando_fue"]) for k in fb["kardex"]]
                + [fecha(o["cerro_en"]) for o in fb["operaciones"] if o["cerro_en"]]
            ) if x
        )
        rep(f"  Fecha de corte del respaldo: {self.fecha_corte}")

        rep("\n[2/8] Catalogos base (roles, permisos, unidades, impuestos, cajas, usuarios)")
        self.catalogos_base()
        rep("\n[3/8] Catalogo normalizado (departamentos, proveedores, marcas, familias, productos)")
        self.catalogo()
        rep("\n[4/8] Clientes y abonos")
        self.clientes()
        rep("\n[5/8] Cortes de caja y movimientos de efectivo")
        self.turnos()
        self.movimientos()
        rep("\n[6/8] Ventas historicas, pagos y devoluciones")
        self.ventas()
        rep("\n[7/8] Kardex (historial de inventario)")
        self.kardex()
        self.conciliar_saldos_clientes()

    def catalogos_base(self) -> None:
        db, fb, rep = self.db, self.fb, self.rep
        # Unidades: seed.sql ya trae PZA, KG, LT, CAJA
        unidades = {r[1]: r[0] for r in db.execute("SELECT id, clave FROM unidades_medida")}
        self.unidad_por_medida = {}
        sinonimos = {"pz": "PZA", "pza": "PZA", "pieza": "PZA", "kg": "KG", "kilo": "KG", "lt": "LT", "l": "LT",
                     "litro": "LT", "caja": "CAJA", "cja": "CAJA"}
        for m in fb["medidas"]:
            nombre = texto(m["nombre"]) or ""
            clave_u = sinonimos.get(nombre.lower().strip("."), nombre.upper()[:8])
            if clave_u not in unidades:
                decimales = 1 if nombre.lower() in ("gr", "g", "ml", "mt", "m", "kg", "lt") else 0
                cur = db.execute("INSERT INTO unidades_medida (clave, nombre, permite_decimales) VALUES (?, ?, ?)",
                                 (clave_u, nombre or clave_u, decimales))
                unidades[clave_u] = cur.lastrowid
            self.unidad_por_medida[m["codigo"]] = unidades[clave_u]
        self.unidad_pza, self.unidad_kg = unidades["PZA"], unidades["KG"]
        rep(f"  Unidades: {len(unidades)} (MEDIDAS en Eleventa: {len(fb['medidas'])})")

        # Impuestos: se reutilizan los sembrados si coincide la tasa
        por_tasa = {r[1]: r[0] for r in db.execute("SELECT id, tasa_bp FROM impuestos")}
        for i in fb["impuestos"]:
            tasa = int(round(float(i["porcentaje"] or 0) * 100))
            if tasa not in por_tasa:
                nombre = texto(i["nombre"]) or f"Impuesto {tasa / 100:g}%"
                if db.execute("SELECT 1 FROM impuestos WHERE nombre = ?", (nombre,)).fetchone():
                    nombre = f"{nombre} ({i['id']})"
                cur = db.execute("INSERT INTO impuestos (nombre, tasa_bp, incluido_en_precio, activo) VALUES (?, ?, 1, ?)",
                                 (nombre, tasa, 0 if (texto(i["activo"]) or "t").lower() in ("f", "0") else 1))
                por_tasa[tasa] = cur.lastrowid
            self.mapa_impuestos[i["id"]] = (por_tasa[tasa], tasa)
        rep(f"  Impuestos: {len(por_tasa)} (IMPUESTOS en Eleventa: {len(fb['impuestos'])})")

        # Cajas: la primera de Eleventa ocupa la 'Caja Principal' sembrada
        for n, c in enumerate(fb["cajas"]):
            nombre = texto(c["nombre"]) or f"Caja {c['id']}"
            pc = texto(c["nombre_pc"])
            if n == 0:
                db.execute("UPDATE cajas SET nombre = ?, nombre_pc = ? WHERE id = 1", (nombre, pc))
                self.mapa_cajas[c["id"]] = 1
            else:
                if db.execute("SELECT 1 FROM cajas WHERE nombre = ?", (nombre,)).fetchone():
                    nombre = f"{nombre} {c['id']}"
                if pc and db.execute("SELECT 1 FROM cajas WHERE nombre_pc = ?", (pc,)).fetchone():
                    pc = None
                self.mapa_cajas[c["id"]] = db.execute("INSERT INTO cajas (nombre, nombre_pc) VALUES (?, ?)",
                                                      (nombre, pc)).lastrowid
        rep(f"  Cajas: {max(1, len(fb['cajas']))}")

        # Usuarios: 'admin' de Eleventa se funde con el admin sembrado; el resto entra como cajero
        self.password = self.args.password_inicial or password_aleatoria()
        hash_inicial = hash_password(self.password)
        db.execute("UPDATE usuarios SET password_hash = ? WHERE id = ?", (hash_inicial, ADMIN_ID))
        rol_cajero = db.execute("SELECT id FROM roles WHERE nombre = 'cajero'").fetchone()[0]
        self.usuarios_migrados = []
        for u in fb["usuarios"]:
            login = (texto(u["usuario"]) or f"usuario{u['id']}").strip()
            nombre = texto(u["nombre_completo"]) or login
            activo = 0 if (texto(u["activo"]) or "1").lower() in ("0", "f") else 1
            if login.lower() == "admin":
                db.execute("UPDATE usuarios SET nombre_completo = ?, telefono = ?, correo = ?, activo = 1, creado_en = COALESCE(?, creado_en) WHERE id = ?",
                           (nombre, texto(u["telefono"]), texto(u["correo"]), fecha(u["created_on"]), ADMIN_ID))
                self.mapa_usuarios[u["id"]] = ADMIN_ID
            else:
                if db.execute("SELECT 1 FROM usuarios WHERE usuario = ? COLLATE NOCASE", (login,)).fetchone():
                    login = f"{login}{u['id']}"
                self.mapa_usuarios[u["id"]] = db.execute(
                    """INSERT INTO usuarios (nombre_completo, usuario, password_hash, telefono, correo, rol_id, activo, creado_en)
                       VALUES (?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now','localtime')))""",
                    (nombre, login, hash_inicial, texto(u["telefono"]), texto(u["correo"]), rol_cajero, activo,
                     fecha(u["created_on"]))).lastrowid
            self.usuarios_migrados.append(login)
        rep(f"  Usuarios: {', '.join(self.usuarios_migrados) or 'admin'} (contrasena inicial comun, ver resumen final)")

    def catalogo(self) -> None:
        db, rep = self.db, self.rep
        datos, self.codigo_por_clave, self.historicos = preparar_catalogo(self.fb, rep)
        correcciones = nc.cargar_correcciones(self.args.correcciones)
        if correcciones:
            rep(f"  Correcciones manuales cargadas: {len(correcciones)} ({self.args.correcciones})")
        res = nc.normalizar(datos, correcciones)
        self.normalizado = res
        with open(self.args.catalogo_normalizado, "w", encoding="utf-8") as f:
            json.dump(nc.a_json_legible(res, f"{self.args.fdb} (Firebird)"), f, ensure_ascii=False, indent=2)
        rep(f"  Catalogo normalizado escrito en {os.path.relpath(self.args.catalogo_normalizado, RAIZ)}")

        dep_ids = {}
        for d in res["departamentos"]:
            dep_ids[nc.clave(d["nombre"])] = db.execute(
                "INSERT INTO departamentos (nombre, activo) VALUES (?, ?)", (d["nombre"], 1 if d["productos"] else 0)).lastrowid
        prov_ids = {}
        for p in res["proveedores"]:
            prov_ids[nc.clave(p["nombre"])] = db.execute(
                "INSERT INTO proveedores (nombre, direccion, telefono) VALUES (?, ?, ?)",
                (p["nombre"], p["direccion"], p["telefono"])).lastrowid
        self.proveedor_por_clave = {}
        for p in res["proveedores"]:
            for o in p["originales"]:
                self.proveedor_por_clave[nc.clave(o)] = prov_ids[nc.clave(p["nombre"])]
        marca_ids = {}
        for m in res["marcas"]:
            marca_ids[m["nombre"]] = db.execute("INSERT INTO marcas (nombre) VALUES (?)", (m["nombre"],)).lastrowid

        prod_impuestos = prov_rows = 0
        variante_por_codigo = {}
        siguiente_producto = 1
        for f in res["familias"]:
            unidad = self.unidad_kg if f["tipo_venta"] == "granel" else self.unidad_pza
            db.execute(
                """INSERT INTO productos_familia (id, nombre, marca_id, departamento_id, tipo_venta, unidad_medida_id,
                                                  controla_inventario, activo, creado_en)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (f["id"], f["nombre"], marca_ids.get(f["marca"]), dep_ids[nc.clave(f["departamento"])], f["tipo_venta"],
                 unidad, 1 if f["controla_inventario"] else 0, 1 if f["activo"] else 0, self.fecha_corte))
            for v in f["variantes"]:
                pid = siguiente_producto
                siguiente_producto += 1
                minimo, maximo = v["inventario_minimo"], v["inventario_maximo"]
                if maximo and maximo < minimo:
                    maximo = 0
                venta = centavos(v["precio_venta"])
                db.execute(
                    """INSERT INTO productos (id, familia_id, presentacion_cantidad, presentacion_unidad, presentacion, sabor,
                                              precio_costo_centavos, precio_venta_centavos, precio_mayoreo_centavos,
                                              cantidad_mayoreo, inventario_actual, inventario_minimo, inventario_maximo,
                                              es_acceso_rapido, activo, actualizado_en)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, 0, ?, ?)""",
                    (pid, f["id"], v["presentacion_cantidad"], v["presentacion_unidad"], v["presentacion"], v["sabor"],
                     max(0, centavos(v["precio_costo"])), max(0, venta), max(0, centavos(v["precio_mayoreo"])),
                     round(minimo, 3), round(maximo, 3), 1 if v["activo"] else 0, self.fecha_corte))
                db.execute(
                    """INSERT INTO producto_codigos (producto_id, codigo_barras, descripcion_presentacion, factor_conversion, es_principal)
                       VALUES (?, ?, 'Pieza', 1, 1)""", (pid, v["codigo"]))
                self.producto_por_codigo[v["codigo"]] = pid
                variante_por_codigo[v["codigo"]] = v
                self.info_producto[pid] = {
                    "codigo": v["codigo"], "historico": v["historico"], "controla": f["controla_inventario"],
                    "existencia": v["existencia_eleventa"], "nombre": v["descripcion_original"],
                }
                for imp in ids_en_texto(v["impuestos"]):
                    if imp in self.mapa_impuestos:
                        db.execute("INSERT OR IGNORE INTO producto_impuestos (producto_id, impuesto_id) VALUES (?, ?)",
                                   (pid, self.mapa_impuestos[imp][0]))
                        prod_impuestos += 1
                if v["proveedor"]:
                    prov_id = self.proveedor_por_clave.get(v["proveedor"])
                    if prov_id:
                        db.execute(
                            """INSERT INTO producto_proveedores (producto_id, proveedor_id, ultimo_costo_centavos, es_principal, actualizado_en)
                               VALUES (?, ?, ?, 1, ?)""", (pid, prov_id, max(0, centavos(v["precio_costo"])), self.fecha_corte))
                        prov_rows += 1

        # Combos: COMPONENTES serializado como "codigo,cantidad;codigo,cantidad" (u otros separadores)
        combos = 0
        for codigo, v in variante_por_codigo.items():
            comp = (v.get("componentes") or "").strip()
            if not comp:
                continue
            paquete = self.producto_por_codigo[codigo]
            for item in re.split(r"[;|\n]+", comp):
                partes = [x.strip() for x in re.split(r"[,:=]", item) if x.strip()]
                if len(partes) < 2:
                    continue
                cod, cant = partes[0], partes[1]
                try:
                    cantidad = float(cant)
                except ValueError:
                    cod, cantidad = partes[1], float(partes[0]) if re.match(r"^\d+(\.\d+)?$", partes[0]) else 0
                comp_id = self.producto(cod)
                if comp_id and comp_id != paquete and cantidad > 0:
                    db.execute("INSERT OR REPLACE INTO producto_componentes (paquete_id, componente_id, cantidad) VALUES (?, ?, ?)",
                               (paquete, comp_id, cantidad))
                    db.execute("UPDATE productos_familia SET tipo_venta = 'paquete' WHERE id = (SELECT familia_id FROM productos WHERE id = ?)",
                               (paquete,))
                    combos += 1
                else:
                    self.rep.advertir(f"Componente no reconocido en {codigo}: {item!r}")

        # Promociones por cantidad
        promos = 0
        self.promo_por_producto: dict[int, int] = {}
        for pr in self.fb["promociones"]:
            pid = self.producto(pr["producto_codigo"])
            desde = cantidad3(pr["desde"])
            hasta = cantidad3(pr["hasta"]) if pr["hasta"] is not None else None
            if pid is None or desde <= 0:
                self.rep.advertir(f"Promocion {pr['id']} omitida: producto {pr['producto_codigo']!r} inexistente o cantidad invalida")
                continue
            if hasta is not None and hasta < desde:
                hasta = None
            try:
                db.execute(
                    """INSERT INTO promociones_cantidad (nombre, producto_id, cantidad_desde, cantidad_hasta, precio_unitario_centavos, activa)
                       VALUES (?, ?, ?, ?, ?, 1)""",
                    (texto(pr["nombre"]), pid, desde, hasta, max(0, centavos(pr["precio_promocion"]))))
                self.promo_por_producto.setdefault(pid, db.execute("SELECT last_insert_rowid()").fetchone()[0])
                promos += 1
            except sqlite3.IntegrityError:
                self.rep.advertir(f"Promocion {pr['id']} omitida: ya existe otra desde {desde} para el mismo producto")

        # Producto interno del articulo comun (mismo que crea tickets.ts)
        fam = db.execute(
            """INSERT INTO productos_familia (nombre, tipo_venta, unidad_medida_id, controla_inventario, activo, creado_en)
               VALUES ('Articulo comun', 'unidad', ?, 0, 0, ?)""", (self.unidad_pza, self.fecha_corte)).lastrowid
        self.articulo_comun = db.execute("INSERT INTO productos (familia_id, activo, actualizado_en) VALUES (?, 0, ?)",
                                         (fam, self.fecha_corte)).lastrowid
        db.execute("""INSERT INTO producto_codigos (producto_id, codigo_barras, descripcion_presentacion, es_principal)
                      VALUES (?, ?, 'Pieza', 1)""", (self.articulo_comun, CODIGO_ARTICULO_COMUN))

        r = res["resumen"]
        rep(f"  Departamentos: {len(res['departamentos'])} (de {r['departamentos_eleventa']} en Eleventa)")
        rep(f"  Proveedores: {len(res['proveedores'])} (de {r['proveedores_eleventa']} en Eleventa); vinculos producto-proveedor: {prov_rows}")
        rep(f"  Marcas: {len(res['marcas'])}; familias: {len(res['familias'])}; variantes: {siguiente_producto - 1}")
        rep(f"  Impuestos por producto: {prod_impuestos}; componentes de combos: {combos}; promociones: {promos}")

    def clientes(self) -> None:
        db, fb, rep = self.db, self.fb, self.rep
        for c in fb["clientes"]:
            self.mapa_clientes[c["numero"]] = db.execute(
                """INSERT INTO clientes (id, folio_legacy, nombre, direccion, telefono, saldo_inicial_centavos, limite_credito_centavos, activo)
                   VALUES (?, ?, ?, ?, ?, 0, ?, 1)""",
                (c["numero"], c["folio"], texto(c["nombre"]) or f"Cliente {c['folio']}", texto(c["direccion"]),
                 texto(c["telefono"]), max(0, centavos(c["limite_credito"])))).lastrowid
        rep(f"  Clientes: {len(fb['clientes'])}")
        # El abono de Eleventa genera un MOVIMIENTO con ABONO_ID: de ahi salen su turno, cajero y hora
        self.mov_por_abono = {m["abono_id"]: m for m in fb["movimientos"] if m["abono_id"] is not None}
        self.abonos_pendientes = list(fb["abonos"])

    def turnos(self) -> None:
        db, fb, rep = self.db, self.fb, self.rep
        actividad: dict[int, str] = {}
        for t in fb["tickets"]:
            f = fecha(t["vendido_en"] or t["creado_en"])
            if f and t["operacion_id"] is not None:
                actividad[t["operacion_id"]] = max(actividad.get(t["operacion_id"], f), f)
        for m in fb["movimientos"]:
            f = fecha(m["cuando_fue"])
            actividad[m["operacion_id"]] = max(actividad.get(m["operacion_id"], f), f)
        abiertas = 0
        fondos_absurdos = 0
        for o in fb["operaciones"]:
            abierto_en = fecha(o["inicio_en"])
            cerrado_en = fecha(o["cerro_en"])
            if cerrado_en is None or verdadero(o["abierta"]):
                # Turno aun abierto en Eleventa: se cierra en su ultima actividad para que PePOS arranque limpio
                cerrado_en = cerrado_en or actividad.get(o["id"]) or abierto_en
                abiertas += 1
                rep.advertir(f"Corte {o['id']} abierto en Eleventa: se migra cerrado al {cerrado_en} (ultima actividad)")
            fondo = centavos(o["dinero_en_caja"])
            if fondo < 0 or fondo > self.limite:
                self.excluidos.append(f"Fondo del corte {o['id']} ({abierto_en[:10]}): ${fondo / 100:,.2f} -> $0.00")
                fondo = 0
                fondos_absurdos += 1
            self.mapa_turnos[o["id"]] = db.execute(
                """INSERT INTO turnos_caja (id, caja_id, usuario_apertura_id, usuario_cierre_id, fondo_inicial_centavos,
                                            efectivo_contado_centavos, abierto_en, cerrado_en, estado)
                   VALUES (?, ?, ?, NULL, ?, NULL, ?, ?, 'cerrado')""",
                (o["id"], self.mapa_cajas.get(o["caja_id"], 1), self.usuario(o["inicio_usuario_id"]), fondo,
                 abierto_en, max(cerrado_en, abierto_en))).lastrowid
        rep(f"  Cortes: {len(fb['operaciones'])} (abiertos en Eleventa cerrados al migrar: {abiertas}; "
            f"fondos absurdos puestos en $0: {fondos_absurdos})")

        # Abonos (necesitan los turnos)
        abonos = 0
        for a in self.abonos_pendientes:
            cliente = self.mapa_clientes.get(a["cliente_id"])
            monto = centavos(a["dmonto"])
            if cliente is None or monto <= 0:
                rep.advertir(f"Abono {a['id']} omitido (cliente {a['cliente_id']} inexistente o monto {monto / 100:.2f})")
                continue
            mov = self.mov_por_abono.get(a["id"])
            db.execute(
                """INSERT INTO abonos_clientes (id, cliente_id, turno_id, usuario_id, monto_centavos, metodo_pago, notas, creado_en)
                   VALUES (?, ?, ?, ?, ?, 'efectivo', 'Migrado de Eleventa', ?)""",
                (a["id"], cliente, self.mapa_turnos.get(mov["operacion_id"]) if mov else None,
                 self.usuario(mov["cajero_id"]) if mov else ADMIN_ID, monto,
                 fecha(mov["cuando_fue"]) if mov else fecha(a["dtfecha"]) or self.fecha_corte))
            abonos += 1
        rep(f"  Abonos de clientes: {abonos} (de {len(self.abonos_pendientes)} en Eleventa)")

    def movimientos(self) -> None:
        db, fb, rep = self.db, self.fb, self.rep
        migrados = ceros = 0
        for m in fb["movimientos"]:
            if m["abono_id"] is not None:
                continue  # ya es un abono de cliente
            tipo = TIPOS_MOVIMIENTO.get((texto(m["tipo"]) or "").lower())
            monto = centavos(m["monto"])
            if tipo is None:
                rep.advertir(f"Movimiento {m['id']} con tipo desconocido {m['tipo']!r}: omitido")
                continue
            if monto <= 0:
                ceros += 1
                continue
            if monto > self.limite:
                self.excluidos.append(f"Movimiento {m['id']} ({tipo}, {fecha(m['cuando_fue'])}): ${monto / 100:,.2f}")
                continue
            concepto = texto(m["comentarios"])
            if not concepto or re.fullmatch(r"\d{2}/\d{2}/\d{4} \d{2}:\d{2}:\d{2}", concepto):
                concepto = {"entrada": "Entrada de efectivo", "salida": "Salida de efectivo",
                            "pago_proveedor": "Pago a proveedor"}[tipo]
            db.execute(
                """INSERT INTO movimientos_caja (id, turno_id, usuario_id, tipo, proveedor_id, monto_centavos, concepto, creado_en)
                   VALUES (?, ?, ?, ?, NULL, ?, ?, ?)""",
                (m["id"], self.mapa_turnos[m["operacion_id"]], self.usuario(m["cajero_id"]), tipo, monto, concepto,
                 fecha(m["cuando_fue"])))
            migrados += 1
        rep(f"  Movimientos de efectivo: {migrados} (en cero omitidos: {ceros}; capturas absurdas excluidas: "
            f"{sum(1 for x in self.excluidos if x.startswith('Movimiento'))})")

    def ventas(self) -> None:
        db, fb, rep = self.db, self.fb, self.rep
        lineas_por_ticket: dict[int, list[dict]] = collections.defaultdict(list)
        for l in fb["lineas"]:
            lineas_por_ticket[l["ticket_id"]].append(l)

        tickets = detalles = comunes = sin_lineas = omitidos = credito_sin_cliente = 0
        lineas_redondeo = tickets_conciliados = 0
        omitidos_estado = collections.Counter()
        pagos = []
        devoluciones = []
        for t in fb["tickets"]:
            if verdadero(t["esta_cancelado"]):
                omitidos_estado["cancelados"] += 1
                continue
            if verdadero(t["esta_abierto"]) or t["folio"] is None:
                omitidos_estado["abiertos"] += 1
                continue
            lineas = lineas_por_ticket.get(t["id"], [])
            if not lineas:
                sin_lineas += 1
                continue
            cliente = self.mapa_clientes.get(t["cliente_id"])
            cerrado_en = fecha(t["vendido_en"] or t["pagado_en"] or t["creado_en"])
            creado_en = min(fecha(t["creado_en"]) or cerrado_en, cerrado_en)
            db.execute(
                """INSERT INTO tickets (id, folio, turno_id, cajero_id, cliente_id, alias_espera, estado, creado_en, cerrado_en, notas)
                   VALUES (?, ?, ?, ?, ?, NULL, 'cerrado', ?, ?, ?)""",
                (t["id"], t["folio"], self.mapa_turnos[t["operacion_id"]], self.usuario(t["cajero_id"]), cliente,
                 creado_en, cerrado_en, texto(t["notas"])))
            self.ticket_folio[t["id"]] = t["folio"]
            tickets += 1
            items = []
            for l in lineas:
                cantidad = cantidad6(l["cantidad"])
                if cantidad <= 0:
                    omitidos += 1
                    continue
                codigo = (texto(l["producto_codigo"]) or "").rstrip()
                if codigo.upper().startswith("COMUN-") or not codigo:
                    pid = self.articulo_comun
                    comunes += 1
                else:
                    pid = self.producto(codigo)
                    if pid is None:
                        pid = self.articulo_comun
                        rep.advertir(f"Linea {l['id']}: codigo {codigo!r} sin producto, se registra como articulo comun")
                precio = max(0, centavos(l["precio_usado"]))
                pct = float(l["porcentaje_descuento"] or 0)
                # Importe que cobro Eleventa: cantidad x precio (menos su % de descuento), al techo de 10 centavos
                objetivo = importe_eleventa(cantidad, precio * (1 - pct / 100) if pct > 0 else precio)
                precio_final, descuento = precio_para_importe(cantidad, precio, objetivo)
                if precio_final != precio or descuento:
                    lineas_redondeo += 1
                items.append({
                    "l": l, "pid": pid, "codigo": codigo, "cantidad": cantidad, "precio": precio_final, "descuento": descuento,
                    "costo": max(0, centavos(float(l["precio_usado"] or 0) - float(l["ganancia"] or 0))),
                    "tipo": "mayoreo" if verdadero(l["usa_mayoreo"]) else "normal", "promocion": None,
                    "precio_lista": precio,
                })

            # Diferencia restante contra el TOTAL de Eleventa: promociones por cantidad o precio editado en caja
            residuo = sum(importe(i["cantidad"], i["precio"]) - i["descuento"] for i in items) - centavos(t["total"])
            if residuo:
                tickets_conciliados += 1
                if residuo > 0:
                    orden = sorted(items, key=lambda i: (i["pid"] not in self.promo_por_producto,
                                                         -(importe(i["cantidad"], i["precio"]) - i["descuento"])))
                    for i in orden:
                        disponible = importe(i["cantidad"], i["precio"]) - i["descuento"]
                        tomar = min(disponible, residuo)
                        if tomar <= 0:
                            continue
                        i["descuento"] += tomar
                        residuo -= tomar
                        if i["pid"] in self.promo_por_producto:
                            i["tipo"], i["promocion"] = "promocion", self.promo_por_producto[i["pid"]]
                        else:
                            i["tipo"] = "manual"
                        if not residuo:
                            break
                else:
                    i = sorted(items, key=lambda i: (i["cantidad"] != 1, -i["precio"]))[0]
                    objetivo = importe(i["cantidad"], i["precio"]) - i["descuento"] - residuo
                    i["precio"], i["descuento"] = precio_para_importe(i["cantidad"], i["precio"], objetivo)
                    i["tipo"] = "manual"
                    residuo = 0

            for i in items:
                l, pid, cantidad, precio = i["l"], i["pid"], i["cantidad"], i["precio"]
                db.execute(
                    """INSERT INTO ticket_detalles (id, ticket_id, producto_id, codigo_id, promocion_id, descripcion_snapshot, cantidad,
                                                    precio_costo_centavos, precio_unitario_centavos, descuento_centavos, tipo_precio_aplicado)
                       VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)""",
                    (l["id"], t["id"], pid, i["promocion"], texto(l["producto_nombre"]) or i["codigo"] or "Articulo", cantidad,
                     i["costo"], precio, i["descuento"], i["tipo"]))
                detalles += 1
                for imp in ids_en_texto(l["impuestos_usados"]):
                    if imp in self.mapa_impuestos:
                        imp_id, tasa = self.mapa_impuestos[imp]
                        db.execute("""INSERT OR IGNORE INTO ticket_detalle_impuestos (ticket_detalle_id, impuesto_id, tasa_bp, incluido_en_precio)
                                      VALUES (?, ?, ?, 1)""", (l["id"], imp_id, tasa))
                if pid != self.articulo_comun:
                    self.ventas_por_segundo.setdefault((self.info_producto[pid]["codigo"], cerrado_en), t["id"])
                devuelta = cantidad3(l["cantidad_devuelta"]) if l["cantidad_devuelta"] else 0
                if devuelta > 0:
                    devoluciones.append((t, l, min(devuelta, cantidad), precio))
            metodo = METODOS_PAGO.get(((texto(t["forma_pago"]) or "e")[:1]).lower(), "efectivo")
            if metodo == "credito" and cliente is None:
                metodo = "efectivo"
                credito_sin_cliente += 1
            pagos.append((t["id"], metodo, centavos(t["pago_con"]) if t["pago_con"] is not None else None,
                          texto(t["referencia"]) if metodo == "tarjeta" else None))

        # Pagos: el monto es exactamente el total que calcula la vista (asi cuadra con trg_ticket_cierre_cuadra)
        db.execute("CREATE TEMP TABLE tmp_pagos (ticket_id INTEGER PRIMARY KEY, metodo TEXT, pago_con INTEGER, referencia TEXT)")
        db.executemany("INSERT INTO tmp_pagos VALUES (?, ?, ?, ?)", pagos)
        db.execute(
            """INSERT INTO ticket_pagos (ticket_id, metodo, monto_centavos, monto_recibido_centavos, referencia)
               SELECT p.ticket_id, p.metodo, v.total_centavos,
                      CASE WHEN p.metodo = 'efectivo' AND p.pago_con >= v.total_centavos THEN p.pago_con END,
                      p.referencia
               FROM tmp_pagos p JOIN v_tickets_totales v ON v.ticket_id = p.ticket_id
               WHERE v.total_centavos > 0""")
        db.execute("DROP TABLE tmp_pagos")

        # Devoluciones: una por ticket con lo devuelto en cada linea
        por_ticket = collections.defaultdict(list)
        for t, l, cant, precio in devoluciones:
            por_ticket[t["id"]].append((t, l, cant, precio))
        for tid, items in por_ticket.items():
            t = items[0][0]
            metodo = "credito" if self.mapa_clientes.get(t["cliente_id"]) and METODOS_PAGO.get(((texto(t["forma_pago"]) or "e")[:1]).lower()) == "credito" else "efectivo"
            dev = db.execute(
                """INSERT INTO devoluciones (ticket_id, turno_id, usuario_id, metodo_reembolso, motivo, creado_en)
                   VALUES (?, ?, ?, ?, 'Devolucion registrada en Eleventa', ?)""",
                (tid, self.mapa_turnos[t["operacion_id"]], self.usuario(t["cajero_id"]), metodo,
                 fecha(t["vendido_en"]))).lastrowid
            for _, l, cant, precio in items:
                db.execute("""INSERT INTO devolucion_detalles (devolucion_id, ticket_detalle_id, cantidad, monto_reembolso_centavos)
                              VALUES (?, ?, ?, ?)""", (dev, l["id"], cant, int(round(cant * precio))))

        rep(f"  Tickets cerrados: {tickets}; lineas: {detalles} (articulo comun: {comunes})")
        rep(f"  Lineas cuyo importe se ajusto al redondeo de Eleventa (techo a 10 centavos): {lineas_redondeo}")
        rep(f"  Tickets con promocion o precio editado conciliados contra su TOTAL: {tickets_conciliados}")
        rep(f"  Omitidos: {omitidos_estado['cancelados']} cancelados, {omitidos_estado['abiertos']} abiertos/en espera, "
            f"{sin_lineas} sin lineas, {omitidos} lineas con cantidad <= 0")
        rep(f"  Devoluciones: {len(por_ticket)} tickets; ventas a credito sin cliente cobradas como efectivo: {credito_sin_cliente}")

    def kardex(self) -> None:
        db, fb, rep = self.db, self.fb, self.rep
        saldo: dict[int, float] = {}
        filas = []
        stats = collections.Counter()

        def emitir(pid, usuario, tipo, cantidad, cuando, ticket=None, nota=None):
            cantidad = round(cantidad, 6)
            if abs(cantidad) < 1e-9:
                return
            nuevo = round(saldo.get(pid, 0.0) + cantidad, 6)
            saldo[pid] = nuevo
            filas.append((pid, usuario, tipo, cantidad, nuevo, ticket, None, nota, cuando))
            stats[tipo] += 1

        for k in fb["kardex"]:
            pid = self.producto(k["codigo_producto"])
            if pid is None:
                stats["sin_producto"] += 1
                continue
            tipo = (texto(k["tipo"]) or "").lower()
            habia = cantidad3(k["habia"])
            cant = cantidad3(k["cantidad"])
            cuando = fecha(k["cuando_fue"])
            usuario = self.usuario(k["usuario_id"])
            if pid not in saldo:
                saldo[pid] = 0.0
                if abs(habia) > TOLERANCIA_KARDEX:
                    emitir(pid, usuario, "inventario_inicial", habia, cuando, nota="Existencia previa al historial de Eleventa")
            elif abs(habia - saldo[pid]) > TOLERANCIA_KARDEX:
                emitir(pid, usuario, "ajuste_manual", habia - saldo[pid], cuando,
                       nota="Diferencia no registrada en el historial de Eleventa")
                stats["resincronizaciones"] += 1
            if tipo == "e":
                emitir(pid, usuario, "entrada_compra", cant, cuando, nota="Entrada (Eleventa)")
            elif tipo == "d":
                emitir(pid, usuario, "devolucion", cant, cuando, nota="Devolucion (Eleventa)")
            elif tipo == "a":
                emitir(pid, usuario, "ajuste_manual", cant - saldo[pid], cuando, nota=f"Ajuste de inventario a {cant:g} (Eleventa)")
            elif tipo == "s":
                codigo = self.info_producto[pid]["codigo"]
                ticket = None
                base = dt.datetime.strptime(cuando, "%Y-%m-%d %H:%M:%S")
                for delta in (0, 1, -1, 2, -2):
                    ticket = self.ventas_por_segundo.get((codigo, (base + dt.timedelta(seconds=delta)).strftime("%Y-%m-%d %H:%M:%S")))
                    if ticket:
                        break
                stats["ventas_con_ticket" if ticket else "ventas_sin_ticket"] += 1
                emitir(pid, usuario, "venta", -cant, cuando, ticket,
                       f"Venta folio {self.ticket_folio[ticket]}" if ticket else "Salida por venta (Eleventa)")
            else:
                stats["tipo_desconocido"] += 1

        # Conciliacion final con la existencia vigente de Eleventa
        conciliados = iniciales = 0
        for pid, info in sorted(self.info_producto.items()):
            if info["historico"]:
                objetivo = 0.0 if pid in saldo else None
                nota = "Producto eliminado en Eleventa"
            elif not info["controla"]:
                objetivo, nota = None, None  # DINVENTARIO = -1: Eleventa no lleva su existencia
            else:
                objetivo = round(float(info["existencia"] or 0), 3)
                nota = "Conciliacion con la existencia final de Eleventa"
            if objetivo is None:
                continue
            actual = saldo.get(pid)
            if actual is None:
                if abs(objetivo) > 1e-9:
                    emitir(pid, ADMIN_ID, "inventario_inicial", objetivo, self.fecha_corte, nota="Existencia migrada de Eleventa")
                    iniciales += 1
            elif abs(objetivo - actual) > 1e-9:
                emitir(pid, ADMIN_ID, "ajuste_manual", objetivo - actual, self.fecha_corte, nota=nota)
                conciliados += 1
                if abs(objetivo - actual) > TOLERANCIA_KARDEX:
                    stats["conciliaciones_reales"] += 1

        db.executemany(
            """INSERT INTO historial_inventario (producto_id, usuario_id, tipo_movimiento, cantidad, stock_resultante,
                                                 ticket_id, devolucion_id, nota, creado_en)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""", filas)
        db.executemany("UPDATE productos SET inventario_actual = ? WHERE id = ?", [(v, k) for k, v in saldo.items()])
        self.stats_kardex = stats
        rep(f"  Filas de kardex en Eleventa: {len(fb['kardex'])}; filas en PePOS: {len(filas)}")
        rep(f"  Ventas enlazadas a su ticket: {stats['ventas_con_ticket']} de {stats['ventas_con_ticket'] + stats['ventas_sin_ticket']}")
        rep(f"  Ajustes por huecos del historial de Eleventa: {stats['resincronizaciones']}; "
            f"existencias iniciales sin historial: {iniciales}; conciliaciones finales: {conciliados} "
            f"(de mas de {TOLERANCIA_KARDEX} unidades: {stats['conciliaciones_reales']})")
        if stats["sin_producto"] or stats["tipo_desconocido"]:
            rep.advertir(f"Kardex: {stats['sin_producto']} filas sin producto y {stats['tipo_desconocido']} de tipo desconocido omitidas")

    def conciliar_saldos_clientes(self) -> None:
        if not self.fb["clientes"]:
            return
        db = self.db
        actuales = dict(db.execute("SELECT cliente_id, saldo_centavos FROM v_clientes_saldo"))
        for c in self.fb["clientes"]:
            cid = self.mapa_clientes[c["numero"]]
            objetivo = centavos(c["dsaldoactual"])
            db.execute("UPDATE clientes SET saldo_inicial_centavos = ? WHERE id = ?", (objetivo - actuales.get(cid, 0), cid))


# ---------------------------------------------------------------------------
# Auditoria
# ---------------------------------------------------------------------------


def auditar(db: sqlite3.Connection, m: Migrador, rep: Reporte) -> bool:
    fb = m.fb
    ok = True
    rep("\n[8/8] Auditoria post-migracion")
    fk = db.execute("PRAGMA foreign_key_check").fetchall()
    integ = db.execute("PRAGMA integrity_check").fetchall()
    rep(f"  PRAGMA foreign_key_check: {len(fk)} errores")
    rep(f"  PRAGMA integrity_check:   {integ[0][0] if len(integ) == 1 else integ}")
    if fk or integ != [("ok",)]:
        ok = False
        for f in fk[:20]:
            rep(f"    FK: {f}")

    rep("\n  Registros migrados por tabla:")
    for tabla in ("departamentos", "proveedores", "marcas", "productos_familia", "productos", "producto_codigos",
                  "promociones_cantidad", "usuarios", "clientes", "abonos_clientes", "turnos_caja", "movimientos_caja",
                  "tickets", "ticket_detalles", "ticket_pagos", "devoluciones", "historial_inventario"):
        rep(f"    {tabla:22} {db.execute(f'SELECT COUNT(*) FROM {tabla}').fetchone()[0]:>9,}")

    rep("\n  Conciliacion financiera:")
    cerrados = [t for t in fb["tickets"] if not verdadero(t["esta_cancelado"]) and not verdadero(t["esta_abierto"]) and t["folio"] is not None]
    fb_total = sum(centavos(t["total"]) for t in cerrados)
    fb_total_exacto = sum(float(t["total"] or 0) for t in cerrados)
    sq_total = db.execute("""SELECT COALESCE(SUM(v.total_centavos), 0), COUNT(*) FROM v_tickets_totales v
                             JOIN tickets t ON t.id = v.ticket_id WHERE t.estado = 'cerrado'""").fetchone()
    sq_pagos = db.execute("SELECT COALESCE(SUM(monto_centavos), 0) FROM ticket_pagos").fetchone()[0]
    dif = sq_total[0] - fb_total
    rep(f"    Ventas Firebird (SUM TOTAL, {len(cerrados):,} tickets):  ${fb_total / 100:>16,.2f}  (sin redondear: ${fb_total_exacto:,.4f})")
    rep(f"    Ventas SQLite (v_tickets_totales, {sq_total[1]:,} tickets): ${sq_total[0] / 100:>16,.2f}")
    rep(f"    Diferencia: ${dif / 100:,.2f} ({(dif / fb_total * 100) if fb_total else 0:.4f} %)")
    rep(f"    Pagos registrados = total vendido: {'SI' if sq_pagos == sq_total[0] else 'NO'} (${sq_pagos / 100:,.2f})")
    if sq_pagos != sq_total[0] or abs(dif) > 100:
        ok = False
    # Diferencias por ticket (redondeo de FLOAT en Eleventa)
    totales = dict(db.execute("SELECT ticket_id, total_centavos FROM v_tickets_totales"))
    difs = [(t["folio"], centavos(t["total"]), totales.get(t["id"], 0)) for t in cerrados if t["id"] in totales]
    con_dif = [d for d in difs if d[1] != d[2]]
    grandes = [d for d in con_dif if abs(d[1] - d[2]) > 100]
    rep(f"    Tickets con total distinto: {len(con_dif):,} (de mas de $1.00: {len(grandes)})")
    for folio, a, b in sorted(grandes, key=lambda d: -abs(d[1] - d[2]))[:5]:
        rep(f"      folio {folio}: Eleventa ${a / 100:,.2f} vs PePOS ${b / 100:,.2f}")

    fb_saldos = sum(centavos(c["dsaldoactual"]) for c in fb["clientes"])
    sq_saldos = db.execute("SELECT COALESCE(SUM(saldo_centavos), 0) FROM v_clientes_saldo").fetchone()[0]
    rep(f"    Saldos de clientes Firebird: ${fb_saldos / 100:,.2f} | SQLite v_clientes_saldo: ${sq_saldos / 100:,.2f} "
        f"| diferencia ${(sq_saldos - fb_saldos) / 100:,.2f}")
    if fb_saldos != sq_saldos:
        ok = False

    for tipo, letra in (("entrada", "e"), ("salida", "s"), ("pago_proveedor", "p")):
        fb_m = sum(centavos(x["monto"]) for x in fb["movimientos"]
                   if (texto(x["tipo"]) or "").lower() == letra and x["abono_id"] is None and centavos(x["monto"]) > 0)
        sq_m = db.execute("SELECT COALESCE(SUM(monto_centavos), 0) FROM movimientos_caja WHERE tipo = ?", (tipo,)).fetchone()[0]
        if fb_m or sq_m:
            rep(f"    Movimientos '{tipo}': Firebird ${fb_m / 100:,.2f} | SQLite ${sq_m / 100:,.2f} (excluidas capturas absurdas: ${(fb_m - sq_m) / 100:,.2f})")

    # Ventas por corte contra OPERACIONES.VENTAS
    por_turno = dict(db.execute("""SELECT turno_id, ventas_efectivo_centavos + ventas_tarjeta_centavos + ventas_transferencia_centavos
                                          + ventas_vales_centavos + ventas_credito_centavos FROM v_turno_resumen"""))
    desc = [(o["id"], centavos(o["ventas"]), por_turno.get(o["id"], 0)) for o in fb["operaciones"]
            if abs(centavos(o["ventas"]) - por_turno.get(o["id"], 0)) > 100]
    rep(f"    Cortes cuyo total de ventas difiere de Eleventa en mas de $1.00: {len(desc)} de {len(fb['operaciones'])}")
    for oid, a, b in desc[:5]:
        rep(f"      corte {oid}: Eleventa ${a / 100:,.2f} vs PePOS ${b / 100:,.2f}")

    rep("\n  Inventario:")
    descuadre = db.execute("""SELECT COUNT(*) FROM productos p
                              WHERE ABS(p.inventario_actual - COALESCE((SELECT h.stock_resultante FROM historial_inventario h
                                    WHERE h.producto_id = p.id ORDER BY h.id DESC LIMIT 1), 0)) > 1e-6""").fetchone()[0]
    cadena = db.execute("""SELECT COUNT(*) FROM (
                             SELECT h.stock_resultante - h.cantidad AS anterior,
                                    LAG(h.stock_resultante, 1, 0) OVER (PARTITION BY h.producto_id ORDER BY h.id) AS previo
                             FROM historial_inventario h) WHERE ABS(anterior - previo) > 1e-6""").fetchone()[0]
    distintos = 0
    for pid, info in m.info_producto.items():
        if info["controla"] and not info["historico"]:
            actual = db.execute("SELECT inventario_actual FROM productos WHERE id = ?", (pid,)).fetchone()[0]
            if abs(actual - round(float(info["existencia"] or 0), 3)) > 1e-6:
                distintos += 1
    rep(f"    Productos cuyo inventario_actual no coincide con el ultimo saldo del kardex: {descuadre}")
    rep(f"    Filas del kardex que rompen la cadena (anterior + cantidad = resultante): {cadena}")
    rep(f"    Productos con inventario distinto a DINVENTARIO de Eleventa: {distintos}")
    if descuadre or cadena or distintos:
        ok = False

    if m.excluidos:
        rep(f"\n  Capturas absurdas excluidas (> ${m.args.limite_captura:,.0f}), revisar si alguna era real:")
        for x in m.excluidos:
            rep(f"    - {x}")
    if rep.advertencias:
        rep(f"\n  Advertencias ({len(rep.advertencias)}):")
        for x in rep.advertencias[:40]:
            rep(f"    - {x}")
        if len(rep.advertencias) > 40:
            rep(f"    ... y {len(rep.advertencias) - 40} mas")
    return ok


def ejemplos_normalizacion(m: Migrador, rep: Reporte) -> None:
    rep("\n  Ejemplos de agrupacion (marca / familia / presentacion / sabor):")
    familias = [f for f in m.normalizado["familias"] if f["marca"] and len(f["variantes"]) >= 3 and f["activo"]]
    familias.sort(key=lambda f: -len(f["variantes"]))
    for f in familias[:8]:
        rep(f"    [{f['marca']}] {f['nombre']} ({f['departamento']}) - {len(f['variantes'])} variantes")
        for v in f["variantes"][:4]:
            rep(f"        {v['descripcion_original'][:38]:38} -> {v['presentacion'] or '-':>8} | {v['sabor'] or '-'}")


# ---------------------------------------------------------------------------
# Principal
# ---------------------------------------------------------------------------


def main() -> int:
    ap = argparse.ArgumentParser(description="Migra un respaldo de Eleventa (Firebird) a una base SQLite de PePOS")
    ap.add_argument("--fdb", default=r"C:\temp\fb\bin\respaldo.fdb", help="ruta del .fdb en el servidor Firebird")
    ap.add_argument("--host", default="localhost")
    ap.add_argument("--fbclient", default=r"C:\temp\fb\bin\fbclient.dll")
    ap.add_argument("--usuario", default="SYSDBA")
    ap.add_argument("--clave", default="masterkey")
    ap.add_argument("--salida", default=os.path.join(RAIZ, "data", "pos_eleventa.db"))
    ap.add_argument("--password-inicial", default=None,
                    help="contrasena inicial de todos los usuarios migrados (por omision se genera una aleatoria)")
    ap.add_argument("--correcciones", default=os.path.join(AQUI, "correcciones_catalogo.json"))
    ap.add_argument("--catalogo-normalizado", default=os.path.join(AQUI, "catalogo_normalizado.json"))
    ap.add_argument("--limite-captura", type=float, default=50000.0,
                    help="pesos; fondos y movimientos de efectivo mayores se consideran errores de captura")
    args = ap.parse_args()

    rep = Reporte()
    inicio = time.time()
    rep("=" * 78)
    rep(f"ETL Eleventa -> PePOS  |  {dt.datetime.now():%Y-%m-%d %H:%M:%S}")
    rep(f"Origen: {args.host}:{args.fdb}")
    rep(f"Destino: {args.salida}")
    rep("=" * 78)
    rep("\n[1/8] Lectura de Firebird")
    fb = leer_firebird(args)
    rep("  " + ", ".join(f"{k}: {len(v):,}" for k, v in fb.items()))

    os.makedirs(os.path.dirname(os.path.abspath(args.salida)), exist_ok=True)
    temporal = args.salida + ".tmp"
    for sufijo in ("", "-journal", "-wal", "-shm"):
        if os.path.exists(temporal + sufijo):
            os.remove(temporal + sufijo)

    esquema, triggers = leer_esquema()
    db = sqlite3.connect(temporal, isolation_level=None)
    db.execute("PRAGMA journal_mode = OFF")
    db.execute("PRAGMA synchronous = OFF")
    db.execute("PRAGMA foreign_keys = ON")
    db.execute("PRAGMA temp_store = MEMORY")
    db.execute("BEGIN")
    # executescript haria COMMIT implicito: se ejecuta sentencia por sentencia dentro de la transaccion
    for sentencia in dividir_sql(esquema) + dividir_sql(leer_seed()):
        db.execute(sentencia)
    rep(f"  Esquema creado sin sus {len(triggers)} triggers de integridad (se reaplican al final)")

    migrador = Migrador(args, fb, rep)
    migrador.ejecutar(db)
    for _, sql in triggers:
        db.execute(sql)
    db.execute(f"PRAGMA user_version = {version_esquema()}")
    db.execute("COMMIT")
    rep(f"\n  Triggers reaplicados: {len(triggers)}; PRAGMA user_version = {version_esquema()}")

    ok = auditar(db, migrador, rep)
    ejemplos_normalizacion(migrador, rep)

    db.execute("PRAGMA optimize")
    db.execute("VACUUM")
    db.execute("PRAGMA journal_mode = DELETE")
    db.close()

    if not ok:
        rep("\nLa auditoria encontro errores: la base NO se coloco en el destino. Revisa el reporte.")
        rep(f"Base temporal para inspeccion: {temporal}")
        return 1
    if os.path.exists(args.salida):
        respaldo = f"{args.salida}.anterior-{dt.datetime.now():%Y%m%d-%H%M%S}.bak"
        shutil.move(args.salida, respaldo)
        rep(f"\nLa base anterior se conservo como {respaldo}")
    os.replace(temporal, args.salida)
    with open(args.salida + ".reporte.txt", "w", encoding="utf-8") as f:
        f.write("\n".join(rep.lineas) + "\n")

    rep("\n" + "=" * 78)
    rep(f"Migracion completa en {time.time() - inicio:.1f} s -> {args.salida}")
    rep(f"Usuarios: {', '.join(migrador.usuarios_migrados) or 'admin'}  |  contrasena inicial: {migrador.password}")
    rep("Cambiala en Ajustes -> Cambiar mi contrasena al primer inicio de sesion. (No se guarda en el reporte.)")
    rep("=" * 78)
    return 0


def dividir_sql(sql: str) -> list[str]:
    """Divide un script SQL sin triggers en sentencias (no hay ';' dentro de cadenas en schema/seed)."""
    sin_comentarios = re.sub(r"--[^\n]*", "", sql)
    return [s.strip() for s in sin_comentarios.split(";") if s.strip()]


if __name__ == "__main__":
    sys.exit(main())
