import Flutter
import UIKit

class SceneDelegate: FlutterSceneDelegate {
  override func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    // Queue a cold-start deposit callback before Flutter starts. This removes
    // the race between Dart requesting getInitialLink and scene connection.
    if let appDelegate = UIApplication.shared.delegate as? AppDelegate {
      for context in connectionOptions.urlContexts {
        appDelegate.captureInitialDepositDeepLink(context.url)
      }
    }

    // The superclass initializes Flutter and forwards all connection options,
    // including Firebase Auth reCAPTCHA callbacks, to registered plugins.
    super.scene(scene, willConnectTo: session, options: connectionOptions)
  }

  override func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
    // FlutterSceneDelegate forwards every URL to registered plugins. Firebase
    // Auth relies on this path for the iOS reCAPTCHA fallback callback.
    super.scene(scene, openURLContexts: URLContexts)

    guard let appDelegate = UIApplication.shared.delegate as? AppDelegate else {
      return
    }

    for context in URLContexts {
      appDelegate.handleDepositDeepLink(context.url)
    }
  }
}
