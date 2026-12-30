module {name: "stock", version: 2, tags: ["demo", null, true]};

import "lib/dates" as dates;
import "lib/units" as units {search: "./vendor"};
import "data/rates" as $rates;
include "helpers" {"search": "~/.jq"};

# Values above the reorder level.
def in_stock($level): map(select(.count > $level));

def priced(f):
  def convert: . * $rates::rates[0].usd;
  map(.price |= (f | convert));

def due: dates::add_days(.ordered; units::week * 2) | dates::format("%Y-%m-%d");

def fac: if . <= 1 then 1 else . * (. - 1 | fac) end;
