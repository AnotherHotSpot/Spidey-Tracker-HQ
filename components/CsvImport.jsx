'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { api } from '@/lib/api';
import { parseCSV, normalizeDate } from '@/lib/csv';

const TARGETS = [
  ['date', 'Date *'],
  ['amount', 'Amount *'],
  ['category', 'Category'],
  ['note', 'Note / description'],
];

function guess(headers, keys) {
  const lower = headers.map((h) => h.toLowerCase());
  for (const k of keys) {
    const i = lower.findIndex((h) => h.includes(k));
    if (i >= 0) return i;
  }
  return -1;
}

export default function CsvImport({ onDone, onClose }) {
  const [headers, setHeaders] = useState(null);
  const [rows, setRows] = useState([]);
  const [map, setMap] = useState({});
  const [negIsExpense, setNegIsExpense] = useState(true);
  const [defaultType, setDefaultType] = useState('expense');
  const [busy, setBusy] = useState(false);

  function onFile(e) {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const parsed = parseCSV(String(reader.result));
      if (parsed.length < 2) return alert('CSV needs a header row and at least one data row.');
      const hdr = parsed[0].map((h) => h.trim());
      setHeaders(hdr);
      setRows(parsed.slice(1));
      setMap({
        date: guess(hdr, ['date', 'posted', 'time']),
        amount: guess(hdr, ['amount', 'debit', 'value', 'total']),
        category: guess(hdr, ['category', 'type', 'name']),
        note: guess(hdr, ['description', 'note', 'memo', 'details']),
      });
    };
    reader.readAsText(file);
  }

  function buildRows() {
    return rows
      .map((r) => {
        const rawAmount = map.amount >= 0 ? r[map.amount] : '';
        const num = parseFloat(String(rawAmount).replace(/[^0-9.-]/g, ''));
        if (isNaN(num)) return null;
        const type = negIsExpense ? (num < 0 ? 'expense' : 'income') : defaultType;
        return {
          date: map.date >= 0 ? normalizeDate(r[map.date]) : '',
          amount: Math.abs(num),
          type,
          category: map.category >= 0 ? r[map.category] : 'Uncategorized',
          note: map.note >= 0 ? r[map.note] : '',
        };
      })
      .filter((t) => t && t.date && t.amount != null);
  }

  const preview = headers ? buildRows().slice(0, 5) : [];

  async function doImport() {
    const built = buildRows();
    if (!built.length) return alert('Nothing to import — check your column mapping.');
    setBusy(true);
    try {
      const r = await api.post('/budget/transactions/bulk', { rows: built });
      // Rows the server refused have to be named. "Imported 47" when you handed
      // it 50 reads as complete success.
      const detail = r.skipped
        ? `\n\n${r.skipped} row${r.skipped === 1 ? '' : 's'} skipped:\n` +
          (r.skippedRows || []).map((s) => `  row ${s.row}: ${s.reason}`).join('\n')
        : '';
      alert(`Imported ${r.imported} transactions.${detail}`);
      onDone();
    } catch (e) {
      // Was a bare try/finally: a failed import spun the button back to idle
      // and said nothing at all.
      alert(`Import failed: ${e.message}`);
    } finally {
      setBusy(false);
    }
  }

  if (!headers) {
    return (
      <div className="form">
        <p className="empty">
          Export transactions from your bank/card as CSV, then choose the file. Columns are
          mapped in the next step — nothing is uploaded anywhere, it's parsed locally.
        </p>
        <Input type="file" accept=".csv,text/csv" onChange={onFile} />
        <div className="form-actions">
          <span className="spacer" />
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="form">
      <div className="form-section" style={{ borderTop: 'none', paddingTop: 0 }}>Map columns</div>
      {TARGETS.map(([key, label]) => (
        <label className="field" key={key}>
          <span>{label}</span>
          <Select value={String(map[key] ?? -1)} onValueChange={(v) => setMap({ ...map, [key]: Number(v) })}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="-1">— none —</SelectItem>
              {headers.map((h, i) => <SelectItem key={i} value={String(i)}>{h}</SelectItem>)}
            </SelectContent>
          </Select>
        </label>
      ))}

      <label className="checkbox-row">
        <input type="checkbox" checked={negIsExpense} onChange={(e) => setNegIsExpense(e.target.checked)} />
        Negative amounts are expenses (typical bank export)
      </label>
      {!negIsExpense && (
        <label className="field">
          <span>Treat all rows as</span>
          <Select value={defaultType} onValueChange={setDefaultType}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="expense">Expense</SelectItem>
              <SelectItem value="income">Income</SelectItem>
            </SelectContent>
          </Select>
        </label>
      )}

      <div className="form-section">Preview ({buildRows().length} rows)</div>
      <table className="tx-table">
        <thead><tr><th>Date</th><th>Category</th><th>Note</th><th className="right">Amount</th></tr></thead>
        <tbody>
          {preview.map((t, i) => (
            <tr key={i}>
              <td className="mono">{t.date}</td>
              <td>{t.category}</td>
              <td className="muted">{t.note}</td>
              <td className={'right mono ' + (t.type === 'income' ? 'pos' : '')}>
                {t.type === 'income' ? '+' : '−'}${t.amount.toFixed(2)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="form-actions">
        <span className="spacer" />
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button onClick={doImport} disabled={busy}>
          {busy ? 'Importing…' : 'Import'}
        </Button>
      </div>
    </div>
  );
}
