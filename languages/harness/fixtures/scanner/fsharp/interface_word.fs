module Iface

type I = interface abstract M: unit -> unit end
type J = interface inherit I end
type K = interface IFoo
type L = interface somethingverylongword
type M = interface new
