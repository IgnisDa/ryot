import Capacitor
import SwiftUI

struct CapacitorView: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> RyotBridgeViewController {
        RyotBridgeViewController()
    }

    func updateUIViewController(_ viewController: RyotBridgeViewController, context: Context) {}
}
