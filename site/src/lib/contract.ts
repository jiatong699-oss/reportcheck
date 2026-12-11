// Column-meaning form state <-> engine contract. The engine validates and confirms; this only collects choices.
import type { Column, Contract } from '../types';
import { parseCsv } from './csv';
import { humanColumn } from './explain';

export type Role = Column['role'];
export type Kind = 'amount' | 'count' | 'rate' | 'score';
export type ColRow = { name: string; role: Role; kind: Kind; unit: string; scale: string; samples: string[]; order: string[] };

export function initialRows(contract: Contract, csvText: string): ColRow[] {
  const table = parseCsv(csvText);
  return contract.columns.map((c) => {
    const i = table.headers.indexOf(c.name);
    const values = i >= 0 ? table.rows.map((r) => r[i]).filter((v) => v !== '') : [];
    const distinct = [...new Set(values)];
    const rateLike = /(rate|pct|percent|share|ratio|率|比重|百分比)/i.test(c.name);
    const big = values.some((v) => Math.abs(Number(v.replace(/,/g, ''))) > 1);
    let kind: Kind = (c.semantic_type as Kind) ?? 'count';
    let unit = c.unit ?? '';
    let scale = c.input_scale ?? '1';
    if (c.role === 'metric' && !c.semantic_type && rateLike) {
      kind = 'rate';
      unit = 'ratio';
      scale = big ? '0.01' : '1';
    }
    if (c.role === 'metric' && !unit) unit = humanColumn(c.name);
    return { name: c.name, role: c.role, kind, unit, scale, samples: distinct.slice(0, 3), order: c.order ?? distinct };
  });
}

export function buildContract(base: Contract, rows: ColRow[]): Contract {
  const columns = base.columns.map((c, i) => {
    const r = rows[i];
    const out: Column = { column_id: c.column_id, name: c.name, role: r.role, aliases: c.aliases ?? [c.name], confirmed: false };
    if (r.role === 'time') out.order = r.order;
    if (r.role === 'metric') {
      Object.assign(out, {
        semantic_type: r.kind,
        unit: r.kind === 'rate' ? 'ratio' : r.unit.trim(),
        input_scale: r.scale,
        value_basis: 'stored_value',
        rounding_convention: 'midpoint_compatible',
        approx_trailing_zero_policy: 'unresolved',
        rate_change_interpretation: 'require_confirmation',
        missing_values: [''],
      });
    }
    return out;
  });
  const { confirmation: _c, ...rest } = base as Contract & { confirmation?: unknown };
  return { ...rest, columns, status: 'draft' };
}

export const rowInvalid = (r: ColRow) => r.role === 'metric' && (!r.unit.trim() || !(Number(r.scale) > 0));
