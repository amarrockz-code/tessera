import { describe, expect, it } from 'vitest';
import { suggest, type SqlTable } from './sql-complete.js';

const tables: SqlTable[] = [
  { name: 'orders', columns: [{ name: 'id', type: 'integer' }, { name: 'created_at', type: 'timestamp' }, { name: 'total', type: 'numeric' }] },
  { name: 'customers', columns: [{ name: 'id', type: 'integer' }, { name: 'country', type: 'text' }] },
  { name: 'audit.events', columns: [{ name: 'at', type: 'timestamp' }] },
];

const at = (sql: string, explicit = false) => {
  const cursor = sql.indexOf('|');
  const text = sql.replace('|', '');
  const r = suggest(text, cursor, tables, ['region', 'family'], explicit);
  return { from: r.from, labels: r.items.map((i) => i.label), items: r.items };
};

describe('SQL autocomplete', () => {
  it('offers tables after FROM and JOIN', () => {
    expect(at('SELECT * FROM o|').labels).toEqual(['orders']);
    expect(at('SELECT * FROM orders o JOIN c|').labels).toEqual(['customers']);
    expect(at('SELECT * FROM |', true).labels).toEqual(['orders', 'customers', 'audit.events']);
  });

  it("offers the referenced tables' columns, keywords and tables elsewhere", () => {
    const r = at('SELECT c| FROM orders');
    expect(r.labels).toEqual(['created_at', 'CASE', 'COUNT(*)', 'COALESCE', 'customers']);
    expect(r.from).toBe(7);
    expect(r.items[0]!.detail).toBe('orders · timestamp');
  });

  it('resolves aliases and table names before a dot', () => {
    expect(at('SELECT o.| FROM orders o').labels).toEqual(['id', 'created_at', 'total']);
    expect(at('SELECT o.t| FROM orders AS o').labels).toEqual(['total']);
    expect(at('SELECT c.co| FROM orders o JOIN customers c ON c.id = o.id').labels).toEqual(['country']);
    expect(at('SELECT customers.| FROM customers').labels).toEqual(['id', 'country']);
    expect(at('SELECT * FROM audit.|').labels).toEqual(['events']);
    const r = at('SELECT o.t| FROM orders o');
    expect(r.from).toBe(9); // replaces only the part after the dot
  });

  it('does not treat keywords as aliases', () => {
    expect(at('SELECT where.| FROM orders WHERE x').labels).toEqual([]);
  });

  it('offers variables and macros after $', () => {
    expect(at('WHERE region IN ($r|)').labels).toEqual(['$region']);
    const macros = at('WHERE $__time|').items;
    expect(macros.map((m) => m.label)).toEqual(['$__timeFilter()', '$__timeGroup(, $__interval)', '$__timeFrom()', '$__timeTo()']);
    expect(macros[0]!.caretBack).toBe(1);
    expect('$__timeGroup(, $__interval)'.length - macros[1]!.caretBack!).toBe('$__timeGroup('.length);
  });

  it('stays quiet in strings, comments and on an empty word', () => {
    expect(at("WHERE name = 'or|").labels).toEqual([]);
    expect(at('-- from o|').labels).toEqual([]);
    expect(at('SELECT |').labels).toEqual([]);
  });
});
