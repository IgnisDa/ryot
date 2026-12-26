import Capacitor
import UIKit

class RyotBridgeViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(RyotLiveActivitiesPlugin())

        guard let webView else { return }
        let container = UIView()
        view = container
        container.addSubview(webView)
        // The page colours of the light and dark themes, until the page has painted.
        let background = UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor(red: 0x11 / 255, green: 0x16 / 255, blue: 0x14 / 255, alpha: 1)
                : UIColor(red: 0xf6 / 255, green: 0xf7 / 255, blue: 0xf6 / 255, alpha: 1)
        }
        container.backgroundColor = background
        webView.backgroundColor = background
        webView.scrollView.backgroundColor = background
        webView.isOpaque = false
        webView.translatesAutoresizingMaskIntoConstraints = false

        let keyboard = container.keyboardLayoutGuide
        if #available(iOS 17.0, *) {
            keyboard.usesBottomSafeArea = false
        }
        NSLayoutConstraint.activate([
            webView.topAnchor.constraint(equalTo: container.topAnchor),
            webView.leadingAnchor.constraint(equalTo: container.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: container.trailingAnchor),
            webView.bottomAnchor.constraint(equalTo: keyboard.topAnchor)
        ])
    }
}
