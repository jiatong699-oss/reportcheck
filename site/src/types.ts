import type { Fill, OldFill } from './lib/printed';

export type Exact = { numerator: string; denominator: string };
export type Verdict = 'match' | 'mismatch' | 'unresolved';
export type Ref = { column: string; equals: string };

export type Resolution = {
  operation?: 'value' | 'diff' | 'pct_change' | 'sum' | 'share';
  parts?: Ref[];
  total?: Ref;
  period?: Ref;
  metric?: string;
  filters?: Ref[];
  base?: Ref;
  end?: Ref;
  source?: string;
};

export type Claim = {
  claim_id: string;
  literal: string;
  location: { start: number; end: number };
  sentence: string;
  context: string;
  operation_hint?: string | null;
  direction?: string | null;
  approximation?: string;
  comparator?: string;
  neighbor_sentence?: string;
  parse_reason?: string | null;
};

export type Step = {
  op: string;
  row_id?: string;
  column_id?: string;
  raw?: string;
  exact?: Exact;
  unit?: string;
  source_lines?: number[];
};

export type Finding = {
  claim_id: string;
  verdict: Verdict;
  reason_code: string;
  resolution?: Resolution | null;
  steps: Step[];
  warnings: string[];
  missing_slots?: string[];
  expected?: { exact: Exact; unit: string; quantity_kind: string };
  reported?: { exact: Exact; unit: string; literal: string };
  precision?: {
    effective_quantum: Exact;
    accepted_values: Exact[];
    matching_conventions: string[];
    rounding_convention: string;
  };
  attribution?: { kind: string; text: string; resolution?: Resolution }[];
  unfinished_dimensions?: string[];
  /** A number checked against the tables of a whole workbook: how it was calculated, or why it was not. */
  book?: BookWork;
};

export type BookFilter = { column: string; values: string[] } | { column: string; from: string; to: string };
export type BookTerm = {
  sign: 'plus' | 'minus';
  table: string;
  function: 'sum' | 'count' | 'distinct' | 'max' | 'min';
  column: string;
  filters: BookFilter[];
  rows: number[];
  value: Exact;
  /** One of the report's own numbers, as the report writes it (401.2 亿元, 8.0%). */
  literal?: string;
};
export type BookWork = {
  reading?: string;
  kind?: 'amount' | 'change';
  add?: BookTerm[];
  divide_by?: BookTerm[];
  missing?: string;
  /** The report says the number comes from a source the workbook does not hold. */
  outside?: boolean;
  other?: BookWork & { value: Exact };
  /** A figure of the report (an exchange rate) that turns the calculated value into the reported one. */
  scale?: { factor: string; times: 'times' | 'divided' };
  /** The reading converts its result with a figure the report states, such as an exchange rate. */
  convert?: { figure: string; by: 'multiply' | 'divide' };
  /** A unit of 100, 1,000 or 10,000 between the calculated value and the reported one. */
  unit?: { factor: number; times: 'times' | 'divided' };
  /** Each row rounded to the report's places, then added: the value that equals the reported number. */
  rounding?: { value: Exact };
  /** How far the reported number is from this reading, and where in the workbook the difference may come from. */
  gap?: BookGap;
  /** For a number without a calculation: cells of any table that hold its value. */
  places?: BookCell[];
  /** The number on the same row of the report whose calculation this converts with the stated rate. */
  from_row?: string;
  /** A figure per head: the population at the year's end and, when the report gives its change, the average. */
  per_capita?: { end: string; change?: string; direction?: string; start?: Exact; average?: Exact };
  /** A reading that agrees only within the rounding of the numbers it uses: its range, and the input written to the
   *  fewest places. */
  range?: { low: Exact; high: Exact; coarse?: string };
  /** A line a printed page cut off lies between the number and what the reading uses. */
  clipped?: boolean;
  /** A calculation over the report's own numbers on the edge between two roundings of the last place, written as the
   *  report writes the number: the value, the value rounded half up, and rounding in two steps when that gives the
   *  reported number. */
  boundary?: { value: string; rounded: string; reported: string; step?: string; how?: 'half_up' | 'half_even' };
  /** A calculation over the report's own numbers off by no more than one unit of the last place beyond rounding. */
  near?: { value: string; reported: string };
  /** The share or rate of the number's sentence that was worked out from it and agrees. */
  relation?: { literal: string; reading: string };
  /** A share the program read as its level over the total the report states earlier for the same measure. */
  by_program?: boolean;
  /** Why a number was not reached: the request could not be sent (relay_limit, usage_limit, no_credit). */
  stopped?: string;
  /** Where the program failed on this number: the type of the error and places in the code, no values. */
  crash?: { type: string; at: string[] };
};

/** One cell of a data table; row counts from 0 within the table. */
export type BookCell = { table: string; row: number; column: string; value: Exact };

/** difference: the reported number minus the calculated one (by size when their signs differ). found: candidates for
 *  where it comes from: another number of the report equal to it (report), rows the reading left out (missing) or
 *  counted (extra), a cell equal to it anywhere (cell), or two rows of one column that add up to it (cells).
 *  Possibilities only. */
export type BookGap = {
  difference: Exact;
  opposite_sign: boolean;
  found: { side: 'report' | 'missing' | 'extra' | 'cell' | 'cells'; rows: BookCell[]; claim?: { id: string; literal: string; label: string } }[];
  more?: boolean;
};

export type Uncovered = { id: string; text: string; reason: string; location: { start: number; end: number } };

export type Result = {
  engine_version: string;
  value_matches?: Record<string, { row: number; column: string; candidate_only: true }[]>;
  claims: Claim[];
  findings: Finding[];
  uncovered_statements: Uncovered[];
  summary: { match: number; mismatch: number; unresolved: number; claims: number; uncovered: number; overall: string };
};

export type Column = {
  column_id: string;
  name: string;
  role: 'entity' | 'time' | 'metric' | 'ignore';
  semantic_type?: 'amount' | 'count' | 'rate' | 'score';
  unit?: string | null;
  input_scale?: string | null;
  order?: string[];
  aliases?: string[];
  [k: string]: unknown;
};

export type Contract = { columns: Column[]; status: string; [k: string]: unknown };

export type Check = {
  id: string;
  kind: 'sample' | 'local';
  createdAt: number;
  title: string;
  subtitle?: string;
  csvName: string;
  csvSize: number;
  reportName: string;
  csv: string;
  report: string;
  /** The report file as it was added, when its text came from a reader (PDF, Word, a web page): a check made new for
   *  a later version reads it again, so what that version reads better reaches it. */
  reportFile?: { name: string; bytes: Uint8Array<ArrayBuffer> };
  /** A printed web page's cut lines filled from the file itself and the page it came from, or why they were not
   *  (memory of the reading and the page's address, not the page: its text is only what the report holds). Checks
   *  saved before the file itself was looked at have the OldFill kind. */
  reportFill?: Fill | OldFill;
  contract: Contract;
  result: Result;
  valueMatches?: Record<string, { row: number; column: string }[]>;
  agent?: { calls: number; cost_usd: string; episodes: number; protocol: string };
  agentEpisodes?: Record<
    string,
    {
      steps: { action: any; result?: any }[];
      end: string;
      calls: number;
      cost: number;
      resolution?: unknown;
      recorded?: string;
      labels?: Record<string, string>;
    }
  >;
  /** What the report is about and its key numbers (by claim id), written by the model when the report was opened. */
  summary?: Summary;
  /** The tables of a workbook, when the report is checked against all of them. `csv` then holds one of them, for questions. */
  book?: BookTable[];
  /** Data checked with no report: each table's rows, and how many were kept. `report` then holds the tables' names,
   *  columns and first rows, for the summary and questions; nothing in it is checked. */
  alone?: { name: string; rows: number; kept: number }[];
  /** A report with no data, checked against itself: where its own tables are in the text. Their numbers are its data;
   *  `book` holds those tables and the table of its other numbers. */
  own?: { spans: { start: number; end: number }[] };
  /** A workbook check: where the report's text holds numbers typed into the workbook with no formula ([start, end)),
   *  read from the file's cells (lib/book.ts typedSpans). Absent when the file keeps no formulas. */
  typed?: [number, number][];
  bookTable?: string;
  /** The version of the workbook check that produced the result. */
  bookVersion?: number;
  /** The numbers checked against the workbook: every number of its summary sheets, up to BOOK_CAP. */
  bookIds?: string[];
  /** The total and subtotal rows of the data tables, checked by the program. */
  subtotals?: SubtotalCheck[];
};

/** totals: the table's own total and subtotal rows, each with the data rows it closes (from inclusive, to exclusive). */
export type BookTable = {
  name: string;
  headers: string[];
  rows: string[][];
  totals?: BookTotal[];
  /** The report's own numbers by id, when a report with no data is checked against itself. */
  own?: boolean;
  /** The lines above the column names: the table's title and unit (£ million, per cent). */
  title?: string[];
};
export type BookTotal = { label: string; cells: string[]; from: number; to: number };

/** A total or subtotal row of a data table against the rows it closes, checked by the program alone. */
export type SubtotalCheck = {
  table: string;
  label: string;
  column: string;
  reported: string;
  computed: Exact;
  from: number;
  to: number;
  verdict: 'match' | 'mismatch';
  reason_code: 'consistent' | 'value_differs' | 'sign_differs';
};

export type Summary = {
  headline: string;
  points: string[];
  /** What each column of a table report means (older summaries have none). */
  columns?: { name: string; meaning: string }[];
  key: { id: string; why: string }[];
};

export type Sample = {
  id: string;
  order: number;
  title: string;
  title_zh: string;
  subtitle: string;
  subtitle_zh: string;
  teaches: string;
  teaches_zh: string;
  csvName: string;
  reportName: string;
  csv: string;
  report: string;
  contract: Contract;
  result: Result;
  valueMatches?: Record<string, { row: number; column: string }[]>;
};
