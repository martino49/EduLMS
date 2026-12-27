const { isValidPhone, formatPhone, isValidAmount } = require('../app/utils/validators');

describe('isValidPhone', () => {
  it('accepts Kenyan mobile formats', () => {
    expect(isValidPhone('0712345678')).toBe(true);
    expect(isValidPhone('+254712345678')).toBe(true);
    expect(isValidPhone('254712345678')).toBe(true);
    expect(isValidPhone('0712 345 678')).toBe(true); // spaces are stripped
  });
  it('rejects invalid numbers', () => {
    expect(isValidPhone('071234567')).toBe(false); // too short
    expect(isValidPhone('1234567890')).toBe(false); // wrong leading digit
    expect(isValidPhone('')).toBe(false);
    expect(isValidPhone(null)).toBe(false);
  });
});

describe('formatPhone', () => {
  it('normalizes to the 254 format M-Pesa expects', () => {
    expect(formatPhone('0712345678')).toBe('254712345678');
    expect(formatPhone('712345678')).toBe('254712345678');
  });
  it('returns null for empty input', () => {
    expect(formatPhone('')).toBe(null);
    expect(formatPhone(null)).toBe(null);
  });
});

describe('isValidAmount', () => {
  it('accepts positive amounts up to 1,000,000', () => {
    expect(isValidAmount(100)).toBe(true);
    expect(isValidAmount('250.50')).toBe(true);
    expect(isValidAmount(1000000)).toBe(true);
  });
  it('rejects zero, negative, oversized, and non-numeric', () => {
    expect(isValidAmount(0)).toBe(false);
    expect(isValidAmount(-5)).toBe(false);
    expect(isValidAmount(1000001)).toBe(false);
    expect(isValidAmount('abc')).toBe(false);
  });
});