import Flutter
import UIKit

private let deepLinksChannelName = "com.neurax.uniride/deep_links"
private let notificationSettingsChannelName = "com.neurax.uniride/notification_settings"

@main
@objc class AppDelegate: FlutterAppDelegate, FlutterImplicitEngineDelegate {
  private var deepLinksChannel: FlutterMethodChannel?
  private var notificationSettingsChannel: FlutterMethodChannel?
  private var initialDeepLink: String?
  private var deepLinksReady = false

  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  func didInitializeImplicitFlutterEngine(_ engineBridge: FlutterImplicitEngineBridge) {
    GeneratedPluginRegistrant.register(with: engineBridge.pluginRegistry)
    configureChannels(binaryMessenger: engineBridge.applicationRegistrar.messenger())
  }

  private func configureChannels(binaryMessenger: FlutterBinaryMessenger) {
    deepLinksChannel?.setMethodCallHandler(nil)
    notificationSettingsChannel?.setMethodCallHandler(nil)
    deepLinksReady = false

    let deepLinksChannel = FlutterMethodChannel(
      name: deepLinksChannelName,
      binaryMessenger: binaryMessenger
    )
    deepLinksChannel.setMethodCallHandler { [weak self] call, result in
      guard let self else {
        result(nil)
        return
      }

      switch call.method {
      case "getInitialLink":
        let link = initialDeepLink
        initialDeepLink = nil
        deepLinksReady = true
        result(link)
      default:
        result(FlutterMethodNotImplemented)
      }
    }
    self.deepLinksChannel = deepLinksChannel

    let notificationSettingsChannel = FlutterMethodChannel(
      name: notificationSettingsChannelName,
      binaryMessenger: binaryMessenger
    )
    notificationSettingsChannel.setMethodCallHandler { call, result in
      switch call.method {
      case "openAppNotificationSettings":
        Self.openAppNotificationSettings(completion: result)
      default:
        result(FlutterMethodNotImplemented)
      }
    }
    self.notificationSettingsChannel = notificationSettingsChannel
  }

  @discardableResult
  func captureInitialDepositDeepLink(_ url: URL) -> Bool {
    guard Self.isDepositDeepLink(url) else {
      return false
    }

    initialDeepLink = url.absoluteString
    return true
  }

  @discardableResult
  func handleDepositDeepLink(_ url: URL) -> Bool {
    guard Self.isDepositDeepLink(url) else {
      return false
    }

    let link = url.absoluteString
    if !deepLinksReady || deepLinksChannel == nil {
      initialDeepLink = link
    } else {
      deepLinksChannel?.invokeMethod("onDeepLink", arguments: link)
    }
    return true
  }

  static func isDepositDeepLink(_ url: URL) -> Bool {
    return url.scheme?.lowercased() == "uniride" &&
      url.host?.lowercased() == "deposit-result"
  }

  private static func openAppNotificationSettings(completion: @escaping FlutterResult) {
    guard let url = URL(string: UIApplication.openSettingsURLString) else {
      completion(false)
      return
    }

    UIApplication.shared.open(url, options: [:]) { success in
      completion(success)
    }
  }
}
