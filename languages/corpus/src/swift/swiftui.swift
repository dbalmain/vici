import SwiftUI

struct ContentView: View {
    @State private var count = 0
    @Binding var title: String
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        VStack(spacing: 16) {
            Text(title)
                .font(.largeTitle)
                .foregroundStyle(scheme == .dark ? .white : .black)
            Button("Tapped \(count) times") {
                count += 1
            }
            .buttonStyle(.borderedProminent)
            if count > 3 {
                Label("Plenty", systemImage: "star.fill")
            }
        }
        .padding()
    }
}

#Preview {
    ContentView(title: .constant("Counter"))
}
