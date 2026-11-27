export type FieldType = 'time' | 'number' | 'string' | 'boolean' | 'other';

/** One column of a result. Time values are epoch ms. */
export interface Field {
  name: string;
  type: FieldType;
  values: unknown[];
  unit?: string;
}

/** Columnar query result: every field has the same number of values. */
export interface DataFrame {
  name?: string;
  fields: Field[];
}
