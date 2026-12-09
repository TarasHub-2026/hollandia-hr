export type Department =
  | 'GREENHOUSE'
  | 'WAREHOUSE'
  | 'OFFICE'
  | 'PACKING_WATER_BUCKET'
  | 'LOGISTICS'
  | 'SHIPPING'
  | 'MAINTENANCE'
  | 'INTEGRATED_PEST_MANAGEMENT';

export const DEPARTMENTS: Department[] = [
  'GREENHOUSE',
  'WAREHOUSE',
  'OFFICE',
  'PACKING_WATER_BUCKET',
  'SHIPPING',
  'MAINTENANCE',
  'INTEGRATED_PEST_MANAGEMENT',
];

export const DEPARTMENT_LABELS: Record<Department, string> = {
  GREENHOUSE: 'Greenhouse',
  WAREHOUSE: 'Warehouse',
  OFFICE: 'Office',
  PACKING_WATER_BUCKET: 'Water Bucket Station',
  LOGISTICS: 'Logistics',
  SHIPPING: 'Shipping',
  MAINTENANCE: 'Maintenance',
  INTEGRATED_PEST_MANAGEMENT: 'Integrated Pest Management',
};

export type RequestStatus = 'PENDING' | 'APPROVED' | 'DENIED' | 'CANCELLED';
export type Role = 'EMPLOYEE' | 'ADMIN';

export interface Employee {
  id: string;
  name: string;
  department: Department;
  hireDate: string;
  loanOriginal: number;
  loanRemaining: number;
  pin?: string;
  role: Role;
  email?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AuthUser {
  /** True for the built-in main administrator account. */
  primary?: boolean;
  /** True for administrators allowed to view and edit Labour Efficiency. */
  labourAccess?: boolean;
  /** Profile picture as a small JPEG data URL. */
  photo?: string;
  visaExpiry?: string;
  lmiaExpiry?: string;
  contractExpiry?: string;
  cowanCertNumber?: string;
  cowanCertExpiry?: string;
  mustChangePin?: boolean;
  /** Administrators only: what they may see or change in each area of the app. */
  permissions?: Record<string, 'none' | 'view' | 'edit'>;
  id: string;
  name: string;
  firstName?: string;
  lastName?: string;
  employeeNumber?: string;
  username?: string;
  immigrationStatus?: 'TFW' | 'NON_TFW';
  passportExpiry?: string;
  workPermitExpiry?: string;
  department: Department;
  hireDate: string;
  role: Role;
  email?: string;
  loanOriginal: number;
  loanRemaining: number;
}

export interface LoginPayload {
  identifier: string; // Employee ID, Name, or Email, or 'admin'
  pin: string;
}

export interface LoginResponse {
  user: AuthUser;
  token: string;
}

export interface LeaveRequest {
  id: string;
  employeeId: string;
  employeeName: string;
  department: Department;
  startDate: string;
  endDate: string;
  purpose: string;
  passportExpiry: string | null;
  workPermitExpiry: string | null;
  contractExpiry: string | null;
  submittedAt: string;
  status: RequestStatus;
  denialReasons: string[];
  warnings: string[];
  adjustedEndDate: string | null;
  queuePosition: number;
  isFlagged: boolean;
}

export interface EligibilityCheck {
  rule: string;
  passed: boolean;
  isWarning: boolean;
  message: string;
}

export interface EligibilityResult {
  eligible: boolean;
  status: RequestStatus;
  failures: EligibilityCheck[];
  warnings: EligibilityCheck[];
  passes: EligibilityCheck[];
  adjustedEndDate: string | null;
}

export interface CreateEmployeeDto {
  name: string;
  department: Department;
  hireDate: string;
  loanOriginal?: number;
  loanRemaining?: number;
}

export interface CreateLeaveRequestDto {
  employeeId: string;
  startDate: string;
  endDate: string;
  purpose?: string;
  passportExpiry?: string | null;
  workPermitExpiry?: string | null;
  contractExpiry?: string | null;
}
