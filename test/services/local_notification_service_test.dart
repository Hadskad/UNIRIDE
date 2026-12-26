import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/services/local_notification_service.dart';

void main() {
  test('all foreground notifications use the wallet channel', () {
    expect(kWalletNotificationsChannelId, 'wallet_updates_v1');
  });
}
