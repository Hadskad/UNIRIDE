export type AttemptType =
  | 'Deposit'
  | 'Wallet Credit'
  | 'Ride Payment'
  | 'Penalty Charge'
  | 'Driver Wallet'
  | 'Withdrawal'
  | 'Settlement';

export type AttemptStatus = 'Success' | 'Pending' | 'Failed' | 'Reversed';

export interface LifecycleStep {
  name: string;
  timestamp: string;
  completed: boolean;
}

export interface TransactionAttempt {
  operation?: 'deposits' | 'payments';
  id: string;
  time: string;
  type: AttemptType;
  userOrDriver: string;
  userType: 'Rider' | 'Driver' | 'System' | 'Mixed';
  userName: string;
  driverName?: string;
  userId?: string;
  driverId?: string;
  driverAmount?: number;
  commissionAmount?: number;
  clientRequestId?: string;
  transactionId?: string;
  studentLedgerId?: string;
  driverLedgerId?: string;
  idempotencyId?: string;
  driverWalletBalance?: number;
  failureCode?: string;
  integrityChecks?: Array<{ label: string; passed: boolean }>;
  amount: number;
  channel: string;
  status: AttemptStatus;
  finalState: string;
  reference: string;
  linkedRecords: string;
  flutterwaveTxId?: string;
  walletImpact?: string;
  notes?: string;
  resolutionBucket?: string;
  providerStatus?: string | null;
  recommendedAction?: string;
  walletBalance?: number;
  ledgerId?: string;
  lifecycle: LifecycleStep[];
}

export interface EndToEndFlowStats {
  type: AttemptType;
  count: number;
}

export interface ReconciliationStats {
  date: string;
  successfulDeposits: { amount: number; count: number };
  creditedWalletDeposits: { amount: number; count: number };
  successfulWithdrawals: { amount: number; count: number };
  settledWithdrawals: { amount: number; count: number };
  mismatch: {
    detected: boolean;
    description: string;
    detailsLink: string;
  };
}

export interface BalancesCoverageStats {
  totalWalletBalances: number;
  driverWalletBalances: number;
  collectedFunds: number;
  settlementBalance: number;
  coverageRatio: number;
  coverageStatus: 'Fully Covered' | 'Under Covered' | 'Warning';
  coverageDescription: string;
}

// Exact 10 rows from the image plus additional mock data to support pagination/filtering
export const mockAttempts: TransactionAttempt[] = [
  {
    id: 'ATT-20250518-0012',
    time: 'May 18, 2025 14:32:11',
    type: 'Deposit',
    userOrDriver: 'Tunde Adebayo',
    userType: 'Rider',
    userName: 'Tunde Adebayo',
    userId: 'USR-009591',
    amount: 5000,
    channel: 'Card (Flutterwave)',
    status: 'Success',
    finalState: 'Wallet Credited',
    reference: 'tx_ref_1747559531',
    linkedRecords: 'WLT-000591',
    flutterwaveTxId: 'flwtxn_1747559531678QX',
    walletImpact: '+₦5,000.00 to WLT-000591',
    notes: 'Deposit via saved card **** 4242',
    lifecycle: [
      { name: 'Initiated', timestamp: 'May 18, 2025 14:32:11', completed: true },
      { name: 'Gateway Processing', timestamp: 'May 18, 2025 14:32:12', completed: true },
      { name: 'Confirmed', timestamp: 'May 18, 2025 14:32:15', completed: true },
      { name: 'Wallet Updated', timestamp: 'May 18, 2025 14:32:16', completed: true },
      { name: 'Settlement / Completion', timestamp: 'May 18, 2025 14:32:18', completed: true },
    ],
  },
  {
    id: 'ATT-20250518-0011',
    time: 'May 18, 2025 13:45:02',
    type: 'Ride Payment',
    userOrDriver: 'Rider: Adaeze O. / Driver: Chinedu E.',
    userType: 'Mixed',
    userName: 'Adaeze O.',
    driverName: 'Chinedu E.',
    userId: 'USR-002842',
    driverId: 'DRV-001201',
    amount: 2300,
    channel: 'Card (Flutterwave)',
    status: 'Success',
    finalState: 'Driver Paid',
    reference: 'tx_ref_1747559102',
    linkedRecords: 'RPY-0048123',
    flutterwaveTxId: 'flwtxn_1747559102441AB',
    walletImpact: '₦2,300.00 Split',
    notes: 'Ride ID: RID-99281, payment split to driver',
    lifecycle: [
      { name: 'Initiated', timestamp: 'May 18, 2025 13:45:02', completed: true },
      { name: 'Gateway Processing', timestamp: 'May 18, 2025 13:45:04', completed: true },
      { name: 'Confirmed', timestamp: 'May 18, 2025 13:45:08', completed: true },
      { name: 'Wallet Updated', timestamp: 'May 18, 2025 13:45:10', completed: true },
      { name: 'Settlement / Completion', timestamp: 'May 18, 2025 13:45:12', completed: true },
    ],
  },
  {
    id: 'ATT-20250518-0010',
    time: 'May 18, 2025 13:10:27',
    type: 'Penalty Charge',
    userOrDriver: 'Rider: John Doe',
    userType: 'Rider',
    userName: 'John Doe',
    userId: 'USR-004412',
    amount: 500,
    channel: 'Wallet',
    status: 'Success',
    finalState: 'Penalty Applied',
    reference: 'PEN-0007121',
    linkedRecords: 'PEN-0007121',
    notes: 'Cancellation fee for booking BK-88124',
    lifecycle: [
      { name: 'Initiated', timestamp: 'May 18, 2025 13:10:27', completed: true },
      { name: 'Gateway Processing', timestamp: 'May 18, 2025 13:10:27', completed: true },
      { name: 'Confirmed', timestamp: 'May 18, 2025 13:10:28', completed: true },
      { name: 'Wallet Updated', timestamp: 'May 18, 2025 13:10:29', completed: true },
      { name: 'Settlement / Completion', timestamp: 'May 18, 2025 13:10:30', completed: true },
    ],
  },
  {
    id: 'ATT-20250518-0009',
    time: 'May 18, 2025 12:40:55',
    type: 'Withdrawal',
    userOrDriver: 'Driver: Chinedu E.',
    userType: 'Driver',
    userName: 'Chinedu E.',
    driverId: 'DRV-001201',
    amount: 5000,
    channel: 'Bank Transfer',
    status: 'Success',
    finalState: 'Withdrawal Settled',
    reference: 'WD-0005321',
    linkedRecords: 'WD-0005321',
    notes: 'Payout to Access Bank **** 9012',
    lifecycle: [
      { name: 'Initiated', timestamp: 'May 18, 2025 12:40:55', completed: true },
      { name: 'Gateway Processing', timestamp: 'May 18, 2025 12:40:58', completed: true },
      { name: 'Confirmed', timestamp: 'May 18, 2025 12:41:15', completed: true },
      { name: 'Wallet Updated', timestamp: 'May 18, 2025 12:41:20', completed: true },
      { name: 'Settlement / Completion', timestamp: 'May 18, 2025 12:41:25', completed: true },
    ],
  },
  {
    id: 'ATT-20250518-0008',
    time: 'May 18, 2025 12:15:33',
    type: 'Withdrawal',
    userOrDriver: 'Driver: Amina K.',
    userType: 'Driver',
    userName: 'Amina K.',
    driverId: 'DRV-003321',
    amount: 6000,
    channel: 'Bank Transfer',
    status: 'Pending',
    finalState: 'Awaiting Confirmation',
    reference: 'WD-0005320',
    linkedRecords: 'WD-0005320',
    notes: 'Payout to GTBank **** 1123',
    lifecycle: [
      { name: 'Initiated', timestamp: 'May 18, 2025 12:15:33', completed: true },
      { name: 'Gateway Processing', timestamp: 'May 18, 2025 12:15:36', completed: true },
      { name: 'Confirmed', timestamp: 'May 18, 2025 12:15:40', completed: false },
      { name: 'Wallet Updated', timestamp: '-', completed: false },
      { name: 'Settlement / Completion', timestamp: '-', completed: false },
    ],
  },
  {
    id: 'ATT-20250518-0007',
    time: 'May 18, 2025 11:22:09',
    type: 'Deposit',
    userOrDriver: 'Babatunde M.',
    userType: 'Rider',
    userName: 'Babatunde M.',
    userId: 'USR-005612',
    amount: 3000,
    channel: 'Bank Transfer',
    status: 'Failed',
    finalState: 'Failed No Credit',
    reference: 'tx_ref_1747557729',
    linkedRecords: '—',
    notes: 'Bank transfer timed out at gateway',
    lifecycle: [
      { name: 'Initiated', timestamp: 'May 18, 2025 11:22:09', completed: true },
      { name: 'Gateway Processing', timestamp: 'May 18, 2025 11:22:15', completed: false },
      { name: 'Confirmed', timestamp: '-', completed: false },
      { name: 'Wallet Updated', timestamp: '-', completed: false },
      { name: 'Settlement / Completion', timestamp: '-', completed: false },
    ],
  },
  {
    id: 'ATT-20250518-0006',
    time: 'May 18, 2025 10:45:18',
    type: 'Ride Payment',
    userOrDriver: 'Rider: Maryam S. / Driver: Ibrahim Y.',
    userType: 'Mixed',
    userName: 'Maryam S.',
    driverName: 'Ibrahim Y.',
    userId: 'USR-004312',
    driverId: 'DRV-002241',
    amount: 1950,
    channel: 'USSD',
    status: 'Failed',
    finalState: 'Failed No Credit',
    reference: 'tx_ref_1747555518',
    linkedRecords: '—',
    notes: 'USSD session expired by user',
    lifecycle: [
      { name: 'Initiated', timestamp: 'May 18, 2025 10:45:18', completed: true },
      { name: 'Gateway Processing', timestamp: 'May 18, 2025 10:45:30', completed: false },
      { name: 'Confirmed', timestamp: '-', completed: false },
      { name: 'Wallet Updated', timestamp: '-', completed: false },
      { name: 'Settlement / Completion', timestamp: '-', completed: false },
    ],
  },
  {
    id: 'ATT-20250518-0005',
    time: 'May 18, 2025 09:58:03',
    type: 'Penalty Charge',
    userOrDriver: 'Rider: Peter O.',
    userType: 'Rider',
    userName: 'Peter O.',
    userId: 'USR-008123',
    amount: 200,
    channel: 'Wallet',
    status: 'Reversed',
    finalState: 'Reversed',
    reference: 'PEN-0007112',
    linkedRecords: 'PEN-0007112',
    notes: 'Penalty reversed due to driver issue',
    lifecycle: [
      { name: 'Initiated', timestamp: 'May 18, 2025 09:58:03', completed: true },
      { name: 'Gateway Processing', timestamp: 'May 18, 2025 09:58:03', completed: true },
      { name: 'Confirmed', timestamp: 'May 18, 2025 09:58:04', completed: true },
      { name: 'Wallet Updated', timestamp: 'May 18, 2025 09:58:05', completed: true },
      { name: 'Settlement / Completion', timestamp: 'May 18, 2025 09:58:08', completed: true },
    ],
  },
  {
    id: 'ATT-20250518-0004',
    time: 'May 18, 2025 09:12:47',
    type: 'Deposit',
    userOrDriver: 'Chiamaka N.',
    userType: 'Rider',
    userName: 'Chiamaka N.',
    userId: 'USR-007711',
    amount: 10000,
    channel: 'Card (Flutterwave)',
    status: 'Pending',
    finalState: 'Awaiting Confirmation',
    reference: 'tx_ref_1747552367',
    linkedRecords: '—',
    notes: 'Waiting for OTP confirmation',
    lifecycle: [
      { name: 'Initiated', timestamp: 'May 18, 2025 09:12:47', completed: true },
      { name: 'Gateway Processing', timestamp: 'May 18, 2025 09:12:50', completed: true },
      { name: 'Confirmed', timestamp: '-', completed: false },
      { name: 'Wallet Updated', timestamp: '-', completed: false },
      { name: 'Settlement / Completion', timestamp: '-', completed: false },
    ],
  },
  {
    id: 'ATT-20250518-0003',
    time: 'May 18, 2025 08:35:29',
    type: 'Withdrawal',
    userOrDriver: 'Driver: Samuel B.',
    userType: 'Driver',
    userName: 'Samuel B.',
    driverId: 'DRV-005531',
    amount: 4200,
    channel: 'Bank Transfer',
    status: 'Success',
    finalState: 'Withdrawal Settled',
    reference: 'WD-0005312',
    linkedRecords: 'WD-0005312',
    notes: 'Payout to Zenith Bank **** 4412',
    lifecycle: [
      { name: 'Initiated', timestamp: 'May 18, 2025 08:35:29', completed: true },
      { name: 'Gateway Processing', timestamp: 'May 18, 2025 08:35:32', completed: true },
      { name: 'Confirmed', timestamp: 'May 18, 2025 08:35:50', completed: true },
      { name: 'Wallet Updated', timestamp: 'May 18, 2025 08:35:55', completed: true },
      { name: 'Settlement / Completion', timestamp: 'May 18, 2025 08:36:00', completed: true },
    ],
  },
];

// Dynamically generate 90 additional records to fill up the table to 100 entries for pagination testing
const firstNames = ['Chinedu', 'Adaeze', 'Tunde', 'Amina', 'Babatunde', 'Maryam', 'Peter', 'Chiamaka', 'Samuel', 'Ibrahim', 'Oluwaseun', 'Chioma', 'Kelechi', 'Efe', 'Emeka', 'Yusuf', 'Fatima', 'Ngozi', 'Abiodun', 'Funmi'];
const lastNames = ['Eze', 'Okonkwo', 'Adebayo', 'Kanji', 'Mustapha', 'Sani', 'Ojo', 'Nwachukwu', 'Bello', 'Yusuf', 'Balogun', 'Okeke', 'Nnaji', 'Odeh', 'Obi', 'Garba', 'Aliyu', 'Okoro', 'Adeyemi', 'Olayemi'];
const channels = ['Card (Flutterwave)', 'Wallet', 'Bank Transfer', 'USSD'];
const statuses: AttemptStatus[] = ['Success', 'Pending', 'Failed', 'Reversed'];

const generateMockData = (): TransactionAttempt[] => {
  const list = [...mockAttempts];
  const baseTime = new Date('2025-05-18T08:00:00');

  for (let i = 13; i <= 100; i++) {
    const idNum = String(i).padStart(4, '0');
    const attemptId = `ATT-20250518-${idNum}`;
    
    // Decrement time for previous events
    baseTime.setMinutes(baseTime.getMinutes() - 15 - Math.floor(Math.random() * 20));
    const timeString = baseTime.toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false
    }).replace(',', '');

    const typeRand = Math.random();
    let type: AttemptType = 'Deposit';
    if (typeRand < 0.2) type = 'Deposit';
    else if (typeRand < 0.35) type = 'Wallet Credit';
    else if (typeRand < 0.6) type = 'Ride Payment';
    else if (typeRand < 0.7) type = 'Penalty Charge';
    else if (typeRand < 0.8) type = 'Driver Wallet';
    else if (typeRand < 0.95) type = 'Withdrawal';
    else type = 'Settlement';

    const status = statuses[Math.floor(Math.random() * statuses.length)];
    const channel = channels[Math.floor(Math.random() * channels.length)];
    const amount = Math.floor(Math.random() * 20 + 1) * 500; // 500 to 10000

    const rName = firstNames[Math.floor(Math.random() * firstNames.length)] + ' ' + lastNames[Math.floor(Math.random() * lastNames.length)].substring(0, 1) + '.';
    const dName = firstNames[Math.floor(Math.random() * firstNames.length)] + ' ' + lastNames[Math.floor(Math.random() * lastNames.length)];

    let userOrDriver = '';
    let userType: 'Rider' | 'Driver' | 'System' | 'Mixed' = 'Rider';
    if (type === 'Deposit' || type === 'Wallet Credit') {
      userOrDriver = rName;
      userType = 'Rider';
    } else if (type === 'Withdrawal') {
      userOrDriver = `Driver: ${dName}`;
      userType = 'Driver';
    } else if (type === 'Ride Payment') {
      userOrDriver = `Rider: ${rName} / Driver: ${dName}`;
      userType = 'Mixed';
    } else if (type === 'Penalty Charge') {
      userOrDriver = `Rider: ${rName}`;
      userType = 'Rider';
    } else {
      userOrDriver = 'System / Admin';
      userType = 'System';
    }

    let finalState = 'Completed';
    if (status === 'Success') {
      if (type === 'Deposit') finalState = 'Wallet Credited';
      else if (type === 'Ride Payment') finalState = 'Driver Paid';
      else if (type === 'Withdrawal') finalState = 'Withdrawal Settled';
      else if (type === 'Penalty Charge') finalState = 'Penalty Applied';
      else finalState = 'Completed';
    } else if (status === 'Pending') {
      finalState = 'Awaiting Confirmation';
    } else if (status === 'Failed') {
      finalState = 'Failed No Credit';
    } else {
      finalState = 'Reversed';
    }

    const refNum = 1747550000 + i * 27;
    const reference = type === 'Withdrawal' ? `WD-000${5300 - i}` : (type === 'Penalty Charge' ? `PEN-000${7100 - i}` : `tx_ref_${refNum}`);
    const linkedRecords = type === 'Deposit' ? `WLT-000${600 - i}` : (type === 'Withdrawal' ? reference : (type === 'Ride Payment' ? `RPY-0048${100 - i}` : '—'));

    list.push({
      id: attemptId,
      time: timeString,
      type,
      userOrDriver,
      userType,
      userName: rName,
      driverName: type === 'Ride Payment' || type === 'Withdrawal' ? dName : undefined,
      userId: `USR-00${9500 - i}`,
      driverId: type === 'Ride Payment' || type === 'Withdrawal' ? `DRV-00${2100 - i}` : undefined,
      amount,
      channel,
      status,
      finalState,
      reference,
      linkedRecords,
      flutterwaveTxId: status === 'Success' && type === 'Deposit' ? `flwtxn_${refNum}887QX` : undefined,
      walletImpact: status === 'Success' ? `₦${amount.toLocaleString()}.00` : undefined,
      notes: `Transaction for amount ₦${amount.toLocaleString()}`,
      lifecycle: [
        { name: 'Initiated', timestamp: timeString, completed: true },
        { name: 'Gateway Processing', timestamp: timeString, completed: status !== 'Failed' || Math.random() > 0.5 },
        { name: 'Confirmed', timestamp: timeString, completed: status === 'Success' || status === 'Reversed' },
        { name: 'Wallet Updated', timestamp: timeString, completed: status === 'Success' },
        { name: 'Settlement / Completion', timestamp: timeString, completed: status === 'Success' },
      ],
    });
  }

  return list;
};

export const allMockAttempts = generateMockData();

// Totals, flows, balances
export const mockInflowsTrend = { amount: 25430600, percent: 12.4, status: 'up' };
export const mockOutflowsTrend = { amount: 17892350, percent: 8.7, status: 'up' };

export const mockEndToEndFlow: EndToEndFlowStats[] = [
  { type: 'Deposit', count: 1243 },
  { type: 'Wallet Credit', count: 1201 },
  { type: 'Ride Payment', count: 3842 },
  { type: 'Penalty Charge', count: 412 },
  { type: 'Driver Wallet', count: 2103 },
  { type: 'Withdrawal', count: 1156 },
  { type: 'Settlement', count: 1098 },
];

export const mockReconciliation: ReconciliationStats = {
  date: 'May 18, 2025',
  successfulDeposits: { amount: 6250000, count: 128 },
  creditedWalletDeposits: { amount: 6150000, count: 124 },
  successfulWithdrawals: { amount: 9800000, count: 85 },
  settledWithdrawals: { amount: 9500000, count: 78 },
  mismatch: {
    detected: true,
    description: '2 successful deposits not yet credited',
    detailsLink: '#',
  },
};

export const mockBalancesCoverage: BalancesCoverageStats = {
  totalWalletBalances: 12845200,
  driverWalletBalances: 7210450,
  collectedFunds: 7538250,
  settlementBalance: 9862730,
  coverageRatio: 1.28,
  coverageStatus: 'Fully Covered',
  coverageDescription: 'Liabilities are 1.28x covered. Great job! Keep it up.',
};
