-- =====================================================================
-- seed.sql | Catalogos iniciales minimos. Se ejecuta UNA vez al crear la BD,
-- dentro de la misma transaccion que schema.sql.
-- =====================================================================

-- Roles -------------------------------------------------------------------
INSERT INTO roles (id, nombre) VALUES
    (1, 'admin'),
    (2, 'cajero');

-- Permisos ----------------------------------------------------------------
INSERT INTO permisos (id, clave, descripcion) VALUES
    (1,  'ventas.cobrar',        'Registrar y cobrar ventas'),
    (2,  'ventas.cancelar',      'Cancelar tickets'),
    (3,  'caja.turno',           'Abrir turno de caja'),
    (4,  'caja.corte',           'Realizar corte y cerrar turno'),
    (5,  'caja.movimientos',     'Registrar entradas y salidas de efectivo'),
    (6,  'caja.abrir_cajon',     'Abrir cajon de dinero sin venta'),
    (7,  'productos.ver',        'Consultar catalogo de productos'),
    (8,  'productos.editar',     'Crear y modificar productos'),
    (9,  'inventario.ajustar',   'Ajustar existencias (kardex)'),
    (10, 'clientes.ver',         'Consultar clientes y saldos'),
    (11, 'clientes.editar',      'Crear y modificar clientes'),
    (12, 'clientes.abonar',      'Registrar abonos de clientes'),
    (13, 'config.editar',        'Modificar configuracion e impresora'),
    (14, 'usuarios.administrar', 'Administrar usuarios'),
    (15, 'reportes.ver',         'Consultar reportes');

-- admin: todos los permisos
INSERT INTO rol_permisos (rol_id, permiso_id)
SELECT 1, id FROM permisos;

-- cajero: operacion de caja
INSERT INTO rol_permisos (rol_id, permiso_id)
SELECT 2, id FROM permisos
WHERE clave IN ('ventas.cobrar', 'caja.turno', 'caja.corte', 'caja.movimientos',
                'caja.abrir_cajon', 'productos.ver', 'clientes.ver', 'clientes.editar',
                'clientes.abonar');

-- Unidades de medida --------------------------------------------------------
INSERT INTO unidades_medida (id, clave, nombre, permite_decimales) VALUES
    (1, 'PZA',  'Pieza',      0),
    (2, 'KG',   'Kilogramo',  1),
    (3, 'LT',   'Litro',      1),
    (4, 'CAJA', 'Caja',       0);

-- Impuestos (tasas en puntos base: 1600 = 16.00 %) ---------------------------
INSERT INTO impuestos (id, nombre, tasa_bp, incluido_en_precio) VALUES
    (1, 'IVA 0%',  0,    1),
    (2, 'IVA 16%', 1600, 1);

-- Caja ----------------------------------------------------------------------
INSERT INTO cajas (id, nombre) VALUES (1, 'Caja Principal');

-- Usuario administrador inicial: admin / admin123  (cambiar en Ajustes)
-- Hash scrypt: scrypt$N$r$p$salt_hex$hash_hex
INSERT INTO usuarios (id, nombre_completo, usuario, password_hash, rol_id) VALUES
    (1, 'Administrador', 'admin',
     'scrypt$16384$8$1$6be6a6bd3be3addf53165f003dd3b4e1$3a29e9849dc43339aeb7c847e451f38c3fff215505bbd663e67f79f6e18fd6678b26abe072fe6debb8c633ade1558a219ee5e6e8fc8a40c1ccbd61d316c450f2',
     1);

-- Articulo comun (Ctrl+P): producto interno oculto con ids RESERVADOS (-1). Nunca se crea al vuelo en una
-- terminal: todas comparten este mismo producto, fuera del rango de ids de cualquier terminal (ids >= 1).
INSERT INTO productos_familia (id, nombre, tipo_venta, unidad_medida_id, controla_inventario, activo)
VALUES (-1, 'Articulo comun', 'unidad', 1, 0, 0);
INSERT INTO productos (id, familia_id, activo) VALUES (-1, -1, 0);
INSERT INTO producto_codigos (id, producto_id, codigo_barras, descripcion_presentacion, es_principal)
VALUES (-1, -1, '__ARTICULO_COMUN__', 'Pieza', 1);
