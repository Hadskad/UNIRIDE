import Flutter
import UIKit

@main
@objc class AppDelegate: FlutterAppDelegate {
  private var deepLinksChannel: FlutterMethodChannel?
  private var initialDeepLink: String?

  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    GeneratedPluginRegistrant.register(with: self)
    if let controller = window?.rootViewController as? FlutterViewController {
      let channel = FlutterMethodChannel(
        name: "com.neurax.uniride/deep_links",
        binaryMessenger: controller.binaryMessenger
      )
      channel.setMethodCallHandler { [weak self] call, result in
        switch call.method {
        case "getInitialLink":
          result(self?.initialDeepLink)
          self?.initialDeepLink = nil
        default:
          result(FlutterMethodNotImplemented)
        }
      }
      deepLinksChannel = channel
    }
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  override func application(
    _ app: UIApplication,
    open url: URL,
    options: [UIApplication.OpenURLOptionsKey : Any] = [:]
  ) -> Bool {
    guard isDepositDeepLink(url) else {
      return super.application(app, open: url, options: options)
    }

    let link = url.absoluteString
    if deepLinksChannel == nil {
      initialDeepLink = link
    } else {
      deepLinksChannel?.invokeMethod("onDeepLink", arguments: link)
    }
    return true
  }

  private func isDepositDeepLink(_ url: URL) -> Bool {
    return url.scheme == "uniride" && url.host == "deposit-result"
  }
}
