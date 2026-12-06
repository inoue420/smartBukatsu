import ExpoModulesCore
import Foundation
import UIKit

public final class YoutubeBackgroundUploadModule: Module {
  public func definition() -> ModuleDefinition {
    Name("YoutubeBackgroundUpload")
    Events("onUploadResult")

    OnStartObserving("onUploadResult") {
      DispatchQueue.main.async { [weak self] in
        YoutubeTransfer.shared.onRecoveredResult = { [weak self] projectId in
          self?.sendEvent("onUploadResult", ["projectId": projectId])
        }
      }
    }

    OnStopObserving("onUploadResult") {
      DispatchQueue.main.async { YoutubeTransfer.shared.onRecoveredResult = nil }
    }

    AsyncFunction("sendForProject") { (projectId: String, uri: String, location: String, token: String, mime: String,
                                        offset: Double, size: Double, deadline: Double, promise: Promise) in
      YoutubeTransfer.shared.start(projectId: projectId, uri: uri, location: location, token: token, mime: mime,
                                   offset: offset, size: size, deadline: deadline, promise: promise)
    }.runOnQueue(.main)

    AsyncFunction("getCompletedVideo") { (projectId: String) -> String? in
      UploadResult.read(projectId: projectId)
    }.runOnQueue(.main)

    AsyncFunction("clearCompletedVideo") { (projectId: String) in
      UploadResult.clear(projectId: projectId)
    }.runOnQueue(.main)

    AsyncFunction("pause") {
      YoutubeTransfer.shared.pause()
    }.runOnQueue(.main)

    AsyncFunction("hasTransfer") { (promise: Promise) in
      YoutubeTransfer.shared.hasTransfer(promise)
    }.runOnQueue(.main)

    AsyncFunction("progress") {
      Double(YoutubeTransfer.shared.bytesSent)
    }.runOnQueue(.main)
  }
}

public final class YoutubeBackgroundUploadSubscriber: ExpoAppDelegateSubscriber {
  public func application(_ application: UIApplication, handleEventsForBackgroundURLSession identifier: String,
                          completionHandler: @escaping () -> Void) {
    guard identifier == YoutubeTransfer.sessionIdentifier else {
      completionHandler()
      return
    }
    YoutubeTransfer.shared.reconnect(completionHandler: completionHandler)
  }
}

private final class YoutubeTransfer: NSObject, URLSessionDataDelegate {
  static let shared = YoutubeTransfer()
  static let sessionIdentifier = (Bundle.main.bundleIdentifier ?? "smartbukatsu") + ".youtube-upload"
  private static let errorCode = "ERR_YOUTUBE_TRANSFER"
  private let staging = DispatchQueue(label: "YoutubeUploadStaging", qos: .userInitiated)
  private var attempt: Attempt?
  private var task: URLSessionUploadTask?
  private var responses: [Int: Data] = [:]
  private var finishEvents: (() -> Void)?
  private var eventsDrained = false
  private var preparingFile = false
  var onRecoveredResult: ((String) -> Void)?
  private lazy var session: URLSession = {
    let config = URLSessionConfiguration.background(withIdentifier: Self.sessionIdentifier)
    config.isDiscretionary = false
    config.sessionSendsLaunchEvents = true
    config.timeoutIntervalForResource = 24 * 60 * 60
    config.httpShouldSetCookies = false
    config.urlCredentialStorage = nil
    return URLSession(configuration: config, delegate: self, delegateQueue: .main)
  }()

  var bytesSent: Int64 {
    guard let attempt else { return 0 }
    return attempt.offset - attempt.startOffset + (attempt.probing ? 0 : task?.countOfBytesSent ?? 0)
  }

  func reconnect(completionHandler: @escaping () -> Void) {
    finishEvents = completionHandler
    eventsDrained = false
    _ = session
  }

  func hasTransfer(_ promise: Promise) {
    if attempt != nil {
      promise.resolve(true)
    } else {
      session.getAllTasks { tasks in promise.resolve(!tasks.isEmpty) }
    }
  }

  func start(projectId: String, uri: String, location: String, token: String, mime: String,
             offset: Double, size: Double, deadline: Double, promise: Promise) {
    guard attempt == nil else {
      promise.reject(Self.errorCode, "前の送信の停止後に同じ投稿を再開してください。")
      return
    }
    guard UploadResult.validProjectId(projectId), let source = URL(string: uri), source.isFileURL,
          let target = URL(string: location), target.scheme == "https", target.port == nil,
          target.user == nil, target.password == nil,
          let host = target.host, ["www.googleapis.com", "upload.googleapis.com", "youtube.googleapis.com"].contains(host),
          let start = Int64(exactly: offset), let total = Int64(exactly: size),
          start >= 0, start < total, deadline.isFinite else {
      promise.reject(Self.errorCode, "送信ファイルまたは再開情報を確認できません。")
      return
    }

    let pending = Attempt(projectId: projectId, promise: promise, target: target, token: token, mime: mime,
                          offset: start, size: total, deadline: Date(timeIntervalSince1970: deadline / 1000))
    attempt = pending
    session.getAllTasks { tasks in
      DispatchQueue.main.async {
        if !tasks.isEmpty {
          self.finish(pending, id: nil, message: "以前の転送が処理中です。時間をおいて同じ投稿を再開してください。")
          return
        }
        self.stage(pending, source: source, initial: true)
      }
    }
  }

  func pause() {
    attempt?.cancel()
    task?.cancel()
  }

  private func stage(_ pending: Attempt, source: URL, initial: Bool) {
    preparingFile = true
    let offset = pending.offset
    let fileId = initial || offset == pending.startOffset ? pending.id : UUID()
    let destination = Attempt.file(for: fileId)
    staging.async {
      do {
        if initial {
          try Self.removeStaleFiles(from: destination.deletingLastPathComponent())
        }
        if initial || fileId != pending.id {
          let sourceOffset = initial ? offset : offset - pending.startOffset
          let sourceSize = initial ? pending.size : pending.size - pending.startOffset
          try Self.copyFile(pending, source: source, destination: destination,
                            offset: sourceOffset, size: sourceSize)
        }
        DispatchQueue.main.async {
          self.preparingFile = false
          self.enqueue(pending, fileId: fileId, probe: false)
          self.completeEventsIfReady()
        }
      } catch {
        try? FileManager.default.removeItem(at: destination)
        let message = (error as? CocoaError)?.code == .fileWriteOutOfSpace
          ? "動画の送信に必要な端末の空き容量が足りません。空き容量を増やしてから再開してください。"
          : "送信ファイルを準備できません。元の動画と端末の空き容量を確認してください。"
        DispatchQueue.main.async {
          self.preparingFile = false
          self.finish(pending, id: nil, message: message)
          self.completeEventsIfReady()
        }
      }
    }
  }

  private func enqueue(_ pending: Attempt, fileId: UUID, probe: Bool, delay: TimeInterval = 0) {
    let file = Attempt.file(for: fileId)
    guard !pending.cancelled, Date().addingTimeInterval(delay) < pending.deadline else {
      try? FileManager.default.removeItem(at: file)
      finish(pending, id: nil, message: "認可の期限が切れました。", code: "ERR_YOUTUBE_AUTH_EXPIRED")
      return
    }
    var request = URLRequest(url: pending.target)
    request.httpMethod = "PUT"
    request.setValue("Bearer " + pending.token, forHTTPHeaderField: "Authorization")
    request.setValue(pending.mime, forHTTPHeaderField: "Content-Type")
    request.setValue(probe ? "0" : String(pending.size - pending.offset), forHTTPHeaderField: "Content-Length")
    request.setValue(probe ? "bytes */\(pending.size)" : "bytes \(pending.offset)-\(pending.size - 1)/\(pending.size)",
                     forHTTPHeaderField: "Content-Range")
    let upload = session.uploadTask(with: request, fromFile: file)
    upload.taskDescription = fileId.uuidString + ":" + pending.projectId
    if delay > 0 { upload.earliestBeginDate = Date().addingTimeInterval(delay) }
    pending.probing = probe
    task = upload
    upload.resume()
  }

  private func retry(_ pending: Attempt, response: HTTPURLResponse?) {
    pending.retries += 1
    guard pending.retries <= 8 else {
      finish(pending, id: nil, message: "通信が回復しませんでした。同じ投稿を再開してください。")
      return
    }
    let backoff = min(60, pow(2, Double(pending.retries - 1)))
    let requested = TimeInterval(response?.value(forHTTPHeaderField: "Retry-After") ?? "") ?? 0
    let delay = requested.isFinite ? max(backoff, requested) : backoff
    if requested.isFinite, requested > 0, Date().addingTimeInterval(delay) >= pending.deadline {
      finish(pending, id: nil, message: "YouTubeが待機を求めています。時間をおいて同じ投稿を再開してください。")
      return
    }
    let fileId = UUID()
    guard FileManager.default.createFile(atPath: Attempt.file(for: fileId).path, contents: Data(),
             attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication]) else {
      finish(pending, id: nil, message: "再開の準備ができませんでした。同じ投稿を再開してください。")
      return
    }
    enqueue(pending, fileId: fileId, probe: true, delay: delay)
  }

  private static func removeStaleFiles(from directory: URL) throws {
    let manager = FileManager.default
    try manager.createDirectory(at: directory, withIntermediateDirectories: true)
    for old in try manager.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil) {
      if UUID(uuidString: old.lastPathComponent) != nil { try? manager.removeItem(at: old) }
    }
  }

  private static func copyFile(_ pending: Attempt, source: URL, destination: URL, offset: Int64, size: Int64) throws {
    let manager = FileManager.default
    let volume = try? destination.deletingLastPathComponent().resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey])
    if let available = volume?.volumeAvailableCapacityForImportantUsage, available < size - offset {
      throw CocoaError(.fileWriteOutOfSpace)
    }
    guard try source.resourceValues(forKeys: [.fileSizeKey]).fileSize == Int(size),
          manager.createFile(atPath: destination.path, contents: nil,
                             attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication]) else {
      throw CocoaError(.fileReadUnknown)
    }
    let input = try FileHandle(forReadingFrom: source)
    defer { try? input.close() }
    let output = try FileHandle(forWritingTo: destination)
    defer { try? output.close() }
    try input.seek(toOffset: UInt64(offset))
    var remaining = size - offset
    while remaining > 0 {
      guard !pending.cancelled,
            let bytes = try input.read(upToCount: Int(min(remaining, 1024 * 1024))),
            !bytes.isEmpty else { throw CocoaError(.fileReadUnknown) }
      try output.write(contentsOf: bytes)
      remaining -= Int64(bytes.count)
    }
  }

  private func finish(_ pending: Attempt, id: String?, message: String, code: String = "ERR_YOUTUBE_TRANSFER") {
    guard attempt === pending else { return }
    attempt = nil
    task = nil
    try? FileManager.default.removeItem(at: pending.file)
    if let id {
      pending.promise.resolve(id)
    } else {
      pending.promise.reject(pending.cancelled ? Self.errorCode : code, pending.cancelled ? "送信を一時停止しました。" : message)
    }
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    guard let description = dataTask.taskDescription, description.contains(":"),
          responses[dataTask.taskIdentifier, default: Data()].count + data.count <= 256 * 1024 else { return }
    responses[dataTask.taskIdentifier, default: Data()].append(data)
  }

  func urlSession(_ session: URLSession, task completed: URLSessionTask, didCompleteWithError error: Error?) {
    let parts = completed.taskDescription?.split(separator: ":") ?? []
    defer {
      if let first = parts.first, let fileId = UUID(uuidString: String(first)), fileId != attempt?.id {
        try? FileManager.default.removeItem(at: Attempt.file(for: fileId))
      }
    }
    let response = responses.removeValue(forKey: completed.taskIdentifier)
    let http = completed.response as? HTTPURLResponse
    let status = http?.statusCode
    let isCurrent = completed.taskIdentifier == task?.taskIdentifier
    if error == nil, (status == 200 || status == 201), let response,
       let json = (try? JSONSerialization.jsonObject(with: response)) as? [String: Any],
       let id = json["id"] as? String, UploadResult.validVideoId(id) {
      if parts.count == 2 {
        let projectId = String(parts[1])
        if UploadResult.write(id, projectId: projectId), !isCurrent {
          onRecoveredResult?(projectId)
        }
      }
      if isCurrent, let pending = attempt { finish(pending, id: id, message: "") }
      return
    }
    guard isCurrent, let pending = attempt else { return }
    task = nil
    if pending.cancelled {
      finish(pending, id: nil, message: "送信を一時停止しました。")
    } else if status == 401 || pending.deadline <= Date() {
      finish(pending, id: nil, message: "認可の期限が切れました。", code: "ERR_YOUTUBE_AUTH_EXPIRED")
    } else if status == 404 || status == 410 {
      finish(pending, id: nil, message: "再開期限が切れています。YouTube Studioで投稿結果を確認してください。")
    } else if error == nil, status == 308, pending.probing,
              let offset = Self.receivedOffset(http?.value(forHTTPHeaderField: "Range")),
              offset >= pending.startOffset, offset < pending.size {
      if offset > pending.offset { pending.retries = 0 }
      pending.offset = offset
      stage(pending, source: pending.file, initial: false)
    } else if error != nil || status == 308 || status == 429 || [500, 502, 503, 504].contains(status ?? 0) ||
                status == 200 || status == 201 {
      retry(pending, response: http)
    } else {
      finish(pending, id: nil, message: "送信結果を確認できません。同じ投稿を再開してください。")
    }
  }

  private static func receivedOffset(_ range: String?) -> Int64? {
    guard let range else { return 0 }
    guard range.range(of: "^bytes=0-[0-9]+$", options: .regularExpression) != nil,
          let end = Int64(range.dropFirst("bytes=0-".count)), end < Int64.max else { return nil }
    return end + 1
  }

  func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
    eventsDrained = true
    completeEventsIfReady()
  }

  private func completeEventsIfReady() {
    guard eventsDrained, !preparingFile else { return }
    let handler = finishEvents
    finishEvents = nil
    handler?()
  }
}

private final class Attempt {
  let id = UUID()
  let projectId: String
  let promise: Promise
  let target: URL
  let token: String
  let mime: String
  let deadline: Date
  let size: Int64
  let startOffset: Int64
  var offset: Int64
  var probing = false
  var retries = 0
  private let lock = NSLock()
  private var stopped = false
  var file: URL { Self.file(for: id) }

  init(projectId: String, promise: Promise, target: URL, token: String, mime: String,
       offset: Int64, size: Int64, deadline: Date) {
    self.projectId = projectId
    self.promise = promise
    self.target = target
    self.token = token
    self.mime = mime
    self.offset = offset
    self.startOffset = offset
    self.size = size
    self.deadline = deadline
  }

  static func file(for id: UUID) -> URL {
    FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
      .appendingPathComponent("YoutubeUpload", isDirectory: true)
      .appendingPathComponent(id.uuidString)
  }

  var cancelled: Bool {
    lock.lock()
    defer { lock.unlock() }
    return stopped
  }

  func cancel() {
    lock.lock()
    stopped = true
    lock.unlock()
  }
}

private enum UploadResult {
  static func validProjectId(_ value: String) -> Bool {
    value.range(of: "^[A-Za-z0-9_-]{1,128}$", options: .regularExpression) != nil
  }

  static func validVideoId(_ value: String) -> Bool {
    value.range(of: "^[A-Za-z0-9_-]{11}$", options: .regularExpression) != nil
  }

  private static func file(for projectId: String) -> URL? {
    guard validProjectId(projectId) else { return nil }
    return FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first?
      .appendingPathComponent("YoutubeUploadResults", isDirectory: true)
      .appendingPathComponent(projectId)
  }

  static func read(projectId: String) -> String? {
    guard let path = file(for: projectId), let id = try? String(contentsOf: path, encoding: .utf8),
          validVideoId(id) else { return nil }
    return id
  }

  static func write(_ id: String, projectId: String) -> Bool {
    guard let path = file(for: projectId) else { return false }
    do {
      var directory = path.deletingLastPathComponent()
      try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
      var properties = URLResourceValues()
      properties.isExcludedFromBackup = true
      try directory.setResourceValues(properties)
      try Data(id.utf8).write(to: path, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
      return true
    } catch {
      return false
    }
  }

  static func clear(projectId: String) {
    if let path = file(for: projectId) { try? FileManager.default.removeItem(at: path) }
  }
}
