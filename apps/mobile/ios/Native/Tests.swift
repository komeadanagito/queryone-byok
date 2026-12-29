//! Verify search preserves identities even when titles are identical.
import Foundation
@main struct Tests {
    static func main() {
        let rows = ["first", "QueryOne 中文", "other", "QueryOne 中文"]
        precondition(matchingRows(rows, " queryone 中文 ") == [1,3])
        precondition(matchingRows(rows, "missing").isEmpty)
    }
}
