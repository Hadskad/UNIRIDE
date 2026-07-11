import 'local_storage.dart';

class SharedScheduledRideOnboardingService {
  SharedScheduledRideOnboardingService({required LocalStorage storage})
    : _storage = storage;

  static const _completedKey = 'shared_scheduled_ride_onboarding_completed_v1';

  final LocalStorage _storage;

  bool get hasCompleted => _storage.getString(_completedKey) == 'true';

  Future<void> markCompleted() async {
    await _storage.setString(_completedKey, 'true');
  }
}
