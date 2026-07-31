export interface AdminWalletFinancialSummary {
  currency: 'NGN';
  userWalletBalance: number;
  driverWalletBalance: number;
  totalLiability: number;
  userWalletCount: number;
  driverWalletCount: number;
  excludedWalletCount: number;
  complete: boolean;
  calculatedAt: number;
}

export interface AdminWalletFinancialSummaryResponse {
  summary: AdminWalletFinancialSummary;
}