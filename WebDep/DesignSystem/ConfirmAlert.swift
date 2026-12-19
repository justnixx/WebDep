import SwiftUI

extension View {
    /// A centred confirmation with a Cancel button. The system action-sheet style floats as a
    /// small bubble next to whatever it is attached to, which looked wrong on the detail screens.
    func confirmAlert<A: View, M: View>(
        _ title: String,
        isPresented: Binding<Bool>,
        titleVisibility: Visibility = .automatic,
        @ViewBuilder actions: () -> A,
        @ViewBuilder message: () -> M
    ) -> some View {
        alert(title, isPresented: isPresented) {
            actions()
            Button("Cancel", role: .cancel) {}
        } message: {
            message()
        }
    }

    func confirmAlert<A: View>(
        _ title: String,
        isPresented: Binding<Bool>,
        titleVisibility: Visibility = .automatic,
        @ViewBuilder actions: () -> A
    ) -> some View {
        alert(title, isPresented: isPresented) {
            actions()
            Button("Cancel", role: .cancel) {}
        }
    }
}
