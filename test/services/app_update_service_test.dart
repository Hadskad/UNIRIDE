import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/services/app_update_service.dart';

void main() {
  test('returns notice when Android build is behind latest build', () async {
    final service = AppUpdateService(
      platform: TargetPlatform.android,
      configProvider: _FakeConfigProvider(
        const AppUpdateConfig(
          enabled: true,
          androidLatestBuildNumber: 103,
          iosLatestBuildNumber: 0,
          androidStoreUrl:
              'https://play.google.com/store/apps/details?id=com.neurax.uniride',
          iosStoreUrl: '',
          message: AppUpdateConfig.defaultMessage,
        ),
      ),
      packageInfoProvider: const _FakePackageInfoProvider('102'),
    );

    final notice = await service.checkForUpdate();

    expect(notice, isNotNull);
    expect(notice!.latestBuildNumber, 103);
    expect(notice.installedBuildNumber, 102);
    expect(notice.storeUri.host, 'play.google.com');
  });

  test('does not return notice when update notice is disabled', () async {
    final service = AppUpdateService(
      platform: TargetPlatform.android,
      configProvider: _FakeConfigProvider(
        const AppUpdateConfig(
          enabled: false,
          androidLatestBuildNumber: 103,
          iosLatestBuildNumber: 0,
          androidStoreUrl:
              'https://play.google.com/store/apps/details?id=com.neurax.uniride',
          iosStoreUrl: '',
          message: AppUpdateConfig.defaultMessage,
        ),
      ),
      packageInfoProvider: const _FakePackageInfoProvider('102'),
    );

    expect(await service.checkForUpdate(), isNull);
  });

  test('does not return notice when installed build is current', () async {
    final service = AppUpdateService(
      platform: TargetPlatform.android,
      configProvider: _FakeConfigProvider(
        const AppUpdateConfig(
          enabled: true,
          androidLatestBuildNumber: 102,
          iosLatestBuildNumber: 0,
          androidStoreUrl:
              'https://play.google.com/store/apps/details?id=com.neurax.uniride',
          iosStoreUrl: '',
          message: AppUpdateConfig.defaultMessage,
        ),
      ),
      packageInfoProvider: const _FakePackageInfoProvider('102'),
    );

    expect(await service.checkForUpdate(), isNull);
  });

  test('does not return notice when store URL is invalid', () async {
    final service = AppUpdateService(
      platform: TargetPlatform.iOS,
      configProvider: _FakeConfigProvider(
        const AppUpdateConfig(
          enabled: true,
          androidLatestBuildNumber: 0,
          iosLatestBuildNumber: 103,
          androidStoreUrl: '',
          iosStoreUrl: '',
          message: AppUpdateConfig.defaultMessage,
        ),
      ),
      packageInfoProvider: const _FakePackageInfoProvider('102'),
    );

    expect(await service.checkForUpdate(), isNull);
  });

  test('does not return notice on unsupported platforms', () async {
    final service = AppUpdateService(
      platform: TargetPlatform.windows,
      configProvider: _FakeConfigProvider(
        const AppUpdateConfig(
          enabled: true,
          androidLatestBuildNumber: 103,
          iosLatestBuildNumber: 103,
          androidStoreUrl:
              'https://play.google.com/store/apps/details?id=com.neurax.uniride',
          iosStoreUrl: 'https://apps.apple.com/app/id123456789',
          message: AppUpdateConfig.defaultMessage,
        ),
      ),
      packageInfoProvider: const _FakePackageInfoProvider('102'),
    );

    expect(await service.checkForUpdate(), isNull);
  });
}

class _FakeConfigProvider implements AppUpdateConfigProvider {
  const _FakeConfigProvider(this.config);

  final AppUpdateConfig config;

  @override
  Future<AppUpdateConfig> fetchConfig() async => config;
}

class _FakePackageInfoProvider implements AppPackageInfoProvider {
  const _FakePackageInfoProvider(this.buildNumber);

  final String buildNumber;

  @override
  Future<String> installedBuildNumber() async => buildNumber;
}
