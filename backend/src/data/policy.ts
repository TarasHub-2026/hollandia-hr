import type { Department } from '../types/index';

export const DEPT_CAPS: Record<Department, number> = {
  GREENHOUSE: 5,
  WAREHOUSE: 4,
  OFFICE: 2,             // Upper bound of the "1-2" range
  PACKING_WATER_BUCKET: 1,
  LOGISTICS: 1,
  SHIPPING: 1,
  MAINTENANCE: 2,
  INTEGRATED_PEST_MANAGEMENT: 1,
};

export const MAX_LEAVE_DAYS = 75;
export const DOC_VALIDITY_HARD_MONTHS = 4;      // Minimum beyond return date — hard denial

// Labour Time Efficiency: overtime and fatigue audit limits.
export const LABOUR_OT_RATIO_LIMIT = 0.05;  // overtime hours ÷ hours worked, company and each department
export const LABOUR_OT_AMBER_HOURS = 8;     // an employee with this many overtime hours in a week is amber
export const LABOUR_WORKED_RED_HOURS = 60;  // an employee with this many hours worked (regular + overtime) in a week is red
export const DOC_VALIDITY_ADVISORY_MONTHS = 6;  // Advisory — airline/customs 6-month rule
export const MIN_TENURE_YEARS = 1;
export const MAX_LOAN_OUTSTANDING_RATIO = 0.5;  // 50% must be repaid


// Paid sick leave (BC Employment Standards): 5 paid days per calendar year, no carry-over.
// Tracking begins with leave that starts on or after January 1 of PAID_SICK_START_YEAR.
export const PAID_SICK_ANNUAL_DAYS = 5;
export const PAID_SICK_START_YEAR = 2027;
