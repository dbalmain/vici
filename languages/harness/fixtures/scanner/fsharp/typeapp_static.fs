module Provided

type Data = CsvProvider<
                "data.csv",
                HasHeaders = true>

type Data2 = CsvProvider<"data.csv",
                         Separators = ";">

type Data3 = JsonProvider<"""{"a": 1}""">
