const Formatters = require('../app/utils/formatters');

describe('Formatters.formatName', () => {
  it('joins first and last name', () => {
    expect(Formatters.formatName('John', 'Doe')).toBe('John Doe');
  });
});

describe('Formatters.formatFileSize', () => {
  it('formats bytes into human-readable units', () => {
    expect(Formatters.formatFileSize(0)).toBe('0 Bytes');
    expect(Formatters.formatFileSize(1024)).toBe('1 KB');
    expect(Formatters.formatFileSize(1536)).toBe('1.5 KB');
  });
});

describe('Formatters pluralization', () => {
  it('formats weeks and credits', () => {
    expect(Formatters.formatDurationWeeks(1)).toBe('1 week');
    expect(Formatters.formatDurationWeeks(3)).toBe('3 weeks');
    expect(Formatters.formatCredits(1)).toBe('1 credit');
    expect(Formatters.formatCredits(5)).toBe('5 credits');
  });
});

describe('Formatters.formatPhoneDisplay', () => {
  it('normalizes to +254 display format', () => {
    expect(Formatters.formatPhoneDisplay('0712345678')).toBe('+254712345678');
    expect(Formatters.formatPhoneDisplay('254712345678')).toBe('+254712345678');
    expect(Formatters.formatPhoneDisplay(null)).toBe('N/A');
  });
});

describe('Formatters.formatFilePath', () => {
  it('returns the basename', () => {
    expect(Formatters.formatFilePath('/uploads/a/b/file.pdf')).toBe('file.pdf');
  });
});