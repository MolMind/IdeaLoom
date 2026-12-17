import Cocoa
import ApplicationServices

// Desktop 0.3.0-rc.2 exposes the installer as an Electron accessibility dialog.
// Match named actions in that dialog only. Never accept unrelated approvals.
@MainActor enum DeepSeekInstaller {
    typealias AX = DeepSeekDraft
    typealias Item = AXUIElement
    enum Outcome { case submitted, fallback(String), stopped(String) }
    typealias Progress = (_ step: String, _ detail: String) -> Void

    static func role(_ e:Item) -> String { AX.attribute(e,kAXRoleAttribute) as? String ?? "" }
    static func names(_ e:Item) -> [String] {
        [kAXTitleAttribute,kAXDescriptionAttribute,kAXPlaceholderValueAttribute]
            .compactMap{AX.attribute(e,$0) as? String}
    }
    static func enabled(_ e:Item) -> Bool { AX.attribute(e,kAXEnabledAttribute) as? Bool ?? true }
    static func children(_ root:Item,limit:Int = 900) -> [Item] {
        var items=[root]
        for i in 0..<limit {
            if i >= items.count { break }
            if let next=AX.attribute(items[i],kAXChildrenAttribute) as? [Item] {
                items.append(contentsOf:next.prefix(limit-items.count))
            }
        }
        return items
    }
    static let clickable: Set<String> = [
        kAXButtonRole, "AXLink", kAXRadioButtonRole, kAXCheckBoxRole,
        kAXMenuItemRole, "AXTab",
    ]
    static func labeled(_ items:[Item], _ labels:Set<String>, roles:Set<String>? = nil) -> Item? {
        let candidates=items.filter {
            let okRole = roles == nil ? true : roles!.contains(role($0))
            return okRole && enabled($0) && !labels.isDisjoint(with:names($0))
        }
        if candidates.count == 1 { return candidates.first }
        // Prefer an exact button/link when several nodes share the label.
        let preferred = candidates.filter { clickable.contains(role($0)) }
        return preferred.count == 1 ? preferred.first : preferred.first ?? candidates.first
    }
    static func one(_ items:[Item], _ kind:String, _ labels:Set<String>) -> Item? {
        labeled(items, labels, roles:[kind])
    }
    static func dialog(_ items:[Item]) -> Item? {
        let dialogs=items.filter{ AX.attribute($0,kAXSubroleAttribute) as? String == "AXApplicationDialog" }
        guard !dialogs.isEmpty else { return nil }
        let matched = dialogs.filter { !Set(["添加插件","Add plugin"]).isDisjoint(with:names($0)) }
        return matched.count == 1 ? matched.first : (matched.first ?? (dialogs.count == 1 ? dialogs.first : nil))
    }
    static func input(_ items:[Item]) -> Item? {
        one(items,kAXTextFieldRole,["包名或地址","Package name or address"])
            ?? labeled(items, ["包名或地址","Package name or address"], roles:[kAXTextFieldRole, kAXTextAreaRole])
    }

    static func enable(_ app:Item, target:NSRunningApplication, folder:String, name:String, version:String,
                       progress: Progress) async -> Outcome {
        progress("启用插件", "等待安装结果并点击「立即启用」…")
        let installed=FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".dsh/profiles/desktop/node_modules/"+name)
        for _ in 0..<80 {
            try? await Task.sleep(nanoseconds:450_000_000)
            guard target.isActive, let window=AX.element(app,kAXFocusedWindowAttribute) else {return .submitted}
            let dialogs=children(window).filter{AX.attribute($0,kAXSubroleAttribute) as? String == "AXApplicationDialog"}
            if dialogs.isEmpty {continue}
            guard dialogs.count==1, let live=dialogs.first else {return .submitted}
            let nodes=children(live,limit:200)
            if let enable=one(nodes,kAXButtonRole,["立即启用","Enable now"]) {
                let text=nodes.filter{role($0)==kAXStaticTextRole}.compactMap{AX.attribute($0,kAXValueAttribute) as? String}
                guard !Set(["已安装","Installed"]).isDisjoint(with:names(live)),text.contains(name),
                      text.contains("版本 "+version) || text.contains("Version "+version),
                      installed.resolvingSymlinksInPath().path==folder,
                      enabled(enable),target.isActive,AXUIElementPerformAction(enable,kAXPressAction as CFString) == .success else {
                    return .stopped("请在 DeepSeek 核对 IdeaLoom 并点击「立即启用」。")
                }
                progress("启用插件", "已点击启用，等待插件加载…")
                return .submitted
            }
            if nodes.contains(where:{AX.attribute($0,kAXSubroleAttribute) as? String == "AXApplicationAlert"}) {
                return .stopped("请查看 DeepSeek 插件页的安装提示。")
            }
        }
        return .submitted
    }

    static func install(_ folder:String, name:String, version:String,
                        progress: @escaping Progress,
                        verify: () async -> Bool) async -> Outcome {
        guard name == "@local/idealoom-dsh-native", folder.hasPrefix("/"), !folder.contains("\n") else {
            return .fallback("插件包信息不完整。")
        }
        guard AXIsProcessTrusted() else {
            return .fallback("尚未授权辅助功能，无法自动点击插件页。")
        }
        progress("打开 DeepSeek", "正在打开 DeepSeek Harness…")
        guard let target=await AX.open() else {return .fallback("无法打开 DeepSeek Harness。")}
        let app=AXUIElementCreateApplication(target.processIdentifier)
        AXUIElementSetMessagingTimeout(app,0.5)
        AXUIElementSetAttributeValue(app,"AXManualAccessibility" as CFString,kCFBooleanTrue)
        // Let the first window finish painting before hunting for Plugins.
        for _ in 0..<20 {
            try? await Task.sleep(nanoseconds:250_000_000)
            if target.isActive, AX.element(app,kAXFocusedWindowAttribute) != nil { break }
        }
        func window() -> Item? { AX.element(app,kAXFocusedWindowAttribute) }
        func press(_ e:Item) -> Bool {
            target.isActive && enabled(e) && AXUIElementPerformAction(e,kAXPressAction as CFString) == .success
        }
        let stopped=Outcome.stopped("DeepSeek 窗口已切换，请返回后重试。")
        var navigated=false, added=false, choseThirdParty=false
        var sheet:Item?
        progress("打开插件页", "查找并点击「插件」…")
        for _ in 0..<55 {
            try? await Task.sleep(nanoseconds:320_000_000)
            guard target.isActive, let w=window() else {
                if navigated || added {return stopped}
                continue
            }
            let items=children(w)
            if let form=dialog(items) { sheet=form; break }
            if items.contains(where:{AX.attribute($0,kAXSubroleAttribute) as? String == "AXApplicationDialog"}) {
                // An unrelated dialog is open; do not click through it.
                return stopped
            }
            if !added, let add=labeled(items, ["添加插件","Add plugin"], roles:clickable) {
                progress("添加插件", "打开「添加插件」…")
                guard press(add) else {return .fallback("未能点击「添加插件」。")}
                added=true
            } else if !navigated && !added, let plugins=labeled(items, ["插件","Plugins"], roles:clickable) {
                progress("打开插件页", "已找到插件入口，正在打开…")
                guard press(plugins) else {return .fallback("未能点击「插件」。")}
                navigated=true
            } else if !navigated && !added {
                // Some builds expose the sidebar label as static text near a clickable parent.
                if let text=items.first(where:{ role($0)==kAXStaticTextRole && !Set(["插件","Plugins"]).isDisjoint(with:names($0)+[AX.attribute($0,kAXValueAttribute) as? String].compactMap{$0}) }),
                   let parent=AX.element(text,kAXParentAttribute), clickable.contains(role(parent)) || role(parent)==kAXGroupRole {
                    progress("打开插件页", "通过侧栏进入插件页…")
                    if press(parent) || press(text) {
                        navigated=true
                    }
                }
            } else if added && !choseThirdParty, let third=labeled(items, ["安装第三方插件","Install a third-party plugin"], roles:clickable) {
                progress("添加插件", "选择「安装第三方插件」…")
                guard press(third) else {return .fallback("未能点击「安装第三方插件」。")}
                choseThirdParty=true
            }
        }
        guard let form=sheet, let field=input(children(form)),enabled(field), target.isActive else {
            let hint = !navigated
                ? "未找到「插件」入口，请确认 DeepSeek 主窗口已打开。"
                : !added
                ? "已打开界面，但未找到「添加插件」。"
                : "未找到安装表单或地址输入框。"
            return .fallback(hint)
        }
        progress("填写安装路径", "写入本机插件目录…")
        guard AX.isEmpty(field) else {return .stopped("插件地址已有内容，已保留。请清空后重试。")}
        guard AXUIElementSetAttributeValue(field,kAXValueAttribute as CFString,folder as CFString) == .success else {
            return .fallback("无法填写插件地址。")
        }
        try? await Task.sleep(nanoseconds:550_000_000)
        progress("确认安装", "核对路径并点击「安装」…")
        guard await verify(), target.isActive, let w=window(), let current=dialog(children(w)), CFEqual(current,form),
              let currentField=input(children(form)),CFEqual(currentField,field),
              AX.attribute(field,kAXValueAttribute) as? String == folder,
              let button=labeled(children(form), ["安装","Install"], roles:clickable),press(button) else {
            return .stopped("未能核对插件地址，请在 DeepSeek 插件页检查。")
        }
        // Once submitted never retry installation or start the Agent fallback.
        return await enable(app,target:target,folder:folder,name:name,version:version,progress:progress)
    }
}
