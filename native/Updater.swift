import AppKit
import CryptoKit
import Foundation

enum UpdatePhase: String, Encodable, Equatable {
  case idle
  case checking
  case upToDate
  case available
  case downloading
  case installing
  case ready
  case error
}

struct UpdateState: Equatable, Encodable {
  var currentVersion: String
  var latestVersion: String? = nil
  var releaseNotes: String = ""
  var releaseURL: String? = nil
  var downloadURL: String? = nil
  var expectedSha256: String? = nil
  var assetSizeBytes: Int64 = 0
  var phase: UpdatePhase = .idle
  var downloadPct: Double = 0.0
  var downloadedBytes: Int64 = 0
  var totalBytes: Int64 = 0
  var autoUpdate: Bool = true
  var errorMessage: String? = nil

  var hasActionableUpdate: Bool {
    phase == .available || phase == .downloading || phase == .installing || phase == .ready
  }
}

struct StagedUpdate: Equatable {
  let version: String
  let appTarget: URL
  let stagedNew: URL
  let dmgURL: URL
}

/// Self-contained GitHub Releases OTA updater for Latent Chat, Latent Scenes, and Latent Agent.
/// Checks `latentmode/apps` releases, downloads the matching signed & notarized arm64 DMG with
/// live progress, verifies SHA-256 + Apple Developer ID Team ID + CFBundleIdentifier, stages via
/// `ditto`, and swaps atomically on restart or quit.
enum LatentUpdater {
  static let repoSlug = "latentmode/apps"
  static let expectedTeamID = "XVXDN6C6W5"
  static let latestReleaseEndpoint = "https://api.github.com/repos/\(repoSlug)/releases/latest"
  static let autoUpdateDefaultsKey = "LatentAutoUpdate"

  struct AppIdentity {
    let surface: String
    let slug: String
    let appName: String
    let bundleID: String

    static func forSurface(_ surface: String) -> AppIdentity {
      switch surface {
      case "chat":
        return AppIdentity(
          surface: "chat", slug: "LatentChat", appName: "Latent Chat.app",
          bundleID: "dev.latentmode.chat")
      case "scenes":
        return AppIdentity(
          surface: "scenes", slug: "LatentScenes", appName: "Latent Scenes.app",
          bundleID: "dev.latentmode.scenes")
      default:
        return AppIdentity(
          surface: "agent", slug: "LatentAgent", appName: "Latent Agent.app",
          bundleID: "dev.latentmode.agent")
      }
    }
  }

  static func resolveCurrentVersion() -> String {
    if let v = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String,
      !v.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    {
      return v.trimmingCharacters(in: .whitespacesAndNewlines)
    }
    return "0.0.0"
  }

  static func loadAutoUpdatePreference() -> Bool {
    if UserDefaults.standard.object(forKey: autoUpdateDefaultsKey) == nil {
      return true
    }
    return UserDefaults.standard.bool(forKey: autoUpdateDefaultsKey)
  }

  static func saveAutoUpdatePreference(_ enabled: Bool) {
    UserDefaults.standard.set(enabled, forKey: autoUpdateDefaultsKey)
  }

  /// Semver comparison (`"0.1.16"` > `"0.1.15"`, `"v0.10.0"` > `"0.9.9"`, `"0.1.16"` > `"0.1.16-rc.1"`).
  static func isVersion(_ candidate: String, newerThan current: String) -> Bool {
    func parse(_ raw: String) -> (nums: [Int], hasPrerelease: Bool) {
      let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        .trimmingCharacters(in: CharacterSet(charactersIn: "vV"))
      let parts = trimmed.split(separator: "-", maxSplits: 1)
      let core = String(parts.first ?? "")
      let nums = core.split(separator: ".").map { Int($0) ?? 0 }
      return (nums, parts.count > 1)
    }
    let a = parse(candidate)
    let b = parse(current)
    let count = max(a.nums.count, b.nums.count)
    for i in 0..<count {
      let av = i < a.nums.count ? a.nums[i] : 0
      let bv = i < b.nums.count ? b.nums[i] : 0
      if av != bv { return av > bv }
    }
    return !a.hasPrerelease && b.hasPrerelease
  }

  /// Parse `SHA256SUMS` lines (`<64-hex>  <filename>`) for a specific asset filename.
  static func parseSha256Sums(_ text: String, filename: String) -> String? {
    let target = filename.lowercased()
    for rawLine in text.split(whereSeparator: \.isNewline) {
      let line = rawLine.trimmingCharacters(in: .whitespaces)
      let parts = line.split(maxSplits: 1, whereSeparator: \.isWhitespace)
      guard parts.count == 2 else { continue }
      let digest = String(parts[0]).lowercased()
      let file = String(parts[1]).trimmingCharacters(in: .whitespaces)
        .trimmingCharacters(in: CharacterSet(charactersIn: "*"))
        .lowercased()
      if file == target, digest.range(of: "^[0-9a-f]{64}$", options: .regularExpression) != nil {
        return digest
      }
    }
    return nil
  }

  struct ReleaseInfo: Equatable {
    let version: String
    let notes: String
    let htmlURL: String
    let dmgURL: String
    let dmgName: String
    let dmgSize: Int64
    let sha256: String?
    let sha256SumsURL: String?
  }

  /// Select the matching DMG asset for `identity` from a GitHub release `assets` array.
  static func selectAsset(
    from assets: [[String: Any]], for identity: AppIdentity
  ) -> (name: String, url: String, size: Int64, sha256: String?, sumsURL: String?)? {
    let prefix = identity.slug.lowercased() + "-"
    let dmg =
      assets.first { a in
        let name = (a["name"] as? String)?.lowercased() ?? ""
        return name.hasPrefix(prefix) && name.hasSuffix(".dmg") && name.contains("arm64")
      }
      ?? assets.first { a in
        let name = (a["name"] as? String)?.lowercased() ?? ""
        return name.hasPrefix(prefix) && name.hasSuffix(".dmg")
      }
    guard let dmg,
      let name = dmg["name"] as? String,
      let dlURL = dmg["browser_download_url"] as? String
    else { return nil }
    let size = (dmg["size"] as? NSNumber)?.int64Value ?? 0
    var sha: String? = nil
    if let rawDigest = dmg["digest"] as? String {
      let cleaned =
        rawDigest.hasPrefix("sha256:")
        ? String(rawDigest.dropFirst("sha256:".count)).lowercased() : rawDigest.lowercased()
      if cleaned.range(of: "^[0-9a-f]{64}$", options: .regularExpression) != nil {
        sha = cleaned
      }
    }
    let sumsURL = assets.first { a in
      ((a["name"] as? String)?.uppercased() ?? "") == "SHA256SUMS"
    }?["browser_download_url"] as? String
    return (name: name, url: dlURL, size: size, sha256: sha, sumsURL: sumsURL)
  }

  static func fetchLatestRelease(for identity: AppIdentity) async throws -> ReleaseInfo {
    guard let url = URL(string: latestReleaseEndpoint) else {
      throw UpdaterError.message("Invalid update URL")
    }
    var req = URLRequest(url: url)
    req.timeoutInterval = 15
    req.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
    req.setValue("\(identity.slug)-macOS", forHTTPHeaderField: "User-Agent")

    let (data, resp) = try await URLSession.shared.data(for: req)
    guard let http = resp as? HTTPURLResponse else {
      throw UpdaterError.message("Unexpected network response")
    }
    guard http.statusCode == 200 else {
      throw UpdaterError.message("GitHub returned HTTP \(http.statusCode)")
    }
    guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any],
      let tag = obj["tag_name"] as? String
    else {
      throw UpdaterError.message("Invalid release metadata")
    }
    let version = tag.trimmingCharacters(in: CharacterSet(charactersIn: "vV"))
    let notes = (obj["body"] as? String) ?? ""
    let htmlURL =
      (obj["html_url"] as? String) ?? "https://github.com/\(repoSlug)/releases/tag/\(tag)"
    let assets = (obj["assets"] as? [[String: Any]]) ?? []

    guard let picked = selectAsset(from: assets, for: identity) else {
      throw UpdaterError.message("Release v\(version) has no \(identity.slug) macOS DMG yet")
    }
    var sha = picked.sha256
    if sha == nil, let sumsRaw = picked.sumsURL, let sumsURL = URL(string: sumsRaw) {
      var sumsReq = URLRequest(url: sumsURL)
      sumsReq.timeoutInterval = 12
      sumsReq.setValue("\(identity.slug)-macOS", forHTTPHeaderField: "User-Agent")
      if let (sumsData, sumsResp) = try? await URLSession.shared.data(for: sumsReq),
        (sumsResp as? HTTPURLResponse)?.statusCode == 200,
        let sumsText = String(data: sumsData, encoding: .utf8)
      {
        sha = parseSha256Sums(sumsText, filename: picked.name)
      }
    }
    return ReleaseInfo(
      version: version,
      notes: notes,
      htmlURL: htmlURL,
      dmgURL: picked.url,
      dmgName: picked.name,
      dmgSize: picked.size,
      sha256: sha,
      sha256SumsURL: picked.sumsURL
    )
  }

  static func sha256Hex(of fileURL: URL) throws -> String {
    let fh = try FileHandle(forReadingFrom: fileURL)
    defer { try? fh.close() }
    var hasher = SHA256()
    while true {
      let chunk = try fh.read(upToCount: 1_048_576) ?? Data()
      if chunk.isEmpty { break }
      hasher.update(data: chunk)
    }
    return hasher.finalize().map { String(format: "%02x", $0) }.joined()
  }

  @discardableResult
  static func runTool(_ executable: String, _ args: [String]) throws -> (
    status: Int32, output: String
  ) {
    let proc = Process()
    proc.executableURL = URL(fileURLWithPath: executable)
    proc.arguments = args
    let pipe = Pipe()
    proc.standardOutput = pipe
    proc.standardError = pipe
    try proc.run()
    let outData = pipe.fileHandleForReading.readDataToEndOfFile()
    proc.waitUntilExit()
    let out = String(data: outData, encoding: .utf8) ?? ""
    return (proc.terminationStatus, out)
  }

  /// Verify bundle ID, code signature, and Developer ID Team ID on the downloaded app bundle.
  static func verifySignedApp(
    _ appURL: URL, identity: AppIdentity, requireDeveloperTeam: Bool
  ) throws {
    let plistURL = appURL.appendingPathComponent("Contents/Info.plist")
    guard let plistData = try? Data(contentsOf: plistURL),
      let plist = try? PropertyListSerialization.propertyList(from: plistData, format: nil)
        as? [String: Any],
      let bundleID = plist["CFBundleIdentifier"] as? String,
      bundleID == identity.bundleID
    else {
      throw UpdaterError.message("Downloaded app bundle identifier mismatch")
    }
    let verify = try runTool("/usr/bin/codesign", ["--verify", "--deep", "--strict", appURL.path])
    guard verify.status == 0 else {
      throw UpdaterError.message("Downloaded app failed code signature check")
    }
    if requireDeveloperTeam {
      let info = try runTool("/usr/bin/codesign", ["-dvv", appURL.path])
      guard info.output.contains("TeamIdentifier=\(expectedTeamID)") else {
        throw UpdaterError.message("Downloaded app Team ID mismatch — aborting update")
      }
    }
  }

  static func currentBundleHasDeveloperTeam() -> Bool {
    let bundleURL = Bundle.main.bundleURL
    guard bundleURL.pathExtension == "app" else { return false }
    guard let info = try? runTool("/usr/bin/codesign", ["-dvv", bundleURL.path]) else {
      return false
    }
    return info.output.contains("TeamIdentifier=\(expectedTeamID)")
  }

  /// Mount DMG, verify SHA-256 + code signature + bundle ID, stage via `ditto`, and unmount.
  /// Returns nil when not running from a writable `.app` bundle (caller opens DMG in Finder).
  static func stageUpdate(
    from dmgURL: URL,
    version: String,
    identity: AppIdentity,
    expectedSha256: String?
  ) throws -> StagedUpdate? {
    if let expected = expectedSha256?.lowercased(), !expected.isEmpty {
      let actual = try sha256Hex(of: dmgURL)
      guard actual == expected else {
        throw UpdaterError.message("Checksum mismatch on downloaded DMG")
      }
    }

    let fm = FileManager.default
    let mountDir = fm.temporaryDirectory.appendingPathComponent(
      "latent-update-mount-\(UUID().uuidString)", isDirectory: true)
    try fm.createDirectory(at: mountDir, withIntermediateDirectories: true)

    let attach = try runTool(
      "/usr/bin/hdiutil",
      [
        "attach", "-nobrowse", "-readonly", "-noautoopen",
        "-mountpoint", mountDir.path, dmgURL.path,
      ])
    guard attach.status == 0 else {
      try? fm.removeItem(at: mountDir)
      throw UpdaterError.message("Could not mount downloaded DMG")
    }

    defer {
      _ = try? runTool("/usr/bin/hdiutil", ["detach", mountDir.path, "-quiet"])
      try? fm.removeItem(at: mountDir)
    }

    let mountedApp = mountDir.appendingPathComponent(identity.appName, isDirectory: true)
    guard fm.fileExists(atPath: mountedApp.path) else {
      throw UpdaterError.message("\(identity.appName) not found inside DMG")
    }

    let requireTeam = currentBundleHasDeveloperTeam()
    try verifySignedApp(mountedApp, identity: identity, requireDeveloperTeam: requireTeam)

    let currentApp = Bundle.main.bundleURL
    guard currentApp.pathExtension == "app" else { return nil }
    let parentDir = currentApp.deletingLastPathComponent()
    guard fm.isWritableFile(atPath: parentDir.path) else { return nil }

    let stagedNew = parentDir.appendingPathComponent(
      ".latent-stage-\(identity.surface)-\(UUID().uuidString)", isDirectory: true)
    let copyRes = try runTool("/usr/bin/ditto", [mountedApp.path, stagedNew.path])
    guard copyRes.status == 0 else {
      try? fm.removeItem(at: stagedNew)
      throw UpdaterError.message("Failed to stage updated \(identity.appName)")
    }
    return StagedUpdate(
      version: version, appTarget: currentApp, stagedNew: stagedNew, dmgURL: dmgURL)
  }

  /// Remove leftover staging directories from interrupted updates.
  static func cleanupStaleStages(identity: AppIdentity) {
    let fm = FileManager.default
    let currentApp = Bundle.main.bundleURL
    guard currentApp.pathExtension == "app" else { return }
    let parentDir = currentApp.deletingLastPathComponent()
    let prefix = ".latent-stage-\(identity.surface)-"
    if let entries = try? fm.contentsOfDirectory(
      at: parentDir, includingPropertiesForKeys: nil, options: [])
    {
      for url in entries where url.lastPathComponent.hasPrefix(prefix) {
        try? fm.removeItem(at: url)
      }
    }
  }

  /// Spawn a detached helper that waits for this PID to exit, swaps the bundle atomically,
  /// stops any stale LatentRunner owned by the replaced bundle (or when no other Latent app is open),
  /// cleans up the DMG, and optionally relaunches the updated app.
  static func launchSwap(staged: StagedUpdate, relaunch: Bool) throws {
    let pid = ProcessInfo.processInfo.processIdentifier
    let script = """
      OLD_PID="$1"
      APP_PATH="$2"
      NEW_PATH="$3"
      DMG_PATH="$4"
      RELAUNCH="$5"
      BACKUP_PATH="${NEW_PATH}.old"
      i=0
      while kill -0 "$OLD_PID" 2>/dev/null && [ $i -lt 50 ]; do
        sleep 0.2
        i=$((i + 1))
      done
      rm -rf "$BACKUP_PATH"
      if mv "$APP_PATH" "$BACKUP_PATH"; then
        if mv "$NEW_PATH" "$APP_PATH"; then
          rm -rf "$BACKUP_PATH"
        else
          mv "$BACKUP_PATH" "$APP_PATH"
        fi
      fi
      RUNNER_BIN="$APP_PATH/Contents/MacOS/LatentRunner"
      RUNNER_PIDS="$(pgrep -f "$RUNNER_BIN" 2>/dev/null || true)"
      if [ -n "$RUNNER_PIDS" ]; then
        kill $RUNNER_PIDS 2>/dev/null || true
      elif ! pgrep -x "Latent Chat" >/dev/null 2>&1 && ! pgrep -x "Latent Scenes" >/dev/null 2>&1 && ! pgrep -x "Latent Agent" >/dev/null 2>&1; then
        pkill -x LatentRunner 2>/dev/null || true
      fi
      sleep 0.25
      rm -f "$DMG_PATH"
      if [ "$RELAUNCH" = "1" ]; then
        open -n "$APP_PATH"
      fi
      """
    let proc = Process()
    proc.executableURL = URL(fileURLWithPath: "/bin/sh")
    proc.arguments = [
      "-c", script, "latent-ota", "\(pid)", staged.appTarget.path, staged.stagedNew.path,
      staged.dmgURL.path, relaunch ? "1" : "0",
    ]
    proc.standardInput = FileHandle.nullDevice
    proc.standardOutput = FileHandle.nullDevice
    proc.standardError = FileHandle.nullDevice
    try proc.run()
  }

  enum UpdaterError: LocalizedError {
    case message(String)
    var errorDescription: String? {
      switch self {
      case .message(let m): return m
      }
    }
  }
}

/// Bridges URLSessionDownloadDelegate callbacks into async progress updates.
final class UpdateDownloadDelegate: NSObject, URLSessionDownloadDelegate, @unchecked Sendable {
  private let onProgress: @Sendable (Int64, Int64) -> Void
  private var continuation: CheckedContinuation<URL, Error>?
  private let destinationURL: URL

  init(destinationURL: URL, onProgress: @escaping @Sendable (Int64, Int64) -> Void) {
    self.destinationURL = destinationURL
    self.onProgress = onProgress
  }

  func download(from url: URL) async throws -> URL {
    try await withCheckedThrowingContinuation { cont in
      self.continuation = cont
      let cfg = URLSessionConfiguration.ephemeral
      cfg.timeoutIntervalForRequest = 30
      cfg.timeoutIntervalForResource = 900
      let session = URLSession(configuration: cfg, delegate: self, delegateQueue: nil)
      let task = session.downloadTask(with: url)
      task.resume()
      session.finishTasksAndInvalidate()
    }
  }

  func urlSession(
    _ session: URLSession,
    downloadTask: URLSessionDownloadTask,
    didWriteData bytesWritten: Int64,
    totalBytesWritten: Int64,
    totalBytesExpectedToWrite: Int64
  ) {
    onProgress(totalBytesWritten, totalBytesExpectedToWrite)
  }

  func urlSession(
    _ session: URLSession,
    downloadTask: URLSessionDownloadTask,
    didFinishDownloadingTo location: URL
  ) {
    do {
      let fm = FileManager.default
      try fm.createDirectory(
        at: destinationURL.deletingLastPathComponent(), withIntermediateDirectories: true)
      if fm.fileExists(atPath: destinationURL.path) {
        try fm.removeItem(at: destinationURL)
      }
      try fm.moveItem(at: location, to: destinationURL)
      continuation?.resume(returning: destinationURL)
      continuation = nil
    } catch {
      continuation?.resume(throwing: error)
      continuation = nil
    }
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    if let error {
      continuation?.resume(throwing: error)
      continuation = nil
    }
  }
}

/// Coordinates periodic background checks, optional auto-download/staging, and user-initiated installs.
@MainActor final class UpdateController {
  private let identity: LatentUpdater.AppIdentity
  private(set) var state: UpdateState
  private var staged: StagedUpdate?
  private var timerTask: Task<Void, Never>?
  private var lastProgressEmit: ContinuousClock.Instant?
  private var swappedOnExit = false

  var onChange: ((UpdateState) -> Void)?
  var onNotice: ((String) -> Void)?

  init(surface: String) {
    self.identity = LatentUpdater.AppIdentity.forSurface(surface)
    self.state = UpdateState(
      currentVersion: LatentUpdater.resolveCurrentVersion(),
      autoUpdate: LatentUpdater.loadAutoUpdatePreference()
    )
    LatentUpdater.cleanupStaleStages(identity: identity)
  }

  func start() {
    timerTask?.cancel()
    timerTask = Task { [weak self] in
      try? await Task.sleep(for: .seconds(4))
      while !Task.isCancelled {
        self?.checkForUpdates(userInitiated: false)
        try? await Task.sleep(for: .seconds(4 * 60 * 60))
      }
    }
  }

  func setAutoUpdate(_ enabled: Bool) {
    LatentUpdater.saveAutoUpdatePreference(enabled)
    state.autoUpdate = enabled
    emit()
    if enabled && state.phase == .available {
      downloadAndStage(relaunchWhenReady: false)
    }
  }

  func checkForUpdates(userInitiated: Bool) {
    guard state.phase != .checking,
      state.phase != .downloading,
      state.phase != .installing
    else { return }
    if state.phase == .ready, let latest = state.latestVersion {
      if userInitiated {
        onNotice?("\(identity.appName.replacingOccurrences(of: ".app", with: "")) v\(latest) is ready to install")
      }
      emit()
      return
    }
    if userInitiated {
      state.phase = .checking
      state.errorMessage = nil
      emit()
    }
    let current = state.currentVersion
    let identity = self.identity
    Task { [weak self] in
      do {
        let info = try await LatentUpdater.fetchLatestRelease(for: identity)
        guard let self else { return }
        if LatentUpdater.isVersion(info.version, newerThan: current) {
          self.state.latestVersion = info.version
          self.state.releaseNotes = info.notes
          self.state.releaseURL = info.htmlURL
          self.state.downloadURL = info.dmgURL
          self.state.expectedSha256 = info.sha256
          self.state.assetSizeBytes = info.dmgSize
          self.state.phase = .available
          self.state.errorMessage = nil
          self.emit()
          if userInitiated {
            self.onNotice?(
              "\(identity.appName.replacingOccurrences(of: ".app", with: "")) v\(info.version) is available"
            )
          }
          if self.state.autoUpdate {
            self.downloadAndStage(relaunchWhenReady: false)
          }
        } else {
          self.state.latestVersion = info.version
          self.state.releaseURL = info.htmlURL
          self.state.phase = .upToDate
          self.state.errorMessage = nil
          self.emit()
          if userInitiated {
            self.onNotice?(
              "\(identity.appName.replacingOccurrences(of: ".app", with: "")) v\(current) is up to date"
            )
          }
        }
      } catch {
        guard let self else { return }
        if userInitiated {
          self.state.phase = .error
          self.state.errorMessage = error.localizedDescription
          self.emit()
          self.onNotice?("Update check failed")
        }
      }
    }
  }

  func installOrRestart() {
    if state.phase == .ready, let staged {
      applyStagedAndRestart(staged)
      return
    }
    guard state.phase == .available || state.phase == .error else { return }
    downloadAndStage(relaunchWhenReady: true)
  }

  func openReleaseNotes() {
    if let raw = state.releaseURL, let url = URL(string: raw) {
      NSWorkspace.shared.open(url)
    } else if let url = URL(string: "https://github.com/\(LatentUpdater.repoSlug)/releases") {
      NSWorkspace.shared.open(url)
    }
  }

  /// Called from `applicationWillTerminate`: if an auto-downloaded update was already staged
  /// and verified, swap it cleanly on quit so the next launch starts on the new version.
  func applyStagedOnQuitIfNeeded() {
    guard !swappedOnExit, let staged else { return }
    swappedOnExit = true
    try? LatentUpdater.launchSwap(staged: staged, relaunch: false)
  }

  private func downloadAndStage(relaunchWhenReady: Bool) {
    guard let urlStr = state.downloadURL,
      let url = URL(string: urlStr),
      let latest = state.latestVersion
    else { return }

    let expectedSha = state.expectedSha256
    let expectedSize = state.assetSizeBytes
    let identity = self.identity

    state.phase = .downloading
    state.downloadPct = 0
    state.downloadedBytes = 0
    state.totalBytes = expectedSize
    state.errorMessage = nil
    emit()

    let cacheDir = FileManager.default.homeDirectoryForCurrentUser
      .appendingPathComponent("Library/Caches/\(identity.bundleID)/updates", isDirectory: true)
    let dmgDest = cacheDir.appendingPathComponent("\(identity.slug)-\(latest)-arm64.dmg")

    Task { [weak self] in
      do {
        self?.lastProgressEmit = nil
        let delegate = UpdateDownloadDelegate(destinationURL: dmgDest) {
          [weak self] written, total in
          let denom = total > 0 ? total : expectedSize
          let pct = denom > 0 ? min(99.5, (100.0 * Double(written)) / Double(denom)) : 0.0
          Task { @MainActor [weak self] in
            guard let self, self.state.phase == .downloading else { return }
            self.state.downloadedBytes = written
            self.state.totalBytes = denom
            self.state.downloadPct = pct
            let now = ContinuousClock.now
            let shouldEmit =
              self.lastProgressEmit == nil
              || (now - self.lastProgressEmit!) >= .milliseconds(120)
              || pct >= 99.0
            if shouldEmit {
              self.lastProgressEmit = now
              self.emit()
            }
          }
        }
        let downloadedDMG = try await delegate.download(from: url)

        guard let self else { return }
        self.state.downloadPct = 100.0
        self.state.phase = .installing
        self.emit()

        let stagedResult = try await Task.detached(priority: .userInitiated) {
          try LatentUpdater.stageUpdate(
            from: downloadedDMG,
            version: latest,
            identity: identity,
            expectedSha256: expectedSha
          )
        }.value

        if let stagedResult {
          if let previous = self.staged {
            try? FileManager.default.removeItem(at: previous.stagedNew)
          }
          self.staged = stagedResult
          if relaunchWhenReady {
            self.applyStagedAndRestart(stagedResult)
          } else {
            self.state.phase = .ready
            self.state.errorMessage = nil
            self.emit()
          }
        } else {
          // Not running from a writable .app bundle: open verified DMG in Finder.
          self.state.phase = .available
          self.emit()
          if relaunchWhenReady {
            NSWorkspace.shared.open(downloadedDMG)
            self.onNotice?(
              "Opened \(identity.appName.replacingOccurrences(of: ".app", with: "")) v\(latest) DMG — drag to Applications"
            )
          }
        }
      } catch {
        guard let self else { return }
        self.state.phase = .error
        self.state.errorMessage = error.localizedDescription
        self.emit()
        if relaunchWhenReady {
          self.onNotice?("Update failed")
        }
      }
    }
  }

  private func applyStagedAndRestart(_ staged: StagedUpdate) {
    do {
      swappedOnExit = true
      try LatentUpdater.launchSwap(staged: staged, relaunch: true)
      NSApplication.shared.terminate(nil)
    } catch {
      swappedOnExit = false
      state.phase = .error
      state.errorMessage = error.localizedDescription
      emit()
      onNotice?("Could not restart to install update")
    }
  }

  private func emit() {
    onChange?(state)
  }
}
