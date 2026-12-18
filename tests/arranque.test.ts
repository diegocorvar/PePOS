// Arranque sin pos.db y sin semilla empaquetada: se crea una base v6 vacia y valida (el instalador ya no lleva base).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { VERSION_ESQUEMA, closeDatabase, getDb } from '../electron/db/connection';
import { autenticar, permisosDe } from '../electron/db/repositories/usuarios';
import { abrir, carpetaTemporal, cerrarYBorrar } from './ayudas';

test('sin pos.db ni semilla: crea una base v6 vacia, integra y con admin y permisos', () => {
  const carpeta = carpetaTemporal();
  try {
    const ruta = path.join(carpeta, 'nueva-pc', 'pos.db'); // la carpeta tampoco existe
    assert.equal(fs.existsSync(ruta), false);
    abrir(ruta, false);
    const db = getDb();
    assert.equal(VERSION_ESQUEMA, 6);
    assert.equal(db.pragma('user_version', { simple: true }), 6);
    assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
    assert.equal(db.prepare("SELECT COUNT(*) FROM productos WHERE id > 0").pluck().get(), 0, 'sin catalogo ni historial');
    assert.equal(db.prepare('SELECT COUNT(*) FROM tickets').pluck().get(), 0);
    assert.equal(db.prepare('SELECT COUNT(*) FROM sync_pendiente').pluck().get(), 0, 'lo inicial no se encola');
    const u = autenticar('admin', 'admin123');
    assert.ok(permisosDe(u.id).includes('ventas.cobrar') && permisosDe(u.id).includes('config.editar'));
    assert.ok((db.prepare('SELECT COUNT(*) FROM sync_estado').pluck().get() as number) === 1);
    closeDatabase();
    // Reabrir no resiembra ni falla
    abrir(ruta, false);
    assert.equal(getDb().pragma('user_version', { simple: true }), 6);
  } finally {
    cerrarYBorrar(carpeta);
  }
});
