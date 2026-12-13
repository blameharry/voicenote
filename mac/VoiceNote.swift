import AVFoundation
import Carbon
import ServiceManagement
import SwiftUI

// Carbon hotkey callbacks are C function pointers and cannot capture context
nonisolated(unsafe) private var hotKeyHandler: ((Bool) -> Void)?

/// Global hotkey via Carbon: works from any app, needs no Accessibility permission.
/// Handler gets true on key down, false on key up.
private func registerHotKey(key: Int, modifiers: Int, _ handler: @escaping (Bool) -> Void) {
    hotKeyHandler = handler
    var specs = [
        EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed)),
        EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyReleased)),
    ]
    InstallEventHandler(GetApplicationEventTarget(), { _, event, _ in
        hotKeyHandler?(GetEventKind(event) == UInt32(kEventHotKeyPressed))
        return noErr
    }, 2, &specs, nil, nil)
    var ref: EventHotKeyRef?
    RegisterEventHotKey(UInt32(key), UInt32(modifiers), EventHotKeyID(signature: 0x564E_4F54, id: 1),
                        GetApplicationEventTarget(), 0, &ref)
}

@main
struct VoiceNoteApp: App {
    @ObservedObject private var rec = Recorder.shared

    init() {
        try? SMAppService.mainApp.register() // launch at login (idempotent)
        // Hold Option+Command+R to record, release to stop
        registerHotKey(key: kVK_ANSI_R, modifiers: cmdKey | optionKey) { down in
            MainActor.assumeIsolated { down ? Recorder.shared.press() : Recorder.shared.release() }
        }
        DispatchQueue.main.async { Island.install() }
        Server.start()
    }

    var body: some Scene {
        MenuBarExtra("VoiceNote", systemImage: rec.isRecording ? "record.circle.fill" : "mic") {
            Button(rec.isRecording ? "Stop Recording" : "Start Recording") { rec.toggle() }
            Text("Hold ⌥⌘R to record")
            if let s = rec.status { Text(s) }
            Divider()
            Button("Open Voice Inbox") { NSWorkspace.shared.open(URL(string: "http://localhost:\(Server.port)/")!) }
            Button("Open Data Folder") { NSWorkspace.shared.open(Server.dataDir) }
            Button("Edit Outbox Config") { // created by the server on first start
                NSWorkspace.shared.open([Server.dataDir.deletingLastPathComponent().appendingPathComponent("outbox.json")],
                                        withApplicationAt: URL(fileURLWithPath: "/System/Applications/TextEdit.app"),
                                        configuration: NSWorkspace.OpenConfiguration())
            }
            Button("Quit") { Server.stop(); NSApp.terminate(nil) }.keyboardShortcut("q")
        }
    }
}

// MARK: - Bundled voice-inbox server

/// Runs Contents/Resources/server/server.js (the voice-inbox web app + transcription API) on :3898.
/// The :80 proxy that serves voice-inbox.localhost stays a separate root launchd job.
@MainActor
enum Server {
    static let port = 3898
    static let dataDir = FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent("Library/Application Support/VoiceNote/data")
    static var process: Process?
    static var stopping = false
    /// Our end of the server's stdin. Never written; when this app exits for any reason it closes and the server exits.
    static var lifeline: Pipe?

    static func start() {
        guard let script = Bundle.main.url(forResource: "server", withExtension: "js", subdirectory: "server"),
              let node = ["/opt/homebrew/bin/node", "/usr/local/bin/node"].first(where: FileManager.default.isExecutableFile)
        else { Recorder.shared.status = "Server not bundled or node missing"; return }
        let p = Process()
        p.executableURL = URL(fileURLWithPath: node)
        p.arguments = [script.path]
        p.environment = ["PORT": "\(port)", "DATA_DIR": dataDir.path, "HOME": NSHomeDirectory(), "EXIT_WITH_PARENT": "1"]
        let pipe = Pipe()
        p.standardInput = pipe
        lifeline = pipe
        let log = dataDir.deletingLastPathComponent().appendingPathComponent("server.log")
        try? FileManager.default.createDirectory(at: dataDir, withIntermediateDirectories: true)
        FileManager.default.createFile(atPath: log.path, contents: nil)
        p.standardOutput = try? FileHandle(forWritingTo: log)
        p.standardError = p.standardOutput
        // ponytail: fixed 2 s restart, no backoff; if :3898 is taken it just keeps retrying quietly
        p.terminationHandler = { _ in
            DispatchQueue.main.asyncAfter(deadline: .now() + 2) { if !stopping { start() } }
        }
        try? p.run()
        process = p
    }

    static func stop() {
        stopping = true
        process?.terminate()
    }
}

// MARK: - Notch island

@MainActor
enum Island {
    static var panel: NSPanel?

    static func install() {
        // Prefer the built-in display with a notch; fall back to the menu bar screen
        guard let screen = NSScreen.screens.first(where: { $0.safeAreaInsets.top > 0 }) ?? NSScreen.screens.first
        else { return }
        let f = screen.frame
        let hasNotch = screen.safeAreaInsets.top > 0
        let notchW = hasNotch
            ? f.width - (screen.auxiliaryTopLeftArea?.width ?? 0) - (screen.auxiliaryTopRightArea?.width ?? 0)
            : 180
        let notchH = hasNotch ? screen.safeAreaInsets.top : NSStatusBar.system.thickness

        let w: CGFloat = notchW + 120, h: CGFloat = notchH + 40
        let p = NSPanel(contentRect: NSRect(x: f.midX - w / 2, y: f.maxY - h, width: w, height: h),
                        styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        p.level = .screenSaver // above the menu bar
        p.backgroundColor = .clear
        p.isOpaque = false
        p.hasShadow = false
        p.ignoresMouseEvents = true // never steals clicks; invisible when idle
        p.collectionBehavior = [.canJoinAllSpaces, .stationary, .fullScreenAuxiliary, .ignoresCycle]
        p.contentView = NSHostingView(rootView: IslandView(rec: .shared, notchW: notchW, notchH: notchH))
        p.orderFrontRegardless()
        panel = p
    }
}

struct IslandView: View {
    @ObservedObject var rec: Recorder
    let notchW: CGFloat, notchH: CGFloat
    private var active: Bool { rec.isRecording || rec.transcribing }

    var body: some View {
        UnevenRoundedRectangle(bottomLeadingRadius: 18, bottomTrailingRadius: 18)
            .fill(.black)
            .overlay(alignment: .bottom) {
                HStack(spacing: 8) {
                    if rec.isRecording {
                        Circle().fill(.red).frame(width: 8, height: 8)
                        HStack(spacing: 3) {
                            ForEach(Array([0.5, 0.8, 1.0, 0.8, 0.5].enumerated()), id: \.offset) { _, k in
                                Capsule().fill(.white)
                                    .frame(width: 3, height: 4 + 14 * CGFloat(rec.level) * k)
                            }
                        }
                        .animation(.linear(duration: 0.08), value: rec.level)
                    } else if rec.transcribing {
                        Text("Transcribing…").font(.system(size: 11, weight: .medium)).foregroundStyle(.white)
                    }
                }
                .frame(height: 26)
                .padding(.bottom, 6)
                .opacity(active ? 1 : 0)
            }
            .frame(width: active ? notchW + 80 : notchW, height: active ? notchH + 32 : notchH)
            .opacity(active ? 1 : 0)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
            .animation(.spring(duration: 0.35, bounce: 0.3), value: active)
    }
}

// MARK: - Recording

@MainActor
final class Recorder: ObservableObject {
    static let shared = Recorder()
    /// Recordings in flight, plus any whose upload failed (nothing is lost if the server is down).
    static let dir = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Documents/VoiceNotes")

    @Published var isRecording = false
    @Published var transcribing = false
    @Published var level: Float = 0
    @Published var status: String?
    private var recorder: AVAudioRecorder?
    private var meter: Timer?
    private var held = false // true between key down and key up; guards key repeat and quick taps

    func toggle() { isRecording ? release() : press() }

    func press() {
        guard !held else { return }
        held = true
        AVCaptureDevice.requestAccess(for: .audio) { ok in
            Task { @MainActor in
                guard ok else { self.status = "Mic denied: System Settings > Privacy > Microphone"; return }
                self.begin()
            }
        }
    }

    func release() {
        held = false
        stop()
    }

    private func begin() {
        guard held, recorder == nil else { return } // released before mic was ready
        do {
            try FileManager.default.createDirectory(at: Self.dir, withIntermediateDirectories: true)
            let f = DateFormatter()
            f.dateFormat = "yyyy-MM-dd_HH-mm-ss"
            let url = Self.dir.appendingPathComponent(f.string(from: Date()) + ".m4a")
            // 16 kHz mono AAC: what Whisper uses anyway, about 0.5 MB per minute
            let r = try AVAudioRecorder(url: url, settings: [
                AVFormatIDKey: kAudioFormatMPEG4AAC,
                AVSampleRateKey: 16000,
                AVNumberOfChannelsKey: 1,
                AVEncoderAudioQualityKey: AVAudioQuality.high.rawValue,
            ])
            r.isMeteringEnabled = true
            guard r.record() else { status = "Could not start recording"; return }
            recorder = r
            isRecording = true
            status = "Recording..."
            meter = Timer.scheduledTimer(withTimeInterval: 0.05, repeats: true) { _ in
                MainActor.assumeIsolated {
                    guard let r = Recorder.shared.recorder else { return }
                    r.updateMeters()
                    Recorder.shared.level = max(0, (r.averagePower(forChannel: 0) + 50) / 50) // -50 dB..0 dB -> 0..1
                }
            }
        } catch {
            status = "Error: \(error.localizedDescription)"
        }
    }

    private func stop() {
        guard let r = recorder else { return }
        let duration = r.currentTime
        r.stop()
        recorder = nil
        meter?.invalidate()
        meter = nil
        level = 0
        isRecording = false
        if duration < 0.3 { // accidental tap
            try? FileManager.default.removeItem(at: r.url)
            status = "Too short, discarded"
            return
        }
        status = "Saved \(r.url.lastPathComponent)"
        Task { await transcribe(r.url) }
    }

    /// Sends the recording to voice-inbox as a hotkey-* note (shows in the web app's Hotkey tab),
    /// copies the transcript, and drops the local temp file. On failure the .m4a stays in Recorder.dir.
    private func transcribe(_ audio: URL) async {
        transcribing = true
        defer { transcribing = false }
        status = "Transcribing..."
        do {
            let note = "hotkey-\(Int(Date().timeIntervalSince1970 * 1000))"
            var req = URLRequest(url: URL(string: "http://127.0.0.1:\(Server.port)/api/chunks?session=\(note)&index=1&last=1")!)
            req.httpMethod = "POST"
            req.setValue("audio/mp4", forHTTPHeaderField: "Content-Type")
            req.timeoutInterval = 300
            let (data, resp) = try await URLSession.shared.upload(for: req, fromFile: audio)
            struct Reply: Decodable { let text: String?; let error: String? }
            let reply = try? JSONDecoder().decode(Reply.self, from: data)
            guard (resp as? HTTPURLResponse)?.statusCode == 201, let transcript = reply?.text else {
                status = "Failed, audio kept: \((reply?.error ?? String(decoding: data, as: UTF8.self)).prefix(120))"
                return
            }
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(transcript, forType: .string)
            try? FileManager.default.removeItem(at: audio) // server has its own copy now
            status = "Copied transcript"
        } catch {
            status = "Server unreachable, audio kept: \(error.localizedDescription)"
        }
    }
}
