import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:uniride/services/local_storage.dart';
import 'package:uniride/services/shared_scheduled_ride_onboarding_service.dart';

void main() {
  test('tracks shared scheduled ride onboarding completion', () async {
    SharedPreferences.setMockInitialValues({});
    final storage = await LocalStorage.create();
    final service = SharedScheduledRideOnboardingService(storage: storage);

    expect(service.hasCompleted, isFalse);

    await service.markCompleted();

    expect(service.hasCompleted, isTrue);
  });
}
