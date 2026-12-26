import 'local_storage.dart';

class OnboardingService {
  OnboardingService({required LocalStorage storage}) : _storage = storage;

  static const _completedKey = 'app_onboarding_completed_v1';

  final LocalStorage _storage;

  bool get hasCompleted => _storage.getString(_completedKey) == 'true';

  Future<void> markCompleted() async {
    await _storage.setString(_completedKey, 'true');
  }
}
