import Foundation
import PDFKit

guard CommandLine.arguments.count == 2,
      let document = PDFDocument(url: URL(fileURLWithPath: CommandLine.arguments[1])) else {
    fputs("PDF_OPEN_FAILED", stderr)
    exit(1)
}
if document.isLocked { fputs("PDF_LOCKED", stderr); exit(2) }
if document.pageCount > 250 { fputs("PDF_TOO_MANY_PAGES", stderr); exit(3) }
var pages: [String] = []
for index in 0..<document.pageCount {
    if let text = document.page(at: index)?.string, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        pages.append("[第 \(index + 1) 页]\n\(text)")
    }
}
print(pages.joined(separator: "\n\n"))
