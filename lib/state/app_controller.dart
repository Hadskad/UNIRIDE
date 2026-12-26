import 'package:flutter/foundation.dart';

import '../models/user_profile.dart';
import '../services/connectivity_service.dart';
import '../services/local_storage.dart';

enum UserType { student, rider }

class AppController extends ChangeNotifier {
  AppController({
    required LocalStorage storage,
    required ConnectivityService connectivity,
  }) : _storage = storage,
       _connectivity = connectivity {
    _connectivity.addListener(_onConnectivityChanged);
  }

  static const _keyUserType = 'app.userType';
  static const _keyProfile = 'app.profile';
  static const _keyDriverAvailability = 'app.driverAvailability';

  final LocalStorage _storage;
  final ConnectivityService _connectivity;

  UserType? _userType;
  UserProfile? _profile;
  bool _driverAvailable = true;

  UserType? get userType => _userType;
  UserProfile? get profile => _profile;
  bool get isOnline => _connectivity.isOnline;
  bool get driverAvailable => true;

  Future<void> init() async {
    final storedType = _storage.getString(_keyUserType);
    _userType = _parseUserType(storedType);

    final profileJson = _storage.getJsonMap(_keyProfile);
    if (profileJson != null) {
      _profile = UserProfile.fromJson(profileJson);
    }

    final storedAvailability = _storage.getString(_keyDriverAvailability);
    _driverAvailable = storedAvailability != 'false';
    if (!_driverAvailable) {
      _driverAvailable = true;
    }

    notifyListeners();
  }

  Future<void> setUserType(UserType type) async {
    _userType = type;
    await _storage.setString(_keyUserType, type.name);
    notifyListeners();
  }

  Future<void> setDriverAvailable(bool available) async {
    if (_driverAvailable && available) return;
    _driverAvailable = true;
    await _storage.setString(_keyDriverAvailability, 'true');
    notifyListeners();
  }

  Future<void> prepareDriverAvailability() =>
      _storage.setString(_keyDriverAvailability, 'true');

  Future<void> saveProfile({
    required String name,
    required String phone,
    String? id,
    String? plateNumber,
  }) async {
    final trimmedPlate = plateNumber?.trim();
    final next = UserProfile(
      id:
          id ??
          _profile?.id ??
          DateTime.now().microsecondsSinceEpoch.toString(),
      name: name.trim(),
      phone: phone.trim(),
      plateNumber: trimmedPlate == null || trimmedPlate.isEmpty
          ? null
          : trimmedPlate,
    );
    _profile = next;
    await _storage.setJsonMap(_keyProfile, next.toJson());
    notifyListeners();
  }

  Future<void> reset() async {
    _userType = null;
    _profile = null;
    _driverAvailable = true;
    await _storage.remove(_keyUserType);
    await _storage.remove(_keyProfile);
    await _storage.remove(_keyDriverAvailability);
    notifyListeners();
  }

  Future<void> hydrateFromRemote({
    required UserType type,
    required UserProfile profile,
  }) async {
    final sameType = _userType == type;
    final sameProfile =
        _profile?.id == profile.id &&
        _profile?.name == profile.name &&
        _profile?.phone == profile.phone &&
        _profile?.plateNumber == profile.plateNumber;
    if (sameType && sameProfile) return;

    _userType = type;
    _profile = profile;
    await _storage.setString(_keyUserType, type.name);
    await _storage.setJsonMap(_keyProfile, profile.toJson());
    notifyListeners();
  }

  void _onConnectivityChanged() {
    notifyListeners();
  }

  UserType? _parseUserType(String? raw) {
    if (raw == null) return null;
    return switch (raw) {
      'student' => UserType.student,
      'rider' => UserType.rider,
      _ => null,
    };
  }

  @override
  void dispose() {
    _connectivity.removeListener(_onConnectivityChanged);
    super.dispose();
  }
}
