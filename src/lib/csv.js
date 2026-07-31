// CSV generation. Pure - no DOM, no network.

(() => {
  'use strict';

  // A field needs quoting if it contains a delimiter, a quote, or a line break.
  const NEEDS_QUOTING = /["',\r\n]|^\s|\s$/;

  // RFC 4180 escaping: wrap in double quotes, and double any quote inside.
  //
  // Not the same as JSON string escaping, which is the tempting shortcut. The two agree
  // on ordinary text and diverge exactly where it matters: a value containing a double
  // quote becomes \" under JSON and "" under CSV, and a spreadsheet reading the former
  // silently splits the column. Nothing in the current data triggers it - no quotes,
  // backslashes or newlines anywhere - but a park named The "Big Woods" Preserve would,
  // and the failure would be a quietly wrong column rather than an error.
  function cell(value) {
    if (value === null || value === undefined) return '';
    const s = String(value);
    return NEEDS_QUOTING.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  // Columns are the union of every row's keys, in order of first appearance - taking
  // them from the first row alone would silently drop a field that only later rows
  // carry.
  function columnsOf(rows) {
    const cols = [];
    const seen = new Set();
    for (const row of rows) {
      for (const k of Object.keys(row)) {
        if (!seen.has(k)) { seen.add(k); cols.push(k); }
      }
    }
    return cols;
  }

  function toCsv(rows, fields) {
    if (!rows || !rows.length) return '';
    const cols = fields || columnsOf(rows);
    const lines = [cols.map(cell).join(',')];
    for (const row of rows) lines.push(cols.map(c => cell(row[c])).join(','));
    return lines.join('\r\n');
  }

  // Excel and Numbers both need a byte-order mark to read the file as UTF-8; without it
  // accented park names arrive mangled.
  const BOM = '﻿';

  self.PHH_CSV = { cell, columnsOf, toCsv, BOM };
})();
