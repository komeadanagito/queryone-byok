//! Preserve original result indexes while SwiftUI renders only visible search rows.
import Foundation

func matchingRows(_ rows: [String], _ text: String) -> [Int] {
    let query = text.trimmingCharacters(in: .whitespacesAndNewlines)
    return rows.indices.filter { query.isEmpty || rows[$0].localizedCaseInsensitiveContains(query) }
}

#if os(iOS)
import SwiftUI
import UIKit

private struct Results: View {
    let rows: [String]
    let placeholder: String
    let select: (Int) -> Void
    @State private var query = ""

    var body: some View {
        let matches = matchingRows(rows, query)
        VStack {
            TextField(placeholder, text: $query, onCommit: {
                if let first = matches.first { select(first) }
            })
            .textFieldStyle(RoundedBorderTextFieldStyle())
            .padding(.horizontal)
            List(matches, id: \.self) { index in
                Button(action: { select(index) }) {
                    Text(rows[index]).foregroundColor(.primary).lineLimit(2)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .contentShape(Rectangle())
                }
            }
            .listStyle(PlainListStyle())
        }
    }
}

final class WorkspaceSearch: UIViewController, UIAdaptivePresentationControllerDelegate {
    var rows: [String] = []
    var placeholder = ""
    var complete: ((Int) -> Void)?

    override func viewDidLoad() {
        super.viewDidLoad()
        navigationItem.rightBarButtonItem = UIBarButtonItem(barButtonSystemItem: .cancel, target: self, action: #selector(cancel))
        let content = UIHostingController(rootView: Results(rows: rows, placeholder: placeholder) { [weak self] index in
            self?.finish(index)
        })
        addChild(content)
        content.view.frame = view.bounds
        content.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(content.view)
        content.didMove(toParent: self)
    }

    @objc private func cancel() { finish(-1) }

    private func finish(_ index: Int) {
        let callback = complete
        complete = nil
        dismiss(animated: true) { callback?(index) }
    }

    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
        complete?(-1)
        complete = nil
    }
}
#endif
