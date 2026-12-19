import Foundation

struct User: Decodable, Sendable {
    let id: Int
    let name: String
}

enum FetchError: Error {
    case badResponse
}

func fetchUser(id: Int) async throws -> User {
    let url = URL(string: "https://api.example.com/users/\(id)")!
    let (data, response) = try await URLSession.shared.data(from: url)
    guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
        throw FetchError.badResponse
    }
    return try JSONDecoder().decode(User.self, from: data)
}

actor Counter {
    private var value = 0

    func increment() -> Int {
        value += 1
        return value
    }
}

@MainActor
func loadAll(ids: [Int]) async {
    await withTaskGroup(of: User?.self) { group in
        for id in ids {
            group.addTask { try? await fetchUser(id: id) }
        }
        for await user in group {
            if let user { print(user.name) }
        }
    }
    let counter = Counter()
    async let first = counter.increment()
    print(await first)
}
