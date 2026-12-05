// Report assembly: turns the rows a model returns into CSV, Excel or PDF
// downloads. Deliberately small: one CSV builder (shared, injection-safe), an
// Excel writer for tabular reports, and a PDF summary page via pdfService.
const ExcelJS = require('exceljs');
const { Helpers } = require('../utils');

// Quote every cell, double inner quotes, and prefix formula-triggering
// characters so a value can never execute in a spreadsheet.
const csvCell = (value) => {
  if (value === null || value === undefined) return '';
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text)) {
    text = `'${text}`;
  }
  return `"${text.replace(/"/g, '""')}"`;
};

const flattenRows = (rows = []) => rows.map((row) => ({ ...row }));

const buildCsv = (rows, columns) => {
  const keys = Array.isArray(columns) && columns.length > 0
    ? columns
    : (rows.length > 0 ? Object.keys(rows[0]) : []);
  const header = keys.map(csvCell).join(',');
  const lines = rows.map((row) => keys.map((key) => csvCell(row[key])).join(','));
  return [header, ...lines].join('\r\n');
};

const toExcel = async (rows, sheetName = 'Report', summary = null) => {
  const workbook = new ExcelJS.Workbook();
  const worksheet = workbook.addWorksheet(sheetName);

  if (rows.length === 0) {
    worksheet.addRow(['No records for the selected period']);
  } else {
    const columns = Object.keys(rows[0]).map((key) => ({
      header: key,
      key,
      width: Math.min(40, Math.max(12, String(key).length + 4))
    }));
    worksheet.columns = columns;
    rows.forEach((row) => worksheet.addRow(row));
    worksheet.getRow(1).font = { bold: true };
    worksheet.views = [{ state: 'frozen', ySplit: 1 }];
  }

  if (summary && summary.length > 0) {
    const sheet = workbook.addWorksheet('Summary');
    summary.forEach((entry) => sheet.addRow(entry));
    sheet.getRow(1).font = { bold: true };
  }

  return await workbook.xlsx.writeBuffer();
};

const safeFilename = (name) =>
  String(name).replace(/[^A-Za-z0-9._-]/g, '-').replace(/-+/g, '-').slice(0, 80);

class ReportService {
  // Build the row/column shape for each report type from the model output
  static financialRows(reportData, reportType) {
    return new ReportService().buildRows(reportData, reportType);
  }

  buildRows(reportData, reportType) {
    const rows = [];
    switch (reportType) {
      case 'revenue_summary':
        (reportData.revenueData || []).forEach((row) => rows.push({
          Date: row.date ? Helpers.formatDate(row.date) : '',
          'Transactions': row.transaction_count,
          'Revenue (KES)': row.daily_revenue,
          'Average (KES)': Number(row.avg_transaction || 0).toFixed(2),
          'Unique payers': row.unique_payers,
          'Fee type': row.fee_type || '-'
        }));
        break;
      case 'fee_collection':
        (reportData.collectionData || []).forEach((row) => rows.push({
          'Fee structure': row.name,
          'Fee type': row.fee_type || '-',
          'Academic year': row.academic_year || '-',
          'Semester': row.semester || '-',
          'Collected (KES)': row.total_collected,
          'Payments': row.payment_count
        }));
        break;
      case 'outstanding_fees':
        (reportData.outstandingFees || []).forEach((row) => rows.push({
          'Student ID': row.student_id || '-',
          Student: row.student_name,
          Email: row.email || '-',
          Phone: row.phone || '-',
          'Department': row.department || '-',
          'Total due (KES)': row.total_due,
          'Total paid (KES)': row.total_paid,
          'Outstanding (KES)': row.outstanding_balance,
          'Latest due': row.latest_due_date ? Helpers.formatDate(row.latest_due_date) : '-'
        }));
        break;
      case 'payment_methods':
        (reportData.paymentMethods || []).forEach((row) => rows.push({
          Method: row.payment_method || 'unknown',
          Payments: row.count,
          'Total (KES)': row.total_amount
        }));
        break;
      default:
        break;
    }
    return rows;
  }

  static summaryRows(reportData, reportType) {
    const summary = reportData.summary || {};
    const label = { label: `${reportType} (${Helpers.formatDate(reportData.generated_at)})` };
    const rows = [label];
    for (const [key, value] of Object.entries(summary)) {
      rows.push({ [key]: value });
    }
    return rows;
  }

  async toCsv(reportData, reportType) {
    const rows = this.buildRows(reportData, reportType);
    if (rows.length === 0) return 'No records for the selected period\r\n';
    return buildCsv(rows);
  }

  async toExcel(reportData, reportType) {
    return await toExcel(
      this.buildRows(reportData, reportType),
      reportType,
      ReportService.summaryRows(reportData, reportType)
    );
  }
}

module.exports = new ReportService();
module.exports.ReportService = ReportService;
module.exports.csvCell = csvCell;
module.exports.buildCsv = buildCsv;
module.exports.safeFilename = safeFilename;