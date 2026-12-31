// swiftc ios/StartupEvents.swift tests/StartupEventsTests.swift -o /tmp/events && /tmp/events
@main
enum StartupEventsTests {
    static func main() {
        var events = StartupEvents()
        for i in 0...64 { precondition(events.receive(["json": String(i)]) == .buffered) }
        precondition(events.start().compactMap { $0["json"] } == (1...64).map(String.init))
        precondition(events.start().isEmpty)
        precondition(events.receive(["name": "live"]) == .emit)
        events.stop()
        for name in ["screen_action_requested", "screen_url_open_requested"] {
            precondition(events.receive(["name": name]) == .dropped)
        }
        precondition(events.start().isEmpty)
        precondition(events.receive(["name": "screen_action_requested"]) == .emit)
    }
}
