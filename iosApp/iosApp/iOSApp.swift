import FirebaseCore
import SwiftUI

@main
struct iOSApp: App {
    init() {
        // Reads GoogleService-Info.plist. Must run before the shared code touches Firebase.
        FirebaseApp.configure()
    }

    var body: some Scene {
        WindowGroup {
            ContentView()
        }
    }
}
