import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/services/funding_resolution_notification.dart';

void main() {
  test('parses only supported terminal funding-review messages', () {
    final notification = FundingResolutionNotification.tryParse({
      'type': 'funding_review_resolution',
      'schemaVersion': '1',
      'intentId': 'fund_123',
      'depositId': 'deposit_123',
      'status': 'credited',
    });

    expect(notification?.intentId, 'fund_123');
    expect(notification?.status, 'CREDITED');
    expect(notification?.deduplicationKey, 'fund_123:CREDITED');
  });

  test('rejects malformed, future-schema, and non-terminal messages', () {
    expect(
      FundingResolutionNotification.tryParse({
        'type': 'funding_review_resolution',
        'schemaVersion': '2',
        'intentId': 'fund_123',
        'depositId': 'deposit_123',
        'status': 'CREDITED',
      }),
      isNull,
    );
    expect(
      FundingResolutionNotification.tryParse({
        'type': 'funding_review_resolution',
        'schemaVersion': '1',
        'intentId': 'fund_123',
        'depositId': 'deposit_123',
        'status': 'REVIEW_REQUIRED',
      }),
      isNull,
    );
    expect(
      FundingResolutionNotification.tryParse({
        'type': 'funding_review_resolution',
        'schemaVersion': '1',
        'intentId': '',
        'depositId': 'deposit_123',
        'status': 'FAILED',
      }),
      isNull,
    );
  });
}
