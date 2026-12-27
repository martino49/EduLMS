const {
  generateCourseCode,
  generateFileName,
  generateInvoiceNumber,
  generateSubmissionCode,
  generateNotificationId,
} = require('../app/utils/generators');

describe('generateCourseCode', () => {
  it('uses the department prefix, level, and a 3-digit number', () => {
    expect(generateCourseCode('Computer Science', '1')).toMatch(/^COM1\d{3}$/);
    expect(generateCourseCode('mathematics', 2)).toMatch(/^MAT2\d{3}$/);
  });
});

describe('generateFileName', () => {
  it('preserves a safe, lowercased extension', () => {
    expect(generateFileName('assignment.PDF')).toMatch(/-.+\.pdf$/);
  });
  it('produces no extension when the input has none', () => {
    expect(generateFileName('noext')).not.toMatch(/\./);
  });
});

describe('generateInvoiceNumber', () => {
  it('has the INV-######-### shape', () => {
    expect(generateInvoiceNumber()).toMatch(/^INV-\d{6}-\d{3}$/);
  });
});

describe('generateSubmissionCode', () => {
  it('is 8 uppercase alphanumeric characters', () => {
    expect(generateSubmissionCode()).toMatch(/^[A-Z0-9]{8}$/);
  });
});

describe('generateNotificationId', () => {
  it('starts with NOT', () => {
    expect(generateNotificationId()).toMatch(/^NOT/);
  });
});