//! Exercises the installed Q menu item at the current display scale.
import AppKit

let script = NSAppleScript(source: """
tell application "System Events"
    tell (first application process whose bundle identifier is "com.queryone.byok")
        get position of menu bar item 1 of menu bar 2
    end tell
end tell
""")!
var error: NSDictionary?
let origin = script.executeAndReturnError(&error)
guard error == nil, let x = origin.atIndex(1), let y = origin.atIndex(2) else {
    fatalError("QueryOne menu bar item unavailable")
}
let point = CGPoint(x: Int(x.int32Value)+14, y: Int(y.int32Value)+10)
for kind in [CGEventType.leftMouseDown, .leftMouseUp] {
    CGEvent(mouseEventSource:nil,mouseType:kind,mouseCursorPosition:point,mouseButton:.left)?.post(tap:.cghidEventTap)
    usleep(85000)
}
sleep(2)
let windows = CGWindowListCopyWindowInfo(.optionOnScreenOnly,kCGNullWindowID) as! [[String:Any]]
let panel = windows.contains { w in
    guard let owner = w["kCGWindowOwnerName"] as? String, owner.lowercased().contains("queryone"),
          let frame = w["kCGWindowBounds"] as? [String:NSNumber] else {return false}
    return frame["Width"]?.intValue == 244 && [36,64,92,120,148,176,204,232].contains(frame["Height"]?.intValue ?? 0) && (frame["Y"]?.doubleValue ?? 0) > point.y
}
print(panel ? "Q panel visible below menu" : "Missing Q panel")
exit(panel ? 0 : 1)
