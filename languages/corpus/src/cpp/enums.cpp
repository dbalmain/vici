// A scoped enumeration and the unscoped form it replaced.

enum class Channel : unsigned { Red = 1, Green, Blue };

enum Legacy { Left, Right };

Channel mix(Channel channel) {
    switch (channel) {
    case Channel::Red:
        return Channel::Green;
    case Channel::Green:
        return Channel::Blue;
    default:
        return Channel::Red;
    }
}
