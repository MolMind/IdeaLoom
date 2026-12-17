#if canImport(Sparkle)
import AppKit
import Sparkle

enum Updates {
  static var controller: SPUStandardUpdaterController?
  static func start() {
    guard MaintenanceService.installed,
      let feed = Bundle.main.object(forInfoDictionaryKey: "SUFeedURL") as? String,
      URL(string: feed)?.scheme == "https",
      let key = Bundle.main.object(forInfoDictionaryKey: "SUPublicEDKey") as? String,
      Data(base64Encoded: key)?.count == 32 else { return }
    controller = SPUStandardUpdaterController(
      startingUpdater: true, updaterDelegate: nil, userDriverDelegate: nil)
  }
}
#endif
