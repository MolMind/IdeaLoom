import Cocoa
import ApplicationServices

// Only the two ordinary composer labels (new chat and existing chat) are
// eligible. Never use a generic focused field, search bar, plan or queue.
enum DeepSeekDraft {
    static let bundle = "com.deepseek.dsh"
    static let path = URL(fileURLWithPath: "/Applications/DeepSeek Harness.app")
    static let labels: Set<String> = [
        "发消息或创建任务, / 调用指令, @ 文件或对话",
        "描述你想要构建的内容, / 调用指令, @ 文件或对话",
        "Message or run a task, / commands, @ files or sessions",
        "Describe what you want to build, / commands, @ files or sessions",
        "メッセージを送信するかタスクを実行、/ コマンド、@ ファイルやセッション",
        "作りたいものを説明してください。/ コマンド、@ ファイルやセッション",
        "Envía mensajes o ejecuta una tarea, / comandos, @ archivos o sesiones",
        "Describe lo que quieres construir, / comandos, @ archivos o sesiones",
        "Envoyez un message ou exécutez une tâche, des commandes /, des fichiers @ ou des sessions",
        "Décrivez ce que vous souhaitez construire, / commandes, @ fichiers ou sessions",
        "Senden Sie eine Nachricht oder führen Sie eine Aufgabe, /-Befehle, @-Dateien oder Sitzungen aus",
        "Beschreiben Sie, was Sie erstellen möchten: /-Befehle, @-Dateien oder Sitzungen",
        "Отправьте сообщение или запустите задачу, /команды, @файлы или сеансы",
        "Опишите, что вы хотите построить: /команды, @файлы или сеансы.",
        "Envie mensagens ou execute uma tarefa, / comandos, @ arquivos ou sessões",
        "Descreva o que você deseja construir, / comandos, @ arquivos ou sessões",
    ]
    static func matches(_ app: NSRunningApplication) -> Bool {
        app.bundleIdentifier == bundle && app.bundleURL?.resolvingSymlinksInPath().path == path.resolvingSymlinksInPath().path
    }

    static func attribute(_ element: AXUIElement, _ key: String) -> CFTypeRef? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element,key as CFString,&value) == .success else { return nil }
        return value
    }
    static func element(_ parent: AXUIElement, _ key: String) -> AXUIElement? {
        guard let item = attribute(parent,key), CFGetTypeID(item) == AXUIElementGetTypeID() else { return nil }
        return (item as! AXUIElement)
    }

    @MainActor static func open() async -> NSRunningApplication? {
        let config = NSWorkspace.OpenConfiguration()
        config.activates = true
        guard let app = try? await NSWorkspace.shared.openApplication(at:path,configuration:config), matches(app) else { return nil }
        return app
    }
}
