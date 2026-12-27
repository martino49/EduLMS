const reportService = require('../app/services/reportService');
const { csvCell, buildCsv, safeFilename, ReportService } = reportService;

describe('csvCell (CSV-injection guard)', () => {
  it('quotes values and doubles inner quotes', () => {
    expect(csvCell('Alice')).toBe('"Alice"');
    expect(csvCell(100)).toBe('"100"');
    expect(csvCell('He "said" hi')).toContain('""said""');
  });
  it('neutralizes formula-triggering prefixes with a leading apostrophe', () => {
    expect(csvCell('=1+1')).toContain("'=1+1");
    expect(csvCell('+cmd')).toContain("'+cmd");
    expect(csvCell('-1')).toContain("'-1");
    expect(csvCell('@risk')).toContain("'@risk");
  });
  it('returns an empty string for null/undefined', () => {
    expect(csvCell(null)).toBe('');
    expect(csvCell(undefined)).toBe('');
  });
});

describe('buildCsv', () => {
  it('builds a quoted header row and data rows', () => {
    const csv = buildCsv([{ name: 'Alice', amount: 100 }], ['name', 'amount']);
    expect(csv).toBe('"name","amount"\r\n"Alice","100"');
  });
});

describe('safeFilename', () => {
  it('replaces unsafe characters', () => {
    expect(safeFilename('a b/c')).toBe('a-b-c');
  });
  it('caps the length at 80 characters', () => {
    expect(safeFilename('x'.repeat(100))).toHaveLength(80);
  });
});

describe('ReportService.financialRows', () => {
  it('maps revenue_summary rows into report columns', () => {
    const rows = ReportService.financialRows(
      {
        revenueData: [
          {
            date: '2026-01-15',
            transaction_count: 5,
            daily_revenue: 1000,
            avg_transaction: 200,
            unique_payers: 4,
            fee_type: null,
          },
        ],
      },
      'revenue_summary',
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].Date).toBe('2026-01-15');
    expect(rows[0].Transactions).toBe(5);
    expect(rows[0]['Average (KES)']).toBe('200.00');
    expect(rows[0]['Fee type']).toBe('-');
  });
  it('returns an empty array for an unknown report type', () => {
    expect(ReportService.financialRows({}, 'nope')).toEqual([]);
  });
});