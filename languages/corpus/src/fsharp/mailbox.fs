module Counter

type Message =
    | Increment of int
    | Get of AsyncReplyChannel<int>

let agent =
    MailboxProcessor.Start(fun inbox ->
        let rec loop total =
            async {
                match! inbox.Receive() with
                | Increment n -> return! loop (total + n)
                | Get reply ->
                    reply.Reply total
                    return! loop total
            }

        loop 0)

agent.Post(Increment 5)
let current = agent.PostAndReply Get

type Builder() =
    member _.Bind(x, f) = Option.bind f x
    member _.Return x = Some x

let maybe = Builder()
let added = maybe { let! a = Some 1 in let! b = Some 2 in return a + b }
