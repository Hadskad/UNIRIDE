import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/app/uniride_shell.dart';
import 'package:uniride/features/pay-receive/scan_to_pay/scan_to_pay_screen.dart';
import 'package:uniride/features/wallet/student_wallet_screen.dart';

void main() {
  test('wallet retry surfaces compile', () {
    expect(UnirideShell, isNotNull);
    expect(StudentWalletScreen, isNotNull);
    expect(ScanToPayScreen, isNotNull);
  });
}
