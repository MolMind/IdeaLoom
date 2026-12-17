import Cocoa
import ApplicationServices

enum Host: String {
    case codex, claudeCode = "claude-code", deepseek, grokBuild = "grok-build"
    var name: String {
        switch self {
        case .codex: return "Codex"
        case .claudeCode: return "Claude Code"
        case .deepseek: return "DeepSeek Harness"
        case .grokBuild: return "Grok Build (Cursor)"
        }
    }
    var steps: [String] {
        switch self {
        case .codex: return ["检查 Codex", "安装或复用插件", "启动本机图谱"]
        case .claudeCode: return ["检查 Claude", "写入 Hook", "启动本机图谱"]
        case .deepseek: return ["检查 DeepSeek", "安装插件", "确认启用", "启动本机图谱"]
        case .grokBuild: return ["检查 Grok Build", "安装本地插件", "启动本机图谱"]
        }
    }
    static func route(_ url: URL) -> Host? {
        switch url.absoluteString {
        case "idealoom://connect/codex": return .codex
        case "idealoom://connect/claude-code": return .claudeCode
        case "idealoom://connect/deepseek": return .deepseek
        case "idealoom://connect/grok-build": return .grokBuild
        default: return nil
        }
    }
}
let paths = ["/opt/homebrew/bin", "/usr/local/bin", "/opt/homebrew/opt/node@24/bin", "/usr/local/opt/node@24/bin"]
let envPath = (paths + ["/usr/bin","/bin","/usr/sbin","/sbin"]).joined(separator:":")
func execute(_ executable: String, _ args: [String]) -> Data? {
    let task = Process(), pipe = Pipe(), err = Pipe()
    task.executableURL = URL(fileURLWithPath:executable)
    task.arguments = args
    task.environment = ["HOME":NSHomeDirectory(),"PATH":envPath,"USER":NSUserName(),"TMPDIR":NSTemporaryDirectory(),"LANG":"en_US.UTF-8"]
    task.currentDirectoryURL = FileManager.default.homeDirectoryForCurrentUser
    task.standardOutput = pipe
    task.standardError = err
    do { try task.run() } catch { return nil }
    let data = pipe.fileHandleForReading.readDataToEndOfFile()
    _ = err.fileHandleForReading.readDataToEndOfFile()
    task.waitUntilExit()
    return task.terminationStatus == 0 ? data : nil
}
func command(_ action:String) -> [String:Any] {
    let node = paths.map { $0 + "/node" }.first {
        guard let data = execute($0,["--version"]), let v = String(data:data,encoding:.utf8) else { return false }
        return (Int(v.dropFirst().prefix(while: { $0.isNumber })) ?? 0) >= 24
    }
    guard let node = node else { return ["error":"需要 Node.js 24 或更高版本。请安装 Node.js 后重新打开。"] }
    guard let script = Bundle.main.path(forResource:"runner", ofType:"mjs"),
          let data = execute(node,[script,action]),
          let result = try? JSONSerialization.jsonObject(with:data) as? [String:Any] else {
        return ["error":"连接程序未能运行，请检查安装是否完整。"]
    }
    return result
}
func copyText(_ text:String) -> Bool {
    let board = NSPasteboard.general
    board.clearContents()
    return board.setString(text, forType:.string)
}
class Delegate: NSObject, NSApplicationDelegate {
    var started = false
    var restore = false
    var inlineHost: Host?
    /// True when the user already clicked Connect on the page (URL or --inline).
    var fromPage = false
    var report: [String:Any] = ["cancelled":true]
    @MainActor var panel: ConnectPanel { ConnectPanel.shared }

    func application(_ app:NSApplication,open urls:[URL]) {
        guard !started else { return }
        started = true
        fromPage = true
        Task { @MainActor in
            if urls.count == 1, let host = Host.route(urls[0]) { await self.start(host) }
            else {
                self.panel.present(host: "IdeaLoom", mode: .guide)
                self.panel.setSteps(["重新选择客户端"], current: 0)
                _ = await self.panel.ask("无法识别连接请求", "请从 IdeaLoom 页面重新选择客户端。", ["关闭"])
                self.panel.dismiss()
            }
            app.terminate(nil)
        }
    }
    func applicationDidFinishLaunching(_ note:Notification) {
        if let host = inlineHost {
            started = true
            fromPage = true
            Task { @MainActor in
                await self.start(host)
                if let data = try? JSONSerialization.data(withJSONObject:self.report) {
                    FileHandle.standardOutput.write(data)
                }
                self.panel.dismiss()
                NSApp.terminate(nil)
            }
            return
        }
        DispatchQueue.main.asyncAfter(deadline:.now()+0.35) {
            guard !self.started else {return}
            self.started = true
            Task { @MainActor in
                let hosts: [Host] = [.codex, .claudeCode, .deepseek, .grokBuild]
                self.panel.present(host: "IdeaLoom", mode: .guide)
                self.panel.setSteps(["选择客户端"], current: 0)
                let choice = await self.panel.ask(
                    "连接你的 AI 助手",
                    "选择要连接的本机客户端。以后可直接从 IdeaLoom 网页打开。",
                    hosts.map { $0.name } + ["取消"]
                )
                if hosts.indices.contains(choice) { await self.start(hosts[choice]) }
                self.panel.dismiss()
                NSApp.terminate(nil)
            }
        }
    }
    @MainActor func runCommand(_ action:String) async -> [String:Any] {
        await withCheckedContinuation { continuation in
            DispatchQueue.global(qos:.userInitiated).async {
                continuation.resume(returning:command(action))
            }
        }
    }

    @MainActor func fail(_ host: Host, _ message: String) async {
        report = ["error": message]
        if inlineHost != nil { return }
        panel.present(host: host.name, mode: .guide)
        panel.setSteps(host.steps, current: max(host.steps.count - 1, 0))
        panel.finish(message)
        _ = await panel.ask("\(host.name) 连接失败", message, ["关闭"])
        panel.dismiss()
    }

    // DeepSeek: copy path by default, open the app, wait for the user to enable.
    @MainActor func installDeepSeek(_ prompt:String, package:String?) async -> [String:Any]? {
        panel.present(host: Host.deepseek.name, mode: .guide)
        panel.setSteps(Host.deepseek.steps, current: 1)
        panel.advance("安装插件", detail: "正在准备本机插件包…", busy: true)

        let stage = await runCommand("deepseek-stage")
        if stage["loaded"] as? Bool == true {
            panel.advance("确认启用", detail: "已检测到插件，正在登记…", busy: true)
            let reopened = await runCommand("deepseek-reopen")
            if reopened["needsConsent"] as? Bool == true {
                return ["error":"插件刚刚启动，请再次点击连接。"]
            }
            return reopened
        }
        if stage["error"] != nil { return stage }

        let pluginPath = (stage["package"] as? String)
            ?? package
            ?? (stage["folder"] as? String)
        let version = (stage["pluginVersion"] as? String).map { " IdeaLoom \($0)" } ?? ""

        // Prefer copying the plugin path; fall back to the Agent prompt.
        let usePath = pluginPath.map { !$0.isEmpty } ?? false
        if usePath {
            guard let pluginPath, copyText(pluginPath) else {
                report = ["error":"无法复制插件路径。"]
                return nil
            }
        } else {
            guard copyText(prompt) else {
                report = ["error":"无法复制 Agent 指令。"]
                return nil
            }
        }

        panel.advance("安装插件", detail: usePath
            ? "已复制\(version)插件路径，正在打开 DeepSeek…"
            : "已复制 Agent 指令，正在打开 DeepSeek…", busy: true)

        guard await DeepSeekDraft.open() != nil else {
            report = ["error":"无法打开 DeepSeek Harness。"]
            if inlineHost == nil {
                _ = await panel.ask("无法打开 DeepSeek Harness", "请检查客户端安装。", ["关闭"])
            }
            return nil
        }

        let hint = usePath
            ? "插件路径已复制。请在 DeepSeek「插件 → 添加插件」中粘贴该路径并启用，完成后点「我已启用」。"
            : "Agent 指令已复制。请粘贴发送，完成安装并启用后点「我已启用」。"
        panel.advance("确认启用", detail: hint, busy: false)
        let ready = await panel.ask("下一步", hint, ["我已启用", "稍后"])
        guard ready == 0 else {
            if inlineHost != nil { report = ["cancelled":true] }
            return nil
        }

        panel.advance("确认启用", detail: "正在检测插件是否已启用…", busy: true)
        for _ in 0..<40 {
            try? await Task.sleep(nanoseconds:1_000_000_000)
            let state = await runCommand("deepseek")
            if state["error"] != nil { return state }
            if state["loaded"] as? Bool == true {
                panel.advance("启动本机图谱", detail: "插件已启用，正在登记…", busy: true)
                return await runCommand("deepseek-finish")
            }
        }
        return ["error":"尚未检测到插件启动。请确认已在 DeepSeek 中启用 IdeaLoom 后再次连接。"]
    }

    @MainActor func start(_ host:Host) async {
        let mode: ConnectPanel.Mode = fromPage ? .automatic : .guide
        if inlineHost == nil {
            panel.present(host: host.name, mode: mode)
            panel.setSteps(host.steps, current: 0)
            panel.advance(host.steps[0], detail: "正在检查本机客户端与插件…", busy: true)
        }

        var result = await runCommand(restore ? "codex-restore" : host.rawValue + "-reopen")
        // Give a stopped DeepSeek profile a moment to load before deciding to install.
        if host == .deepseek, result["prompt"] != nil,
           !NSRunningApplication.runningApplications(withBundleIdentifier:DeepSeekDraft.bundle).contains(where:DeepSeekDraft.matches) {
            if inlineHost == nil {
                panel.advance("检查 DeepSeek", detail: "正在打开 DeepSeek Harness…", busy: true)
            }
            guard await DeepSeekDraft.open() != nil else {
                await fail(host, "无法打开 DeepSeek Harness。")
                return
            }
            for _ in 0..<12 {
                try? await Task.sleep(nanoseconds:650_000_000)
                let state = await runCommand("deepseek")
                if state["loaded"] as? Bool == true || state["error"] != nil { break }
            }
            result = await runCommand("deepseek-reopen")
        }
        if result["needsConsent"] as? Bool == true {
            // Page click / inline already means the user asked to connect — install immediately.
            let migrate = host == .grokBuild && result["migrate"] as? Bool == true
            if inlineHost == nil {
                let detail = migrate ? "正在改用 IdeaLoom 插件…"
                    : host == .grokBuild ? "正在安装 IdeaLoom 本地插件…"
                    : host == .claudeCode ? "正在写入 Claude Code Hook…"
                    : "正在安装并登记 IdeaLoom 插件…"
                panel.advance(host.steps[min(1, host.steps.count - 1)], detail: detail, busy: true)
            }
            result = await runCommand(migrate ? "grok-build-migrate" : host == .deepseek ? "deepseek-finish" : host.rawValue)
        } else if host == .deepseek, let prompt = result["prompt"] as? String {
            guard let outcome = await installDeepSeek(prompt, package: result["package"] as? String) else { return }
            result = outcome
        }
        if inlineHost != nil {
            if result["url"] as? String == "http://127.0.0.1:4185/" { report = ["configured":true] }
            else { report = ["error": result["error"] as? String ?? "连接失败"] }
            return
        }
        guard result["url"] as? String == "http://127.0.0.1:4185/" else {
            await fail(host, result["error"] as? String ?? "请重试。")
            return
        }
        // Page-launched Connect must not steal the browser to :4185. The local
        // viewer is already ensured in the background; the public site stays put.
        panel.advance(host.steps.last ?? "完成", detail: "已配置，请在新对话中验证自动整理。", busy: false)
        panel.finish("已配置，请在新对话中验证自动整理。")
        try? await Task.sleep(nanoseconds: 1_200_000_000)
        panel.dismiss()
    }
}
if CommandLine.arguments.contains("--inspect") {
    print("DeepSeek accessibility", AXIsProcessTrusted())
    for a in ["codex-inspect", "claude-code-inspect", "deepseek", "grok-build-inspect"] {
        var r = command(a)
        r.removeValue(forKey:"package")
        print(a, r)
    }
    exit(0)
}
let app = NSApplication.shared
let delegate = Delegate()
app.delegate = delegate
if CommandLine.arguments.count == 3 && CommandLine.arguments[1] == "--inline" {
    delegate.restore = CommandLine.arguments[2] == "codex-restore"
    guard let host = Host(rawValue:delegate.restore ? "codex" : CommandLine.arguments[2]) else { exit(2) }
    delegate.inlineHost = host
}
app.setActivationPolicy(delegate.inlineHost == nil ? .regular : .accessory)
app.run()
