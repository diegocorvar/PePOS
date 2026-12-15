-- =====================================================================
-- demo.sql | Productos de prueba. SOLO se carga en desarrollo (app sin
-- empaquetar) o con la variable de entorno POS_DEMO=1. En produccion el
-- catalogo llega por el ETL de Eleventa (carpeta /etl).
-- Codigos de barras ficticios (prefijo 200 = uso interno GS1).
-- =====================================================================

INSERT INTO marcas (id, nombre) VALUES
    (1, 'Bimbo'), (2, 'Coca-Cola'), (3, 'Lala'), (4, 'Sabritas'), (5, 'San Rafael');

INSERT INTO departamentos (id, nombre) VALUES
    (1, 'Abarrotes'), (2, 'Bebidas'), (3, 'Panaderia'), (4, 'Tortilleria'), (5, 'Salchichoneria');

-- id, descripcion, tipo_venta, unidad, costo, venta, mayoreo, cant_mayoreo, depto, marca, presentacion, minimo, acceso_rapido
INSERT INTO productos (id, descripcion, tipo_venta, unidad_medida_id, precio_costo_centavos, precio_venta_centavos,
                       precio_mayoreo_centavos, cantidad_mayoreo, departamento_id, marca_id, presentacion,
                       inventario_minimo, es_acceso_rapido, controla_inventario) VALUES
    (1,  'Tortilla de maiz',      'granel',  2, 1600, 2200, 0,    0,  4, NULL, NULL,       5,  1, 1),
    (2,  'Huevo blanco',          'granel',  2, 3900, 4800, 0,    0,  1, NULL, NULL,       5,  1, 1),
    (3,  'Bolillo',               'unidad',  1, 150,  250,  0,    0,  3, NULL, NULL,       20, 1, 1),
    (4,  'Pan blanco grande',     'unidad',  1, 4300, 5200, 0,    0,  3, 1,    '680 g',    3,  0, 1),
    (5,  'Refresco',              'unidad',  1, 1350, 1800, 0,    0,  2, 2,    '600 ml',   24, 0, 1),
    (6,  'Leche entera',          'unidad',  1, 2400, 2900, 0,    0,  2, 3,    '1 L',      12, 0, 1),
    (7,  'Papas sal',             'unidad',  1, 1500, 2000, 1800, 12, 1, 4,    '45 g',     10, 0, 1),
    (8,  'Jamon de pavo',         'granel',  2, 11000,16000,0,    0,  5, 5,    NULL,       1,  1, 1),
    (9,  'Azucar estandar',       'granel',  2, 2600, 3200, 0,    0,  1, NULL, NULL,       5,  1, 1),
    (10, 'Paquete desayuno',      'paquete', 1, 2700, 3200, 0,    0,  3, NULL, '2 bolillos + leche 1 L', 0, 1, 0);

-- Codigos de barras (1:N). El refresco tiene pieza y caja de 24 con precio propio.
INSERT INTO producto_codigos (producto_id, codigo_barras, descripcion_presentacion, factor_conversion, precio_venta_centavos, es_principal) VALUES
    (1,  '2000000000015', 'Kilo',          1,  NULL,  1),
    (2,  '2000000000022', 'Kilo',          1,  NULL,  1),
    (3,  '2000000000039', 'Pieza',         1,  NULL,  1),
    (4,  '2000000000046', 'Pieza',         1,  NULL,  1),
    (5,  '2000000000053', 'Pieza',         1,  NULL,  1),
    (5,  '2000000000060', 'Caja 24 pzas',  24, 39000, 0),
    (6,  '2000000000077', 'Pieza',         1,  NULL,  1),
    (7,  '2000000000084', 'Pieza',         1,  NULL,  1),
    (8,  '2000000000091', 'Kilo',          1,  NULL,  1),
    (9,  '2000000000107', 'Kilo',          1,  NULL,  1),
    (10, '2000000000114', 'Paquete',       1,  NULL,  1);

-- Impuestos por producto (alimentos basicos 0 %, refresco y botana 16 %)
INSERT INTO producto_impuestos (producto_id, impuesto_id) VALUES
    (1, 1), (2, 1), (3, 1), (4, 1), (5, 2), (6, 1), (7, 2), (8, 1), (9, 1), (10, 1);

-- Paquete: 2 bolillos + 1 leche
INSERT INTO producto_componentes (paquete_id, componente_id, cantidad) VALUES
    (10, 3, 2),
    (10, 6, 1);

-- Promocion por cantidad: refresco 600 ml a $17.00 desde 3 piezas
INSERT INTO promociones_cantidad (nombre, producto_id, cantidad_desde, cantidad_hasta, precio_unitario_centavos) VALUES
    ('3 o mas refrescos', 5, 3, NULL, 1700);

-- Inventario inicial: el saldo (productos.inventario_actual) y el kardex se
-- escriben juntos, igual que lo hace la capa de datos.
INSERT INTO historial_inventario (producto_id, usuario_id, tipo_movimiento, cantidad, stock_resultante, nota) VALUES
    (1, 1, 'inventario_inicial', 30,  30,  'Inventario demo'),
    (2, 1, 'inventario_inicial', 20,  20,  'Inventario demo'),
    (3, 1, 'inventario_inicial', 120, 120, 'Inventario demo'),
    (4, 1, 'inventario_inicial', 15,  15,  'Inventario demo'),
    (5, 1, 'inventario_inicial', 96,  96,  'Inventario demo'),
    (6, 1, 'inventario_inicial', 36,  36,  'Inventario demo'),
    (7, 1, 'inventario_inicial', 40,  40,  'Inventario demo'),
    (8, 1, 'inventario_inicial', 4,   4,   'Inventario demo'),
    (9, 1, 'inventario_inicial', 25,  25,  'Inventario demo');

UPDATE productos SET inventario_actual =
    (SELECT h.stock_resultante FROM historial_inventario h WHERE h.producto_id = productos.id ORDER BY h.id DESC LIMIT 1)
WHERE id BETWEEN 1 AND 9;

-- Cliente de prueba para ventas a credito (fiado), limite $500.00
INSERT INTO clientes (nombre, telefono, limite_credito_centavos) VALUES
    ('Dona Lupe', '5550001111', 50000);
