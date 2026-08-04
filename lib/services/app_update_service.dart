import 'package:firebase_remote_config/firebase_remote_config.dart';
import 'package:flutter/foundation.dart';
import 'package:package_info_plus/package_info_plus.dart';

class AppUpdateNotice {
  const AppUpdateNotice({
    required this.message,
    required this.storeUri,
    required this.installedBuildNumber,
    required this.latestBuildNumber,
  });

  final String message;
  final Uri storeUri;
  final int installedBuildNumber;
  final int latestBuildNumber;
}

class AppUpdateConfig {
  const AppUpdateConfig({
    required this.enabled,
    required this.androidLatestBuildNumber,
    required this.iosLatestBuildNumber,
    required this.androidStoreUrl,
    required this.iosStoreUrl,
    required this.message,
  });

  static const defaultMessage =
      'Please update DigiCamp, to get access to any new feature and latest improvement.';

  final bool enabled;
  final int androidLatestBuildNumber;
  final int iosLatestBuildNumber;
  final String androidStoreUrl;
  final String iosStoreUrl;
  final String message;

  static const defaults = AppUpdateConfig(
    enabled: false,
    androidLatestBuildNumber: 0,
    iosLatestBuildNumber: 0,
    androidStoreUrl:
        'https://play.google.com/store/apps/details?id=com.neurax.uniride',
    iosStoreUrl: '',
    message: defaultMessage,
  );
}

abstract class AppUpdateConfigProvider {
  Future<AppUpdateConfig> fetchConfig();
}

abstract class AppPackageInfoProvider {
  Future<String> installedBuildNumber();
}

class PackageInfoAppPackageInfoProvider implements AppPackageInfoProvider {
  const PackageInfoAppPackageInfoProvider();

  @override
  Future<String> installedBuildNumber() async {
    final info = await PackageInfo.fromPlatform();
    return info.buildNumber;
  }
}

class FirebaseRemoteConfigAppUpdateConfigProvider
    implements AppUpdateConfigProvider {
  FirebaseRemoteConfigAppUpdateConfigProvider({
    FirebaseRemoteConfig? remoteConfig,
  }) : _remoteConfig = remoteConfig ?? FirebaseRemoteConfig.instance;

  final FirebaseRemoteConfig _remoteConfig;

  static const _enabledKey = 'update_notice_enabled';
  static const _androidLatestBuildNumberKey = 'android_latest_build_number';
  static const _iosLatestBuildNumberKey = 'ios_latest_build_number';
  static const _androidStoreUrlKey = 'android_store_url';
  static const _iosStoreUrlKey = 'ios_store_url';
  static const _messageKey = 'update_notice_message';

  @override
  Future<AppUpdateConfig> fetchConfig() async {
    await _remoteConfig.setConfigSettings(
      RemoteConfigSettings(
        fetchTimeout: const Duration(seconds: 4),
        minimumFetchInterval: const Duration(hours: 12),
      ),
    );
    await _remoteConfig.setDefaults({
      _enabledKey: AppUpdateConfig.defaults.enabled,
      _androidLatestBuildNumberKey:
          AppUpdateConfig.defaults.androidLatestBuildNumber,
      _iosLatestBuildNumberKey: AppUpdateConfig.defaults.iosLatestBuildNumber,
      _androidStoreUrlKey: AppUpdateConfig.defaults.androidStoreUrl,
      _iosStoreUrlKey: AppUpdateConfig.defaults.iosStoreUrl,
      _messageKey: AppUpdateConfig.defaults.message,
    });

    try {
      await _remoteConfig.fetchAndActivate();
    } catch (error) {
      debugPrint('[AppUpdate] Remote Config fetch failed: $error');
    }

    return AppUpdateConfig(
      enabled: _remoteConfig.getBool(_enabledKey),
      androidLatestBuildNumber: _remoteConfig.getInt(
        _androidLatestBuildNumberKey,
      ),
      iosLatestBuildNumber: _remoteConfig.getInt(_iosLatestBuildNumberKey),
      androidStoreUrl: _remoteConfig.getString(_androidStoreUrlKey),
      iosStoreUrl: _remoteConfig.getString(_iosStoreUrlKey),
      message: _remoteConfig.getString(_messageKey).trim().isEmpty
          ? AppUpdateConfig.defaults.message
          : _remoteConfig.getString(_messageKey).trim(),
    );
  }
}

class AppUpdateService {
  AppUpdateService({
    AppUpdateConfigProvider? configProvider,
    AppPackageInfoProvider? packageInfoProvider,
    TargetPlatform? platform,
  }) : _configProvider =
           configProvider ?? FirebaseRemoteConfigAppUpdateConfigProvider(),
       _packageInfoProvider =
           packageInfoProvider ?? const PackageInfoAppPackageInfoProvider(),
       _platform = platform;

  final AppUpdateConfigProvider _configProvider;
  final AppPackageInfoProvider _packageInfoProvider;
  final TargetPlatform? _platform;

  Future<AppUpdateNotice?> checkForUpdate() async {
    final platform = _platform ?? defaultTargetPlatform;
    if (platform != TargetPlatform.android && platform != TargetPlatform.iOS) {
      return null;
    }

    final config = await _configProvider.fetchConfig();
    if (!config.enabled) return null;

    final installedBuildNumber = int.tryParse(
      await _packageInfoProvider.installedBuildNumber(),
    );
    if (installedBuildNumber == null) return null;

    final latestBuildNumber = switch (platform) {
      TargetPlatform.android => config.androidLatestBuildNumber,
      TargetPlatform.iOS => config.iosLatestBuildNumber,
      _ => 0,
    };
    if (latestBuildNumber <= installedBuildNumber) return null;

    final rawStoreUrl = switch (platform) {
      TargetPlatform.android => config.androidStoreUrl,
      TargetPlatform.iOS => config.iosStoreUrl,
      _ => '',
    };
    final storeUri = Uri.tryParse(rawStoreUrl.trim());
    if (storeUri == null || !storeUri.hasScheme) return null;

    return AppUpdateNotice(
      message: config.message,
      storeUri: storeUri,
      installedBuildNumber: installedBuildNumber,
      latestBuildNumber: latestBuildNumber,
    );
  }
}
