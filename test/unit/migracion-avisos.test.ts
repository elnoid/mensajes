import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { migrate } from '../../src/db/database.js';
import { migrations } from '../../src/db/migrations.js';

describe('migración 14 (avisos del panel)', () => {
  it('una base que ya estaba en la 13 (rama del Resumen de ventas) queda con panel_notices', () => {
    const db = new Database(':memory:');
    db.exec(migrations.slice(0, 13).join('\n'));
    db.pragma('user_version = 13');
    migrate(db);
    expect(db.pragma('user_version', { simple: true })).toBe(migrations.length);
    const tablas = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").pluck().all();
    expect(tablas).toEqual(expect.arrayContaining(['panel_notices', 'sales_goals', 'ad_spend', 'ad_referrals']));
  });
});
