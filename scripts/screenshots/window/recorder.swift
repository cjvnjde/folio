// Films the window: the page, a mouse pointer and a caption above them, 30 pictures a
// second. It writes an MP4 file, and every third picture as a PNG for the animated WebP.
import AVFoundation
import AppKit
import ImageIO
import UniformTypeIdentifiers

/// macOS lets a program take pictures of its own windows without asking. The SDK has only the
/// newer way, which films other programs too and needs the permission for that.
private let pictureOfWindow: (CGWindowID) -> CGImage? = {
  typealias Function = @convention(c) (CGRect, UInt32, UInt32, UInt32) -> Unmanaged<CGImage>?
  let symbol = dlsym(dlopen(nil, RTLD_NOW), "CGWindowListCreateImage")!
  let create = unsafeBitCast(symbol, to: Function.self)
  let (onlyThisWindow, withoutShadow, sharp): (UInt32, UInt32, UInt32) = (1 << 3, 1 << 0, 1 << 3)
  return { create(.null, onlyThisWindow, $0, withoutShadow | sharp)?.takeRetainedValue() }
}()

final class Recorder: @unchecked Sendable {
  private let window: CGWindowID
  private let size: CGSize
  private let bar: Double
  private let scale: Double
  private let folder: URL
  private let writer: AVAssetWriter
  private let input: AVAssetWriterInput
  private let adaptor: AVAssetWriterInputPixelBufferAdaptor
  private let space = CGColorSpace(name: CGColorSpace.sRGB)!
  private let queue = DispatchQueue(label: "recorder", qos: .userInteractive)
  private let files = DispatchQueue(label: "files", qos: .userInitiated)
  private var timer: DispatchSourceTimer?

  private let rate = 30
  private var frame = 0
  private var began = 0.0
  private var paused = true
  /// The last picture before a cut. It fades into the first ones behind it.
  private var before: CGImage?
  private var sinceCut = 0
  private var last: CGImage?

  private var caption = ""
  private var formerCaption = ""
  private var sinceCaption = 0
  private var mouse = CGPoint.zero
  private var pointer = NSCursor.arrow
  private var down = false
  private var press = 0.0

  init(window: Int, size: CGSize, bar: Double, width: Double, file: String, folder: String) throws {
    self.window = CGWindowID(window)
    self.size = size
    self.bar = bar
    self.folder = URL(fileURLWithPath: folder)
    scale = width / size.width
    let height = ((size.height + bar) * scale).rounded()
    writer = try AVAssetWriter(outputURL: URL(fileURLWithPath: file), fileType: .mp4)
    writer.shouldOptimizeForNetworkUse = true
    input = AVAssetWriterInput(
      mediaType: .video,
      outputSettings: [
        AVVideoCodecKey: AVVideoCodecType.h264,
        AVVideoWidthKey: width,
        AVVideoHeightKey: height,
        AVVideoColorPropertiesKey: [
          AVVideoColorPrimariesKey: AVVideoColorPrimaries_ITU_R_709_2,
          AVVideoTransferFunctionKey: AVVideoTransferFunction_ITU_R_709_2,
          AVVideoYCbCrMatrixKey: AVVideoYCbCrMatrix_ITU_R_709_2,
        ],
        AVVideoCompressionPropertiesKey: [
          AVVideoQualityKey: 0.62,
          AVVideoMaxKeyFrameIntervalKey: 150,
          AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel,
          AVVideoH264EntropyModeKey: AVVideoH264EntropyModeCABAC,
        ],
      ])
    input.expectsMediaDataInRealTime = false
    adaptor = AVAssetWriterInputPixelBufferAdaptor(
      assetWriterInput: input,
      sourcePixelBufferAttributes: [
        kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
        kCVPixelBufferWidthKey as String: width,
        kCVPixelBufferHeightKey as String: height,
      ])
    writer.add(input)
    writer.startWriting()
    writer.startSession(atSourceTime: .zero)
    let timer = DispatchSource.makeTimerSource(queue: queue)
    timer.schedule(deadline: .now(), repeating: 1 / Double(rate), leeway: .milliseconds(1))
    timer.setEventHandler { [self] in tick() }
    timer.resume()
    self.timer = timer
  }

  private var now: Double { ProcessInfo.processInfo.systemUptime }

  func point(_ at: CGPoint, down: Bool) {
    queue.async { [self] in
      mouse = at
      if down && !self.down { press = now }
      self.down = down
    }
  }
  func show(pointer name: String) {
    let cursor: NSCursor =
      switch name {
      case "pointer": .pointingHand
      case "text": .iBeam
      case "grab": .openHand
      case "grabbing": .closedHand
      case "crosshair": .crosshair
      default: .arrow
      }
    queue.async { self.pointer = cursor }
  }
  func say(_ text: String) {
    queue.async { [self] in
      if text == caption { return }
      formerCaption = caption
      caption = text
      sinceCaption = 0
    }
  }
  /// Nothing is filmed until `go`, and the time in between is not in the video.
  func pause(_ done: @escaping () -> Void) {
    queue.async { [self] in
      paused = true
      DispatchQueue.main.async(execute: done)
    }
  }
  func go() {
    queue.async { [self] in
      paused = false
      before = last
      sinceCut = 0
      began = now - Double(frame) / Double(rate)
    }
  }
  func stop(_ done: @escaping (Int) -> Void) {
    queue.async { [self] in
      timer?.cancel()
      input.markAsFinished()
      let count = frame
      files.sync {}
      writer.finishWriting { DispatchQueue.main.async { done(count) } }
    }
  }

  private func tick() {
    guard !paused, input.isReadyForMoreMediaData, let page = pictureOfWindow(window) else { return }
    let due = Int((now - began) * Double(rate))
    guard due >= frame else { return }
    guard let pool = adaptor.pixelBufferPool else { return }
    var made: CVPixelBuffer?
    CVPixelBufferPoolCreatePixelBuffer(nil, pool, &made)
    guard let buffer = made else { return }
    CVBufferSetAttachment(buffer, kCVImageBufferCGColorSpaceKey, space, .shouldPropagate)
    CVPixelBufferLockBaseAddress(buffer, [])
    let context = CGContext(
      data: CVPixelBufferGetBaseAddress(buffer), width: CVPixelBufferGetWidth(buffer),
      height: CVPixelBufferGetHeight(buffer), bitsPerComponent: 8, bytesPerRow: CVPixelBufferGetBytesPerRow(buffer),
      space: space, bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)!
    context.interpolationQuality = .high
    context.scaleBy(x: scale, y: scale)
    draw(page, in: context)
    let image = context.makeImage()
    CVPixelBufferUnlockBaseAddress(buffer, [])
    // A picture that came late takes the place of those that are missing.
    adaptor.append(buffer, withPresentationTime: CMTime(value: CMTimeValue(due), timescale: CMTimeScale(rate)))
    if due / 3 > (frame - 1) / 3 || frame == 0, let image { save(image, due) }
    frame = due + 1
  }

  private func draw(_ page: CGImage, in context: CGContext) {
    let area = CGRect(origin: .zero, size: size)
    context.draw(page, in: area)
    last = page
    let fade = Double(sinceCut) / 8
    if let before, fade < 1 {
      context.saveGState()
      context.setAlpha(1 - fade)
      context.draw(before, in: area)
      context.restoreGState()
    }
    sinceCut += 1

    context.setFillColor(CGColor(srgbRed: 0.09, green: 0.09, blue: 0.1, alpha: 1))
    context.fill(CGRect(x: 0, y: size.height, width: size.width, height: bar))
    let change = min(1, Double(sinceCaption) / 9)
    write(formerCaption, 1 - change * 2, in: context)
    write(caption, change * 2 - 1, in: context)
    sinceCaption += 1

    let y = size.height - mouse.y
    let since = now - press
    if since < 0.4 {
      let radius = 8 + 16 * (since / 0.4)
      context.setFillColor(CGColor(srgbRed: 0.46, green: 0.71, blue: 1, alpha: 0.4 * (1 - since / 0.4)))
      context.fillEllipse(in: CGRect(x: mouse.x - radius, y: y - radius, width: radius * 2, height: radius * 2))
    }
    let large = 1.25
    let (picture, tip) = (pointer.image, pointer.hotSpot)
    let place = CGRect(
      x: mouse.x - tip.x * large, y: y - (picture.size.height - tip.y) * large,
      width: picture.size.width * large, height: picture.size.height * large)
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: false)
    picture.draw(in: place)
    NSGraphicsContext.restoreGraphicsState()
  }

  private func write(_ text: String, _ alpha: Double, in context: CGContext) {
    guard alpha > 0, !text.isEmpty else { return }
    let line = CTLineCreateWithAttributedString(
      NSAttributedString(
        string: text,
        attributes: [
          .font: NSFont.systemFont(ofSize: 21, weight: .semibold),
          .foregroundColor: NSColor(white: 0.96, alpha: min(1, alpha)),
        ]))
    let width = CTLineGetTypographicBounds(line, nil, nil, nil)
    context.textPosition = CGPoint(x: (size.width - width) / 2, y: size.height + bar / 2 - 7)
    CTLineDraw(line, context)
  }

  private func save(_ image: CGImage, _ number: Int) {
    let file = folder.appendingPathComponent(String(format: "%05d.png", number))
    files.async {
      guard let target = CGImageDestinationCreateWithURL(file as CFURL, UTType.png.identifier as CFString, 1, nil)
      else { return }
      CGImageDestinationAddImage(target, image, nil)
      CGImageDestinationFinalize(target)
    }
  }
}
