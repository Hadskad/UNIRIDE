import Flutter
import UIKit
import XCTest
@testable import Runner

class RunnerTests: XCTestCase {

  func testDepositDeepLinkRecognitionIsStrict() throws {
    XCTAssertTrue(
      AppDelegate.isDepositDeepLink(
        try XCTUnwrap(URL(string: "uniride://deposit-result?tx_ref=reference"))
      )
    )
    XCTAssertTrue(
      AppDelegate.isDepositDeepLink(
        try XCTUnwrap(URL(string: "UNIRIDE://DEPOSIT-RESULT?tx_ref=reference"))
      )
    )
    XCTAssertFalse(
      AppDelegate.isDepositDeepLink(
        try XCTUnwrap(URL(string: "uniride://unexpected?tx_ref=reference"))
      )
    )
    XCTAssertFalse(
      AppDelegate.isDepositDeepLink(
        try XCTUnwrap(URL(string: "https://deposit-result?tx_ref=reference"))
      )
    )
  }

  func testApplicationUsesSingleFlutterScene() throws {
    let manifest = try XCTUnwrap(
      Bundle.main.object(forInfoDictionaryKey: "UIApplicationSceneManifest")
        as? [String: Any]
    )
    XCTAssertEqual(manifest["UIApplicationSupportsMultipleScenes"] as? Bool, false)

    let configurations = try XCTUnwrap(
      manifest["UISceneConfigurations"] as? [String: Any]
    )
    let applicationScenes = try XCTUnwrap(
      configurations["UIWindowSceneSessionRoleApplication"]
        as? [[String: Any]]
    )
    let scene = try XCTUnwrap(applicationScenes.first)
    XCTAssertEqual(scene["UISceneClassName"] as? String, "UIWindowScene")
    XCTAssertEqual(scene["UISceneDelegateClassName"] as? String, "Runner.SceneDelegate")
    XCTAssertEqual(scene["UISceneStoryboardFile"] as? String, "Main")
  }

}
