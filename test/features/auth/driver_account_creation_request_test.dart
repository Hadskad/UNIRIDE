import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/features/auth/auth_service.dart';

void main() {
  test('missing Driver request parses as null', () {
    expect(
      DriverAccountCreationRequest.fromFirestoreData(
        uid: 'driver_1',
        exists: false,
        data: null,
      ),
      isNull,
    );
  });

  test('pending and approved Driver request statuses parse safely', () {
    final pending = DriverAccountCreationRequest.fromFirestoreData(
      uid: 'driver_1',
      exists: true,
      data: const {'status': 'pending'},
    );
    final approved = DriverAccountCreationRequest.fromFirestoreData(
      uid: 'driver_1',
      exists: true,
      data: const {'status': 'approved'},
    );

    expect(pending?.status, DriverAccountCreationRequestStatus.pending);
    expect(approved?.status, DriverAccountCreationRequestStatus.approved);
  });

  test('unknown Driver request status fails closed', () {
    expect(
      () => DriverAccountCreationRequest.fromFirestoreData(
        uid: 'driver_1',
        exists: true,
        data: const {'status': 'rejected'},
      ),
      throwsStateError,
    );
  });
}
