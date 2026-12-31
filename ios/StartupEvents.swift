/// Owned by the emitter on the main actor. Only the initial listener gap is replayed.
struct StartupEvents {
    typealias Event = [String: String]
    enum Delivery { case emit, buffered, dropped }

    private var pending: [Event]? = []
    private var observing = false

    mutating func receive(_ event: Event) -> Delivery {
        if observing { return .emit }
        guard pending != nil else { return .dropped }
        if pending?.count == 64 { pending?.removeFirst() }
        pending?.append(event)
        return .buffered
    }

    mutating func start() -> [Event] {
        observing = true
        defer { pending = nil }
        return pending ?? []
    }

    mutating func stop() {
        observing = false
        pending = nil
    }
}
