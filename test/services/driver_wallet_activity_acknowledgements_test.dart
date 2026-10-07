import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:uniride/services/driver_wallet_activity_acknowledgements.dart';
import 'package:uniride/services/local_storage.dart';
import 'package:uniride/services/wallet_read_model_service.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('first authoritative activity snapshot is silently baselined', () async {
    SharedPreferences.setMockInitialValues({});
    final storage = await LocalStorage.create();
    final acknowledgements = DriverWalletActivityAcknowledgements(
      storage: storage,
    );
    addTearDown(acknowledgements.dispose);

    final cached = acknowledgements.evaluate(
      userId: 'driver_1',
      transactions: [_transaction('tx_1')],
      isServerConfirmed: false,
    );
    expect(cached.transactions, isEmpty);
    expect(cached.baselinedNow, isFalse);

    final confirmed = acknowledgements.evaluate(
      userId: 'driver_1',
      transactions: [_transaction('tx_1')],
      isServerConfirmed: true,
    );
    expect(confirmed.transactions, isEmpty);
    expect(confirmed.baselinedNow, isTrue);
    await Future<void>.delayed(Duration.zero);
    expect(
      storage.getJsonMap('driver_wallet_activity_ack_v1.driver_1'),
      containsPair('baselineEstablished', true),
    );
  });

  test(
    'trusted cached arrivals remain unread until explicitly acknowledged',
    () async {
      SharedPreferences.setMockInitialValues({
        'driver_wallet_activity_ack_v1.driver_1':
            '{"version":1,"baselineEstablished":true,"acknowledgedIds":["tx_1"]}',
      });
      final storage = await LocalStorage.create();
      final acknowledgements = DriverWalletActivityAcknowledgements(
        storage: storage,
      );
      addTearDown(acknowledgements.dispose);

      final evaluation = acknowledgements.evaluate(
        userId: 'driver_1',
        transactions: [_transaction('tx_2'), _transaction('tx_1')],
        isServerConfirmed: false,
      );
      expect(evaluation.transactions.map((item) => item.transactionId), [
        'tx_2',
      ]);

      acknowledgements.acknowledge('driver_1', evaluation.transactions);
      final statusOnlyUpdate = acknowledgements.evaluate(
        userId: 'driver_1',
        transactions: [_transaction('tx_2', status: 'successful')],
        isServerConfirmed: true,
      );
      expect(statusOnlyUpdate.transactions, isEmpty);
    },
  );

  test('acknowledgements are user scoped and bounded', () async {
    SharedPreferences.setMockInitialValues({});
    final storage = await LocalStorage.create();
    final acknowledgements = DriverWalletActivityAcknowledgements(
      storage: storage,
      maximumAcknowledgedIds: 2,
    );
    addTearDown(acknowledgements.dispose);

    acknowledgements.evaluate(
      userId: 'driver_1',
      transactions: const [],
      isServerConfirmed: true,
    );
    acknowledgements.acknowledge('driver_1', [
      _transaction('tx_1'),
      _transaction('tx_2'),
      _transaction('tx_3'),
    ]);
    acknowledgements.evaluate(
      userId: 'driver_2',
      transactions: const [],
      isServerConfirmed: true,
    );
    final otherUser = acknowledgements.evaluate(
      userId: 'driver_2',
      transactions: [_transaction('tx_3')],
      isServerConfirmed: false,
    );
    expect(otherUser.transactions, hasLength(1));
    await Future<void>.delayed(Duration.zero);
    final persisted = storage.getJsonMap(
      'driver_wallet_activity_ack_v1.driver_1',
    );
    expect(persisted?['acknowledgedIds'], ['tx_2', 'tx_3']);
  });
}

WalletTransactionReadModel _transaction(
  String id, {
  String status = 'pending',
}) => WalletTransactionReadModel(
  transactionId: id,
  kind: WalletTransactionKind.qrPaymentReceived,
  direction: WalletTransactionDirection.credit,
  amountNaira: 100,
  currency: 'NGN',
  status: status,
  createdAt: null,
);
