const {
  sanitizeSQL,
  hasPermission,
  formatPhoneNumber,
  formatDate,
  formatCurrency,
  getAcademicYear,
  getSemesterFromDate,
  getGradeFromPercentage,
  calculateGPA,
  generateInitials,
  calculateCourseProgress,
} = require('../app/utils/helpers');

describe('sanitizeSQL', () => {
  it('strips quote, semicolon and backslash characters', () => {
    expect(sanitizeSQL("O'Neil; DROP")).toBe('ONeil DROP');
    expect(sanitizeSQL('a"b\\c')).toBe('abc');
  });
  it('returns non-strings unchanged', () => {
    expect(sanitizeSQL(123)).toBe(123);
    expect(sanitizeSQL(null)).toBe(null);
  });
});

describe('hasPermission', () => {
  it('grants admin the required permissions', () => {
    expect(hasPermission({ role: 'admin' }, ['read', 'write', 'delete'])).toBe(true);
  });
  it('denies a student a write permission but allows read', () => {
    expect(hasPermission({ role: 'student' }, ['write'])).toBe(false);
    expect(hasPermission({ role: 'student' }, ['read'])).toBe(true);
  });
  it('denies when the user or role is missing/unknown', () => {
    expect(hasPermission(null, ['read'])).toBe(false);
    expect(hasPermission({ role: 'wizard' }, ['read'])).toBe(false);
  });
});

describe('formatPhoneNumber', () => {
  it('normalizes Kenyan numbers to 254 format', () => {
    expect(formatPhoneNumber('0712345678')).toBe('254712345678');
    expect(formatPhoneNumber('712345678')).toBe('254712345678');
  });
  it('returns null for empty input', () => {
    expect(formatPhoneNumber('')).toBe(null);
    expect(formatPhoneNumber(null)).toBe(null);
  });
});

describe('formatDate', () => {
  it('formats a date as YYYY-MM-DD and is null-safe', () => {
    // Use a UTC-parsed date string (formatDate renders via toISOString).
    expect(formatDate('2026-01-15')).toBe('2026-01-15');
    expect(formatDate(null)).toBe(null);
    expect(formatDate('not-a-date')).toBe(null);
  });
});

describe('formatCurrency', () => {
  it('formats with the KES prefix and two decimals', () => {
    expect(formatCurrency(100.5)).toBe('KES 100.50');
  });
  it('falls back for non-finite input', () => {
    expect(formatCurrency('abc')).toBe('-- KES');
    expect(formatCurrency(undefined)).toBe('-- KES');
  });
});

describe('getGradeFromPercentage', () => {
  it('maps percentages to letter grades', () => {
    expect(getGradeFromPercentage(85)).toBe('A');
    expect(getGradeFromPercentage(80)).toBe('A');
    expect(getGradeFromPercentage(75)).toBe('B');
    expect(getGradeFromPercentage(65)).toBe('C');
    expect(getGradeFromPercentage(55)).toBe('D');
    expect(getGradeFromPercentage(40)).toBe('F');
  });
  it('returns null for non-finite input', () => {
    expect(getGradeFromPercentage('abc')).toBe(null);
  });
});

describe('calculateGPA', () => {
  it('computes a credit-weighted GPA', () => {
    const { gpa, totalCredits } = calculateGPA([
      { grade_points: 4, credits: 3 },
      { grade_points: 3, credits: 3 },
    ]);
    expect(gpa).toBe(3.5);
    expect(totalCredits).toBe(6);
  });
  it('returns zeros for no records', () => {
    expect(calculateGPA([])).toEqual({ gpa: 0, totalCredits: 0 });
  });
  it('ignores records with non-positive credits', () => {
    const { totalCredits } = calculateGPA([
      { grade_points: 4, credits: 0 },
      { grade_points: 4, credits: 2 },
    ]);
    expect(totalCredits).toBe(2);
  });
});

describe('getAcademicYear', () => {
  it('rolls over at August (month index 7)', () => {
    expect(getAcademicYear(new Date(2025, 8, 15))).toBe('2025/2026'); // Sep
    expect(getAcademicYear(new Date(2025, 2, 15))).toBe('2024/2025'); // Mar
  });
});

describe('getSemesterFromDate', () => {
  it('maps Sep–Jan to semester 1 and the rest to 2', () => {
    expect(getSemesterFromDate(new Date(2025, 8, 15))).toBe(1); // Sep
    expect(getSemesterFromDate(new Date(2026, 0, 15))).toBe(1); // Jan
    expect(getSemesterFromDate(new Date(2026, 2, 15))).toBe(2); // Mar
  });
});

describe('generateInitials', () => {
  it('takes first and last name initials', () => {
    expect(generateInitials({ name: 'Jane Instructor' })).toBe('JI');
    expect(generateInitials({ name: 'Alice Bob Smith' })).toBe('AS');
  });
  it('handles a single word and a missing user', () => {
    expect(generateInitials({ name: 'John' })).toBe('JO');
    expect(generateInitials(null)).toBe('?');
  });
});

describe('calculateCourseProgress', () => {
  it('computes a capped percentage', () => {
    expect(calculateCourseProgress(3, 4)).toBe(75);
    expect(calculateCourseProgress(5, 4)).toBe(100);
  });
  it('returns 0 for invalid totals', () => {
    expect(calculateCourseProgress(3, 0)).toBe(0);
    expect(calculateCourseProgress(0, 4)).toBe(0);
  });
});